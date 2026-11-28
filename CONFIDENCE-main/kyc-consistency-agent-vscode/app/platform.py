"""Stateless, rules-only comparison interface for the platform."""
from __future__ import annotations

import re
from types import SimpleNamespace

from fastapi import HTTPException

from .checks.consistency import compare_applicant_fields, extract_document
from .checks.normalize import name_tokens, normalize_gender, normalize_id, normalize_name, parse_date
from .models import Application

_REQUIRED = ("name", "dob", "id_number")


def _uncertain_date(value: str) -> bool:
    value = value.strip()
    if re.fullmatch(r"\d{4}", value) or parse_date(value) is None:
        return True
    # Numeric day-first dates can also be valid month-first dates. ISO is explicit.
    match = re.fullmatch(r"(\d{1,2})[./\- ](\d{1,2})[./\- ]\d{4}", value)
    return bool(match and int(match[1]) <= 12 and int(match[2]) <= 12
                and int(match[1]) != int(match[2]))


def compare_application(application: Application) -> dict:
    ocr = application.document.ocr
    if not any(field.value.strip() for field in ocr.values()):
        raise HTTPException(status_code=422, detail={"message": "No usable OCR evidence"})
    # Nonempty punctuation is not usable evidence for names or IDs.
    unusable = [key for key, normalizer in (("name", normalize_name), ("id_number", normalize_id))
                if key in ocr and ocr[key].value.strip()
                and (not normalizer(ocr[key].value) or not re.search(r"[A-Z0-9]", normalizer(ocr[key].value)))]
    if unusable:
        raise HTTPException(status_code=422, detail={"message": "Unusable OCR evidence", "fields": unusable})

    # The upstream date parser raises for year zero; preserve it as unreadable evidence.
    safe_application = application.model_copy(deep=True)
    if safe_application.applicant.dob.strip() == "0000":
        safe_application.applicant.dob = ""
    for key in ("dob", "issue_date", "expiry_date"):
        field = safe_application.document.ocr.get(key)
        if field and field.value.strip() == "0000":
            field.value = ""
    state = SimpleNamespace(app=safe_application, doc={}, ocr_confidence=0.0, field_rows=[])
    _, _, extraction_signals = extract_document(state)
    _, _, comparison_signals = compare_applicant_fields(state)
    rows = state.field_rows
    for row in rows:
        if row["verdict"] == "match" and row["ocr_confidence"] < 0.6:
            row.update(verdict="unreadable", classification="format", pattern="low OCR confidence",
                       explanation="OCR confidence is low; recapture or confirm this field.")
        if row["field"] == "name" and row["verdict"] == "match" and any(
            len(token) == 1 for value in (application.applicant.full_name, ocr["name"].value)
            for token in name_tokens(value)
        ):
            row.update(verdict="partial", classification="format", pattern="initials",
                       explanation="Name contains initials; confirm the full name.")
        if row["field"] == "dob" and (_uncertain_date(application.applicant.dob) or _uncertain_date(ocr["dob"].value)):
            row.update(entered=application.applicant.dob, document=ocr["dob"].value,
                       verdict="unreadable", classification="format", pattern="incomplete or ambiguous date",
                       explanation="Date is incomplete, ambiguous, or unparseable; confirm using an unambiguous full date.")
        if row["field"] == "gender" and (normalize_gender(application.applicant.gender) is None
                                           or normalize_gender(ocr["gender"].value) is None):
            row.update(verdict="unreadable", classification="format", pattern="unrecognized value",
                       explanation="Gender could not be normalized; confirmation is required.")
    # Keep original signal classification and weights, but strip PII-bearing free text.
    signals = []
    for signal in extraction_signals + comparison_signals:
        item = signal.model_dump()
        item["description"] = f"{signal.check}: {signal.field or 'field'} requires attention"
        item["evidence"] = {}
        signals.append(item)
    reliable = all(key in ocr and ocr[key].value.strip() for key in _REQUIRED) and all(
                   row["verdict"] not in ("unreadable", "partial") and row["ocr_confidence"] >= 0.6
                   for row in rows)
    score = round(max(0.0, min(100.0, sum(s.points for s in extraction_signals + comparison_signals))), 1) if reliable else None
    return {"fields": rows, "signals": signals, "score": score,
            "limitations": ["Comparison only; no identity verification, OCR, signature checks, or fraud assessment.",
                            "Uncertain fields require confirmation; signals preserve original weights but omit sensitive evidence.",
                            "Score is the capped sum of comparison signals, not a calibrated fraud risk; unavailable for uncertain fields."]}
