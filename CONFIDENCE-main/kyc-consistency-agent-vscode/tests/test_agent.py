from types import SimpleNamespace as NS

import pytest
from fastapi.testclient import TestClient

from app.agent import ClaudeOrchestrator, run_investigation
from app.checks import validators as V
from app.checks.name_match import match_cross_script, match_names
from app.checks.normalize import parse_date
from app.checks.typo import classify_date, classify_string
from app.history import STORE
from app.investigation import Investigation
from app.main import app
from app.samples import AADHAAR_RAHUL, PERSONAS, persona, seed_history


@pytest.fixture(autouse=True, scope="module")
def _seed():
    seed_history()


# ---------------------------------------------------------------- validators
def test_verhoeff_and_aadhaar():
    assert V.validate_aadhaar(AADHAAR_RAHUL).valid
    bad = AADHAAR_RAHUL[:-1] + str((int(AADHAAR_RAHUL[-1]) + 1) % 10)
    assert not V.validate_aadhaar(bad).valid


def test_pan_rules():
    assert V.validate_pan("AJKPI4821L", "IYER").valid
    assert "5th character" in V.validate_pan("AJKPS4821L", "IYER").reason
    assert not V.validate_pan("AJKCI4821L", "IYER").valid  # company PAN


def test_mrz_roundtrip_and_tamper():
    lines = V.build_td3("MEHTA", "ARJUN", "Z1234567", "IND", "980312", "M", "310604")
    assert V.parse_td3(lines).all_valid
    tampered = [lines[0], lines[1][:13] + "950312" + lines[1][19:]]
    assert not V.parse_td3(tampered).checks["dob"]


# ---------------------------------------------------------------- matching
@pytest.mark.parametrize("entered,doc", [
    ("Rahul K. Sharma", "Rahul Kumar Sharma"), ("R K Sharma", "RAHUL KUMAR SHARMA"),
    ("Sharma Rahul Kumar", "Rahul Kumar Sharma"), ("Mohammed Irfan", "Mohammad Irfan"),
    ("Priya Iyer", "Priya Venkatesh Iyer"),
])
def test_genuine_name_variants_match(entered, doc):
    assert match_names(entered, doc).score >= 0.9


def test_changed_first_name_does_not_match():
    assert match_names("Rohit Kumar Sharma", "Rahul Kumar Sharma").score < 0.75


def test_cross_script():
    assert match_cross_script("Rahul Kumar Sharma", "राहुल कुमार शर्मा").score >= 0.95
    assert match_cross_script("Rohit Kumar Sharma", "राहुल कुमार शर्मा").score < 0.85


def test_typo_vs_fraud():
    assert classify_date(parse_date("21-03-1992"), parse_date("12-03-1992")).kind == "typo"
    assert classify_date(parse_date("03-12-1995"), parse_date("12-03-1995")).pattern == "day/month swap"
    assert classify_date(parse_date("12-03-1995"), parse_date("12-03-1998")).pattern == "year shifted"
    assert classify_string("AJKPI4821L", "AJKPI4812L").kind == "typo"
    assert classify_string("AJKPI4821L", "QWEPZ9999X").kind == "substantive"


# ---------------------------------------------------------------- end-to-end personas (rules)
EXPECTED = {"genuine_aadhaar": "APPROVE", "typo_pan": "REVERIFY", "tampered_passport": "REJECT",
            "stolen_id": "REJECT", "glare_aadhaar": "REVERIFY", "script_tamper": "REJECT",
            "ai_generated": "REVIEW", "template_farm": "REVIEW"}


@pytest.mark.parametrize("key", list(PERSONAS))
def test_persona_decisions(key):
    inv = run_investigation(persona(key), mode="rules")
    assert inv.outcome["assessment"]["decision"] == EXPECTED[key]
    assert inv.ledger.verify()


def test_clean_application_skips_adaptive_checks():
    inv = run_investigation(persona("genuine_aadhaar"), mode="rules")
    assert {s["check"] for s in inv.skipped} == {"check_behavioral_familiarity", "cross_check_context",
                                                 "review_document_image"}


