"""Orchestrators that decide WHICH checks to run, in what order, and when to stop.

* ClaudeOrchestrator - Claude chooses checks via tool use, states a reason for each, and
  writes the reviewer briefing. Policy still enforces mandatory checks and owns the decision.
* RuleOrchestrator   - deterministic adaptive fallback (no API key needed): mandatory checks
  first, escalate to extra checks only when the evidence is uncertain.
"""
from __future__ import annotations

import json
import logging
import os
from typing import Any, Optional

from .investigation import ADAPTIVE, MANDATORY, Investigation
from .models import Application
from .risk import assess

log = logging.getLogger("kyc.agent")
MODEL = os.environ.get("KYC_AGENT_MODEL", "claude-opus-5-5")

TOOL_DOCS = {
    "extract_document": "Normalise OCR fields from the ID document and report per-field OCR confidence and which data sources (MRZ, QR, second script) exist on the card. Cheap.",
    "validate_id_structure": "Validate the document's ID number structure (Aadhaar Verhoeff, PAN holder-type/surname rules, passport format, mock-ID Luhn) and document date logic (issue before DOB, expired, etc.). Cheap.",
    "compare_applicant_fields": "Compare applicant-entered name, DOB, gender, ID number and address against the document, with culture-aware name matching, OCR-confidence weighting and typo-vs-fraud classification. Cheap.",
    "check_internal_document_consistency": "Check that the document agrees with itself: printed text vs MRZ check digits/fields, vs signed secure QR, vs the native-script name. Recovers original values of edited fields. Cheap.",
    "analyze_document_forensics": "Examine the document IMAGE for alteration or fabrication: per-field sensor-noise and ELA analysis, glyph baseline/ink outliers (localised to characters), editing-software metadata, AI-generation/upscaling fingerprint, and background 'template DNA' matched against past applications. Fuses with data evidence: a field that is both visually edited and inconsistent is corroborated tampering. Cheap.",
    "search_application_history": "Search past applications for the same ID number, email, phone, or name+DOB used by a different identity (stolen / synthetic identity). Moderate cost.",
    "check_behavioral_familiarity": "Analyse how the applicant typed their own details (paste events, hesitation, corrections) to judge whether they know the data. Adds no friction but has a privacy cost; use when field data is doubtful.",
    "review_document_image": "Have a vision model examine the card image like a human document examiner (fonts, layout, portrait edges, generation artefacts). Costs an extra model call; use only when pixel forensics is inconclusive or reports weak findings, or the data checks disagree while pixels look clean. Its verdict can escalate but never reject on its own.",
    "cross_check_context": "Cross-check DOB against selfie age estimate, address region against IP and phone region, and email handle against DOB. Uses external signals; use when identity data is doubtful.",
}

SYSTEM_PROMPT = f"""You are the investigation agent in a bank's digital-onboarding (KYC) pipeline. Your job is to
determine whether the details an applicant entered are consistent with their identity document and
with other evidence, and to catch tampering, stolen IDs and synthetic identities without rejecting
genuine applicants for harmless typos or blurry photos.

How to work:
- Run checks by calling tools. Every tool takes a short `reason` saying why you are running it now;
  it is shown to compliance reviewers, so make it specific to the evidence so far.
- These checks are mandatory under policy: {', '.join(MANDATORY)}. Run them first.
- These checks are optional: {', '.join(ADAPTIVE)}. Run them only when the evidence so far is doubtful
  (any field mismatch, cross-source disagreement, history link, or provisional score >= 15). If the
  mandatory evidence is clean, skip them to keep friction and data use low.
- Each tool result includes the provisional risk score so you can judge whether more evidence is needed.
- When you have enough evidence, call finalize_assessment. The decision itself is made by a
  deterministic policy; you may only request escalation to human review (escalate_to_review=true) when
  you see a pattern the per-signal scores understate, such as several weak signals that together
  tell a coherent fraud story. Never escalate for image-quality problems alone.
- After finalize_assessment returns, write a briefing for the human reviewer in 3-5 plain sentences,
  with no markdown headings: the decision, the evidence that drove it, what would change it (use the
  counterfactuals), and what the reviewer or applicant should do next. Refer to fields, not to raw ID
  numbers."""


def _tool_defs() -> list[dict]:
    tools = []
    for name, desc in TOOL_DOCS.items():
        tools.append({
            "name": name, "description": desc, "strict": True,
            "input_schema": {
                "type": "object",
                "properties": {"reason": {"type": "string", "description": "Why this check is being run now."}},
                "required": ["reason"], "additionalProperties": False,
            },
        })
    tools.append({
        "name": "finalize_assessment",
        "description": "Finish the investigation: runs any missing mandatory checks, computes the identity-risk "
                       "score and policy decision, and returns drivers and counterfactuals.",
        "strict": True,
        "input_schema": {
            "type": "object",
            "properties": {
                "reason": {"type": "string", "description": "Why the evidence is now sufficient."},
                "escalate_to_review": {"type": "boolean"},
                "escalation_reason": {"type": "string", "description": "Empty string if not escalating."},
            },
            "required": ["reason", "escalate_to_review", "escalation_reason"],
            "additionalProperties": False,
        },
    })
    return tools


