"""Risk fusion, decision policy, inclusion guardrail and counterfactual explanations.

Design rule: "the LLM proposes, the policy disposes". The deterministic policy below
makes the decision; the LLM orchestrator may only escalate it to human review, never
lower it.
"""
from __future__ import annotations

from typing import Optional

from .investigation import ADAPTIVE, LLM_ONLY, Investigation
from .models import Signal

ORDER = {"APPROVE": 0, "REVERIFY": 1, "REVIEW": 2, "REJECT": 3}


def _confidence(inv: Investigation) -> float:
    c = inv.ocr_confidence or 0.5
    if inv.has_secondary_source is False:
        c -= 0.08  # nothing to corroborate the printed text
    if inv.behavior_available is False:
        c -= 0.04
    if inv.forensics_available is False:
        c -= 0.05  # could not examine the image itself
    c -= 0.03 * sum(1 for name in ADAPTIVE if name not in LLM_ONLY and not inv.ran(name))
    return round(max(0.0, min(1.0, c)), 2)


def decide(signals: list[Signal], confidence: float) -> tuple[str, list[str], dict]:
    """Return (decision, policy rules that fired, re-verification actions)."""
    score = max(0.0, min(100.0, sum(s.points for s in signals)))
    rules: list[str] = []
    strong = [s for s in signals if s.strength == "strong" and s.points >= 25]
    strong_checks = {s.check for s in strong}
    actions = {
        "recapture": sorted({s.field for s in signals if s.action_hint == "recapture" and s.field and s.points >= 3}),
        "confirm": sorted({s.field for s in signals if s.action_hint == "confirm" and s.field}),
    }
    if len(strong_checks) >= 2 and score >= 80:
        decision = "REJECT"
        rules.append(f"Strong evidence from {len(strong_checks)} independent checks and score ≥ 80")
        if confidence < 0.75:
            decision = "REVIEW"
            rules.append(f"Guardrail: confidence {confidence:.0%} < 75%, so no automatic rejection; route to human")
    elif strong or score >= 50:
        decision = "REVIEW"
        rules.append("Strong fraud signal present" if strong else "Score ≥ 50")
    elif score >= 15 or actions["recapture"] or actions["confirm"]:
        decision = "REVERIFY"
        rules.append("Only minor / quality-related inconsistencies: ask the applicant instead of rejecting")
    else:
        decision = "APPROVE"
        rules.append("Score < 15, no strong signals, nothing to confirm")
    # Forensic guardrail: a document showing editing traces goes to a human, never back to the
    # applicant for "re-verification" (which would only coach the forger to try again).
    edited = [s for s in signals if s.check == "analyze_document_forensics" and s.action_hint == "review"
              and s.points >= 12]
    if edited and ORDER[decision] < ORDER["REVIEW"]:
        decision = "REVIEW"
        rules.append("Forensic guardrail: document shows editing traces, so route to a human instead of re-verification")
    # Inclusion guardrail: never escalate past re-verification purely because of image quality.
    nonquality = [s for s in signals if s.points > 0 and s.action_hint != "recapture"]
    if decision in ("REVIEW", "REJECT") and not nonquality:
        decision = "REVERIFY"
        rules.append("Inclusion guardrail: all risk comes from unreadable fields, so recapture rather than review")
    return decision, rules, actions


def assess(inv: Investigation, llm_escalation: Optional[str] = None) -> dict:
    confidence = _confidence(inv)
    signals = [s for s in inv.signals]
    score = round(max(0.0, min(100.0, sum(s.points for s in signals))), 1)
    decision, rules, actions = decide(signals, confidence)
    if llm_escalation and ORDER[decision] < ORDER["REVIEW"]:
        decision = "REVIEW"
        rules.append(f"Agent escalation to human review: {llm_escalation}")

    # Counterfactuals: which single piece of evidence (or whole check) would flip the decision?
    counterfactuals: list[dict] = []
    for s in sorted([s for s in signals if s.points > 0], key=lambda s: -s.points):
        rest = [x for x in signals if x is not s]
        d2, _, _ = decide(rest, confidence)
        if d2 != decision:
            counterfactuals.append({
                "remove": s.description, "kind": "signal",
                "new_score": round(max(0, min(100, sum(x.points for x in rest))), 1), "new_decision": d2,
            })
    if not counterfactuals:
        for check in sorted({s.check for s in signals if s.points > 0}):
            rest = [x for x in signals if x.check != check]
            d2, _, _ = decide(rest, confidence)
            if d2 != decision:
                counterfactuals.append({
                    "remove": f"all evidence from {check}", "kind": "check",
                    "new_score": round(max(0, min(100, sum(x.points for x in rest))), 1), "new_decision": d2,
                })

    drivers = sorted([s for s in signals if s.points > 0], key=lambda s: -s.points)
    by_check: dict[str, float] = {}
    for s in signals:
        by_check[s.check] = round(by_check.get(s.check, 0) + s.points, 1)
    return {
        "decision": decision,
        "score": score,
        "confidence": confidence,
        "policy_rules": rules,
        "actions": actions if decision == "REVERIFY" else {"recapture": [], "confirm": []},
        "top_drivers": [{"description": s.description, "points": s.points, "strength": s.strength,
                         "check": s.check, "field": s.field, "evidence": s.evidence} for s in drivers[:6]],
        "points_by_check": by_check,
        "counterfactuals": counterfactuals[:4],
    }