def test_glare_never_goes_to_review():
    a = run_investigation(persona("glare_aadhaar"), mode="rules").outcome["assessment"]
    assert a["actions"]["recapture"] == ["dob"]


def test_tamper_recovers_original_value():
    a = run_investigation(persona("tampered_passport"), mode="rules").outcome["assessment"]
    mrz = next(d for d in a["top_drivers"] if d["check"] == "check_internal_document_consistency")
    assert mrz["evidence"]["recovered_original"] == "1998-03-12"


def test_ledger_detects_tampering():
    inv = run_investigation(persona("typo_pan"), mode="rules")
    inv.ledger.entries[2]["action"] = "check:something_else"
    assert not inv.ledger.verify()


# ---------------------------------------------------------------- Claude orchestrator (scripted fake client)
def _tool(i, name, **inp):
    return NS(type="tool_use", id=f"tu_{i}", name=name, input={"reason": f"r{i}", **inp})


class FakeClient:
    def __init__(self, script):
        self.script, self.calls = list(script), []
        self.beta = NS(messages=NS(create=self._create))
        self.messages = NS(create=self._create)

    def _create(self, **kw):
        self.calls.append(kw)
        blocks = self.script.pop(0)
        if isinstance(blocks, Exception):
            raise blocks
        stop = "tool_use" if any(b.type == "tool_use" for b in blocks) else "end_turn"
        return NS(stop_reason=stop, content=blocks)


def test_claude_policy_runs_mandatory_checks_and_escalation_only_raises():
    fake = FakeClient([
        [_tool(1, "compare_applicant_fields")],
        [_tool(2, "finalize_assessment", escalate_to_review=True, escalation_reason="test pattern")],
        [NS(type="text", text="Reviewer briefing.")],
    ])
    inv = run_investigation(persona("genuine_aadhaar"), client=fake)
    a = inv.outcome["assessment"]
    ran = [t["check"] for t in inv.timeline]
    for c in ("validate_id_structure", "check_internal_document_consistency", "analyze_document_forensics",
              "search_application_history"):
        assert c in ran  # policy filled in what the agent skipped
    assert any(t["actor"] == "policy" for t in inv.timeline)
    assert a["decision"] == "REVIEW"  # escalation honoured
    assert inv.outcome["briefing"] == "Reviewer briefing."
    req = fake.calls[0]
    assert req["model"] == "claude-opus-5-5" and req["thinking"] == {"type": "adaptive"}
    # tool results returned to the model reference the tool_use ids
    msgs = fake.calls[1]["messages"]  # [user, assistant(tool_use), user(tool_result), ...]
    assert msgs[2]["role"] == "user" and msgs[2]["content"][0]["tool_use_id"] == "tu_1"


def test_claude_cannot_downgrade_fraud():
    fake = FakeClient([
        [_tool(1, "finalize_assessment", escalate_to_review=False, escalation_reason="")],
        [NS(type="text", text="ok")],
    ])
    inv = run_investigation(persona("stolen_id"), client=fake)
    assert inv.outcome["assessment"]["decision"] in ("REVIEW", "REJECT")


def test_claude_api_error_falls_back_to_rules():
    import anthropic
    import httpx
    err = anthropic.APIConnectionError(request=httpx.Request("POST", "https://api.anthropic.com"))
    fake = FakeClient([[_tool(1, "extract_document")], err])
    inv = run_investigation(persona("typo_pan"), client=fake)
    assert inv.orchestrator == "claude→rules"
    assert inv.outcome["assessment"]["decision"] == "REVERIFY"
    assert any("unavailable" in n for n in inv.outcome["notes"])


# ---------------------------------------------------------------- API
def test_api_roundtrip():
    with TestClient(app) as c:
        assert len(c.get("/api/personas").json()) == len(PERSONAS)
        body = c.get("/api/personas/stolen_id").json()
        r = c.post("/api/verify?mode=rules", json=body).json()
        assert r["decision"] == "REJECT" and r["audit"]["verified"]
        assert any(l["application_id"] == "H-2041" for l in r["linked_applications"])
        assert c.get("/").status_code == 200