def _overview(app: Application) -> str:
    d = app.document
    return json.dumps({
        "application_id": app.application_id,
        "document_type": d.doc_type,
        "document_image_supplied": bool(d.image_b64),
        "machine_readable_sources": {"mrz": bool(d.mrz), "secure_qr": bool(d.qr), "native_script_name": bool(d.native_name)},
        "typing_telemetry_available": bool(app.behavior),
        "context_available": {"selfie_age": app.context.selfie_age_estimate is not None,
                              "ip_region": bool(app.context.ip_region), "phone_region": bool(app.context.phone_region)},
    })


def _compact(result: dict, inv: Investigation) -> str:
    prov = assess(inv)
    return json.dumps({
        "summary": result["summary"],
        "signals": [{"description": s["description"], "points": s["points"], "strength": s["strength"]}
                    for s in result["signals"]],
        "provisional_score": prov["score"], "provisional_decision": prov["decision"],
        "checks_not_yet_run": [c for c in MANDATORY + ADAPTIVE if not inv.ran(c)],
    })


# ---------------------------------------------------------------------------- rule-based
class RuleOrchestrator:
    name = "rules"

    def run(self, inv: Investigation, *, start_note: Optional[str] = None) -> dict:
        reasons = {
            "extract_document": "Read and normalise document fields; measure OCR confidence",
            "validate_id_structure": "Cheap structural proof: checksum and date logic",
            "compare_applicant_fields": "Core question: does what the applicant typed match the document?",
            "check_internal_document_consistency": "Forgers usually edit only the visible text; compare with MRZ/QR/second script",
            "analyze_document_forensics": "Has the card image itself been altered or generated? Fuse pixel evidence with the data checks",
            "search_application_history": "A clean-looking application can still reuse an identifier from another person",
        }
        for c in MANDATORY:
            if not inv.ran(c):
                inv.run_check(c, reasons[c], "rules-agent")
        prov = assess(inv)
        pos = [s for s in inv.signals if s.points > 0]
        field_issue = any(s.check == "compare_applicant_fields" and s.field in ("name", "dob", "id_number") for s in pos)
        internal = any(s.check in ("check_internal_document_consistency", "analyze_document_forensics") for s in pos)
        history = any(s.check == "search_application_history" and s.points >= 15 for s in pos)
        dob_issue = any(s.field == "dob" for s in pos)
        inv.skip("review_document_image", "Vision review needs the Claude orchestrator (no API key); pixel forensics used instead",
                 "rules-agent")
        triggers = [t for t, on in (("field mismatch", field_issue), ("document disagrees with itself / image edited", internal),
                                    ("history link", history), (f"provisional score {prov['score']}", prov["score"] >= 15)) if on]
        if triggers:
            inv.run_check("check_behavioral_familiarity",
                          f"Escalating ({', '.join(triggers)}): does the applicant know their own details?",
                          "rules-agent")
            if dob_issue or history or internal or prov["score"] >= 15:
                inv.run_check("cross_check_context",
                              "Escalating: corroborate DOB/region with independent context (selfie age, IP, phone)",
                              "rules-agent")
            else:
                inv.skip("cross_check_context", "Field issue is not about DOB/identity; context check not needed", "rules-agent")
        else:
            why = (f"Mandatory evidence is clean (score {prov['score']}, confidence {prov['confidence']:.0%}); "
                   "skipping to avoid extra friction and data use")
            for c in ADAPTIVE:
                inv.skip(c, why, "rules-agent")  # (vision already skipped above)
        final = assess(inv)
        inv.ledger.append("policy", "decision", final)
        return {"assessment": final, "briefing": template_briefing(inv, final), "notes": [start_note] if start_note else []}


def template_briefing(inv: Investigation, a: dict) -> str:
    d = a["decision"]
    drivers = a["top_drivers"]
    parts = []
    if d == "APPROVE":
        parts.append(f"Approved: entered details are consistent with the {inv.app.document.doc_type.upper()} "
                     f"(risk {a['score']}, confidence {a['confidence']:.0%}).")
    else:
        parts.append(f"Decision {d} at risk score {a['score']} (confidence {a['confidence']:.0%}).")
    if drivers:
        parts.append("Main evidence: " + "; ".join(x["description"] for x in drivers[:3]) + ".")
    if a["counterfactuals"]:
        cf = a["counterfactuals"][0]
        parts.append(f"Without \"{cf['remove']}\" the decision would be {cf['new_decision']} (score {cf['new_score']}).")
    if d == "REVERIFY":
        acts = []
        if a["actions"]["recapture"]:
            acts.append("re-capture the document (fields: " + ", ".join(a["actions"]["recapture"]) + ")")
        if a["actions"]["confirm"]:
            acts.append("ask the applicant to confirm " + ", ".join(a["actions"]["confirm"]))
        parts.append("Next step: " + " and ".join(acts) + "." if acts else "Next step: re-verify.")
    elif d == "REVIEW":
        parts.append("Next step: a reviewer should compare the evidence side by side and, if needed, hold a live video call.")
    elif d == "REJECT":
        parts.append("Independent checks agree on fraud; reject and flag linked applications.")
    return " ".join(parts)


