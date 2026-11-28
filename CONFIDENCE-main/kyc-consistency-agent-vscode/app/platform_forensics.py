"""Stateless, image-only forensics interface for platform callers."""
from __future__ import annotations

import base64
import binascii
import io
from types import SimpleNamespace
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field
from PIL import Image, UnidentifiedImageError

from .checks.forensics import AVAILABLE, REF_SPACE, analyze_document_forensics
from .models import Application, DocumentInput, OcrField

FIELD_NAMES = frozenset({"name", "dob", "gender", "id_number", "address", "issue_date", "expiry_date"})
MAX_PIXELS = 16_000_000


class PlatformForensicsInput(BaseModel):
    """Focused alternative to Application; coordinates are [x, y, width, height]."""

    image_b64: str = Field(max_length=12_000_000)
    ocr: dict[str, OcrField]
    field_boxes: dict[str, list[int]]
    box_space: list[int] | None = None
    capture_source: Literal["live", "upload"] | None = None


def _bad(message: str) -> None:
    raise HTTPException(status_code=422, detail={"message": message})


def _validate_image_and_boxes(doc: DocumentInput | PlatformForensicsInput) -> None:
    if not doc.image_b64 or not doc.field_boxes or not doc.ocr:
        _bad("A document image, OCR fields, and field boxes are required")
    if set(doc.field_boxes) - FIELD_NAMES or set(doc.field_boxes) - set(doc.ocr):
        _bad("Field boxes must use supported OCR field names")
    space = doc.box_space or list(REF_SPACE)
    if len(space) != 2 or any(type(v) is not int or v <= 0 for v in space):
        _bad("box_space must contain positive width and height")
    for box in doc.field_boxes.values():
        if (len(box) != 4 or any(type(v) is not int for v in box)
                or box[0] < 0 or box[1] < 0 or box[2] <= 0 or box[3] <= 0
                or box[0] + box[2] > space[0] or box[1] + box[3] > space[1]):
            _bad("Each field box must fit within box_space")
    try:
        raw = base64.b64decode(doc.image_b64, validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format not in {"JPEG", "PNG"} or min(image.size) < 32 or image.width * image.height > MAX_PIXELS:
                _bad("Image must be a JPEG or PNG between 32 and 16 million pixels")
            width, height = image.size
            image.verify()
    except (ValueError, binascii.Error, UnidentifiedImageError, OSError):
        _bad("Invalid JPEG or PNG image")
    if not any(int(box[2] * width / space[0]) > 8 and int(box[3] * height / space[1]) > 8
               for box in doc.field_boxes.values()):
        _bad("No field box is large enough for image analysis")


def _indicators(values: list[str]) -> list[str]:
    out = []
    for value in values:
        if value.startswith("painted-over background"):
            out.append("painted_background")
        elif "baseline" in value:
            out.append("baseline_variation")
        elif "different ink" in value:
            out.append("ink_variation")
        elif value.startswith("error level"):
            out.append("error_level_variation")
    return out


def _description(signal) -> str:
    if signal.field:
        if signal.id.startswith("forensic_glare_"):
            return f"Glare prevents analysis of the {signal.field} field."
        return f"Image analysis found editing indicators in the {signal.field} field."
    return {
        "exif_editor": "Image metadata names editing software.",
        "upload_no_camera": "Uploaded image has no camera metadata.",
        "resampled": "Image shows a periodic resampling trace.",
        "no_sensor_noise": "Image has very little camera sensor noise.",
    }.get(signal.id, "Image analysis found an anomaly.")


def analyze_platform_forensics(body: Application | PlatformForensicsInput) -> dict:
    if not AVAILABLE:
        raise HTTPException(status_code=503, detail={"message": "Image forensics unavailable"})
    doc = body.document if isinstance(body, Application) else body
    _validate_image_and_boxes(doc)
    # The algorithm only needs app.document, app.application_id, and existing signals.
    # In this route there are no prior data signals or history matches to fuse in.
    inv = SimpleNamespace(app=SimpleNamespace(document=doc), signals=[], forensics_available=None,
                          image_fingerprint=None)
    _, data, signals = analyze_document_forensics(inv, history_store=None, include_heatmap=False)
    findings = [{"field": row["field"], "verdict": row["verdict"],
                 "indicators": _indicators(row.get("indicators", [])),
                 "max_flat": row.get("max_flat"), "ela": row.get("ela")}
                for row in data["fields"]]
    clean_signals = [{"id": signal.id, "check": signal.check, "field": signal.field,
                      "points": signal.points, "strength": signal.strength,
                      "action_hint": signal.action_hint, "description": _description(signal), "evidence": {}}
                     for signal in signals]
    positive = sum(signal.points > 0 for signal in signals)
    summary = ("No image editing indicators detected." if not positive else
               f"{positive} image forensic indicator(s) detected.")
    score = round(min(100.0, sum(max(0, signal.points) for signal in signals)), 1)
    return {"summary": summary, "findings": findings, "signals": clean_signals, "score": score,
            "limitations": ["Image-only heuristic score; not a fraud probability or identity decision.",
                            "No history matching, data corroboration, OCR extraction, or LLM review was performed.",
                            "Glare or poor image quality can prevent a field verdict."]}
