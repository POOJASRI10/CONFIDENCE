"""Document-forensics tests: detection, localisation, false-positive rate, fusion with data checks."""
import copy
import io
import json
import base64
from types import SimpleNamespace as NS

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app import cardgen as C
from app.agent import run_investigation
from app.models import Application
from app.samples import PERSONAS, persona, seed_history


@pytest.fixture(autouse=True, scope="module")
def _seed():
    seed_history()


def _forensics(key_or_app):
    app = persona(key_or_app) if isinstance(key_or_app, str) else key_or_app
    inv = run_investigation(app, mode="rules")
    r = inv.results["analyze_document_forensics"]
    return inv, {f["field"]: f for f in r["data"].get("fields", [])}, r


def test_genuine_card_is_clean():
    inv, fields, r = _forensics("genuine_aadhaar")
    assert all(f["verdict"] == "clean" for f in fields.values())
    assert not [s for s in inv.signals if s.check == "analyze_document_forensics" and s.points > 0]


def test_false_positive_rate_on_genuine_cards():
    base = PERSONAS["genuine_aadhaar"]["app"]
    flagged = 0
    for seed in range(500, 530):
        a = copy.deepcopy(base)
        a["application_id"] = f"FP-{seed}"
        a["document"]["qr"] = None
        printed = {k: a["document"]["ocr"][k]["value"] for k in ("name", "dob", "gender", "id_number", "address")}
        b, bx = C.genuine_card(printed, "RESIDENT ID CARD", seed)
        a["document"].update(image_b64=b, field_boxes=bx)
        inv = run_investigation(Application.model_validate(a), mode="rules")
        flagged += any(s.check == "analyze_document_forensics" and s.points > 0 for s in inv.signals)
    assert flagged == 0


def test_passport_year_edit_localised_and_corroborated():
    inv, fields, _ = _forensics("tampered_passport")
    assert fields["dob"]["verdict"] == "edited" and "995" in fields["dob"]["where"]
    assert fields["name"]["verdict"] == fields["id_number"]["verdict"] == "clean"
    sig = next(s for s in inv.signals if s.id == "forensic_dob")
    assert sig.strength == "strong" and "Corroborated" in sig.description


def test_stolen_card_flags_exactly_the_retyped_fields():
    _, fields, _ = _forensics("stolen_id")
    edited = {k for k, f in fields.items() if f["verdict"] == "edited"}
    assert edited == {"name", "dob", "gender"}


def test_template_dna_links_victims_card():
    inv, _, r = _forensics("stolen_id")
    assert any("H-2041" in t for t in r["data"]["template_match"])


def test_ai_generated_card():
    inv, _, _ = _forensics("ai_generated")
    ids = {s.id for s in inv.signals}
    assert {"resampled", "no_sensor_noise"} <= ids
    assert inv.outcome["assessment"]["decision"] == "REVIEW"


def test_template_farm():
    inv, _, _ = _forensics("template_farm")
    assert any(s.id == "template_reuse" and "H-3100" in s.description for s in inv.signals)


def test_glare_gives_no_verdict_not_fraud():
    inv, fields, _ = _forensics("glare_aadhaar")
    assert fields["dob"]["verdict"].startswith("no verdict")
    assert inv.outcome["assessment"]["decision"] == "REVERIFY"


def test_clean_image_confirms_typo():
    inv, _, _ = _forensics("typo_pan")
    assert any(s.id == "forensic_clean_dob" for s in inv.signals)
    assert inv.outcome["assessment"]["actions"]["confirm"] == ["dob"]


def test_edit_in_paint_style_upload_is_caught():
    """Simulate a user editing the downloaded card in a paint program and uploading a PNG."""
    a = copy.deepcopy(PERSONAS["genuine_aadhaar"]["app"])
    a["application_id"] = "PAINT-1"
    im = C.decode(a["document"]["image_b64"]).convert("RGB")
    x, y, w, h = a["document"]["field_boxes"]["dob"]
    d = ImageDraw.Draw(im)
    d.rectangle((x, y, x + w, y + h), fill=tuple(int(v) for v in np.asarray(im)[y - 3, x + 2]))
    d.text((x + 6, y + 6), "12/03/1990", font=C._font(30), fill=(20, 24, 32))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    a["document"].update(image_b64=base64.b64encode(buf.getvalue()).decode(), capture_source="upload")
    a["document"]["ocr"]["dob"]["value"] = "12/03/1990"
    inv, fields, _ = _forensics(Application.model_validate(a))
    assert fields["dob"]["verdict"] == "edited"
    assert inv.outcome["assessment"]["decision"] in ("REVIEW", "REJECT")


def test_editing_software_metadata():
    a = copy.deepcopy(PERSONAS["typo_pan"]["app"])
    a["application_id"] = "EXIF-1"
    im = C.decode(a["document"]["image_b64"]).convert("RGB")
    ex = Image.Exif()
    ex[305] = "Adobe Photoshop 25.1"
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90, exif=ex.tobytes())
    a["document"]["image_b64"] = base64.b64encode(buf.getvalue()).decode()
    inv, _, _ = _forensics(Application.model_validate(a))
    assert any(s.id == "exif_editor" for s in inv.signals)


def test_no_image_degrades_gracefully():
    a = copy.deepcopy(PERSONAS["genuine_aadhaar"]["app"])
    a["application_id"] = "NOIMG-1"
    for k in ("image_b64", "field_boxes", "box_space", "capture_source"):
        a["document"].pop(k, None)
    inv = run_investigation(Application.model_validate(a), mode="rules")
    assert inv.outcome["assessment"]["decision"] == "APPROVE"
    assert inv.forensics_available is False


def test_vision_review_is_capped_and_only_escalates():
    from tests.test_agent import FakeClient, _tool
    verdict = {"verdict": "likely_fabricated", "confidence": 1.0,
               "findings": [{"field": "name", "issue": "font differs"}], "summary": "Name font differs."}
    fake = FakeClient([
        [_tool(1, "review_document_image")],
        [NS(type="text", text=json.dumps(verdict))],  # the vision call (structured output)
        [_tool(2, "finalize_assessment", escalate_to_review=False, escalation_reason="")],
        [NS(type="text", text="briefing")],
    ])
    fake._create_orig = fake._create

    def create(**kw):  # vision call has no tools: answer with end_turn + JSON text
        r = fake._create_orig(**kw)
        if "tools" not in kw:
            r.stop_reason = "end_turn"
        return r
    fake.messages = NS(create=create)
    fake.beta = NS(messages=NS(create=create))
    inv = run_investigation(persona("genuine_aadhaar"), client=fake)
    sig = next(s for s in inv.signals if s.check == "review_document_image")
    assert sig.strength == "medium" and sig.points <= 18
    assert inv.outcome["assessment"]["decision"] in ("REVERIFY", "REVIEW")  # never REJECT on vision alone