# ---------------------------------------------------------------------------- Claude
class ClaudeOrchestrator:
    name = "claude"

    def __init__(self, client: Any = None, max_turns: int = 14) -> None:
        if client is None:
            import anthropic
            client = anthropic.Anthropic()
        self.client = client
        self.max_turns = max_turns

    def _call(self, messages: list) -> Any:
        return self.client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,
            system=SYSTEM_PROMPT,
            tools=_tool_defs(),
            messages=messages,
            thinking={"type": "adaptive"},
            output_config={"effort": "medium"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )

    def run(self, inv: Investigation) -> dict:
        import anthropic

        inv.llm_client = self.client
        messages: list[dict] = [{"role": "user", "content":
                                 "Investigate this onboarding application for data consistency.\n" + _overview(inv.app)}]
        final: Optional[dict] = None
        briefing = ""
        notes: list[str] = []
        try:
            for _ in range(self.max_turns):
                resp = self._call(messages)
                if resp.stop_reason == "refusal":
                    raise RuntimeError("model declined the request")
                messages.append({"role": "assistant", "content": resp.content})
                if resp.stop_reason == "pause_turn":
                    continue
                tool_uses = [b for b in resp.content if b.type == "tool_use"]
                if not tool_uses:
                    briefing = "".join(b.text for b in resp.content if b.type == "text").strip()
                    break
                results = []
                for tu in tool_uses:
                    inp = tu.input if isinstance(tu.input, dict) else {}
                    reason = str(inp.get("reason", ""))[:300] or "(no reason given)"
                    try:
                        if tu.name == "finalize_assessment":
                            for c in MANDATORY:  # policy: mandatory checks cannot be skipped
                                if not inv.ran(c):
                                    inv.run_check(c, "Mandatory under policy (agent tried to finish without it)", "policy")
                            for c in ADAPTIVE:
                                inv.skip(c, f"Agent judged it unnecessary: {reason}", "claude-agent")
                            esc = inp.get("escalation_reason") if inp.get("escalate_to_review") else None
                            final = assess(inv, llm_escalation=esc or None)
                            inv.ledger.append("policy", "decision", final)
                            content = json.dumps({k: final[k] for k in
                                                  ("decision", "score", "confidence", "policy_rules", "actions",
                                                   "top_drivers", "counterfactuals")}, default=str)
                        elif tu.name in TOOL_DOCS:
                            r = inv.run_check(tu.name, reason, "claude-agent")
                            content = _compact(r, inv)
                        else:
                            raise KeyError(f"unknown tool {tu.name}")
                        results.append({"type": "tool_result", "tool_use_id": tu.id, "content": content})
                    except Exception as e:  # report tool failures back to the model
                        results.append({"type": "tool_result", "tool_use_id": tu.id, "content": str(e), "is_error": True})
                messages.append({"role": "user", "content": results})
        except (anthropic.APIError, RuntimeError) as e:
            log.warning("Claude orchestration failed, falling back to rules: %s", e)
            notes.append(f"Claude orchestration unavailable ({type(e).__name__}); finished with rule-based agent.")
            inv.orchestrator = "claude→rules"
            out = RuleOrchestrator().run(inv)
            out["notes"] = notes
            return out
        if final is None:
            notes.append("Agent stopped before finalizing; policy finalized the assessment.")
            for c in MANDATORY:
                if not inv.ran(c):
                    inv.run_check(c, "Mandatory under policy", "policy")
            final = assess(inv)
            inv.ledger.append("policy", "decision", final)
        if not briefing:
            briefing = template_briefing(inv, final)
        inv.ledger.append("claude-agent", "briefing", {"text": briefing})
        return {"assessment": final, "briefing": briefing, "notes": notes}


def run_investigation(app: Application, mode: str = "auto", client: Any = None) -> Investigation:
    """mode: 'auto' (Claude if credentials available, else rules), 'claude', or 'rules'."""
    use_claude = mode == "claude" or (mode == "auto" and (client is not None or _has_credentials()))
    notes: list[str] = []
    orch: Any = RuleOrchestrator()
    if use_claude:
        try:
            orch = ClaudeOrchestrator(client)
        except Exception as e:  # e.g. no credentials configured
            notes.append(f"Claude unavailable ({type(e).__name__}); used rule-based agent.")
    inv = Investigation(app, orch.name)
    out = orch.run(inv)
    out["notes"] = notes + out.get("notes", [])
    inv.outcome = out  # type: ignore[attr-defined]
    return inv


def _has_credentials() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"))
