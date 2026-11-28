"""Optional Claude vision review of the card image (adaptive; Claude orchestrator only).

Pixel statistics miss semantic problems a human examiner would spot (inconsistent fonts
across the card, portrait edges, layout that doesn't fit the document type). Claude looks
at the image and returns a structured verdict. Its weight is capped at "medium": a model's
visual opinion can escalate a case but can never cause a rejection by itself.
"""
from __future__ import annotations

import base64
import json
from typing import TYPE_CHECKING

from ..models import Signal

if TYPE_CHECKING:
    from ..investigation import Investigation

SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["genuine", "suspicious", "likely_fabricated"]},
        "confidence": {"type": "number"},
        "findings": {"type": "array", "items": {"type": "object", "properties": {
            "field": {"type": "string"}, "issue": {"type": "string"}},
            "required": ["field", "issue"], "additionalProperties": False}},
        "summary": {"type": "string"},
    },
    "required": ["verdict", "confidence", "findings", "summary"],
    "additionalProperties": False,
}

PROMPT = """You are a document examiner. This is a {doc_type} specimen card submitted during onboarding.
Pixel forensics already reported: {pixel_summary}
Examine the image for signs of alteration or fabrication: characters whose font, size, weight,
colour or baseline differ from neighbouring text; interrupted background print around a field;
portrait edges; layout inconsistencies; signs of AI generation. Ignore glare and blur, which are
capture-quality problems, not fraud. Report findings per field and an overall verdict with a
confidence between 0 and 1."""


def _media_type(b64: str) -> str:
    head = base64.b64decode(b64[:32])
    return "image/png" if head.startswith(b"\x89PNG") else "image/jpeg"


def review_document_image(inv: "Investigation"):
    doc = inv.app.document
    if inv.llm_client is None:
        raise RuntimeError("Vision review requires the Claude orchestrator (no API client available)")
    if not doc.image_b64:
        return "No document image to review.", {}, []
    from ..agent import MODEL
    pixel = inv.results.get("analyze_document_forensics", {}).get("summary", "not run")
    resp = inv.llm_client.messages.create(
        model=MODEL,
        max_tokens=4000,
        output_config={"effort": "low", "format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{"role": "user", "content": [
            {"type": "image", "source": {"type": "base64", "media_type": _media_type(doc.image_b64),
                                         "data": doc.image_b64}},
            {"type": "text", "text": PROMPT.format(doc_type=doc.doc_type, pixel_summary=pixel)},
        ]}],
    )
    if resp.stop_reason == "refusal":
        return "Vision review declined by the model; no verdict.", {}, []
    text = next(b.text for b in resp.content if b.type == "text")
    v = json.loads(text)
    conf = max(0.0, min(1.0, float(v.get("confidence", 0))))
    signals: list[Signal] = []
    if v["verdict"] == "likely_fabricated":
        signals.append(Signal(id="vision_fabricated", check="review_document_image", points=round(18 * conf, 1),
                              strength="medium", action_hint="review",
                              description=f"Vision review: likely fabricated ({conf:.0%}). {v['summary']}",
                              evidence={"findings": v["findings"]}))
    elif v["verdict"] == "suspicious":
        signals.append(Signal(id="vision_suspicious", check="review_document_image", points=round(8 * conf, 1),
                              strength="weak", action_hint="review",
                              description=f"Vision review: suspicious ({conf:.0%}). {v['summary']}",
                              evidence={"findings": v["findings"]}))
    summary = f"Claude vision verdict: {v['verdict']} ({conf:.0%}). {v['summary']}"
    return summary, v, signals
