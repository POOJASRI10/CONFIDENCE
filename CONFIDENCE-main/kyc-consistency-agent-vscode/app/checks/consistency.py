"""The seven data-consistency checks the agent can run.

Every check reads the Investigation state, may store intermediate results on it, and
returns (summary, data, signals). Positive signal points add identity risk.
"""
from __future__ import annotations

import re
from datetime import date
from typing import TYPE_CHECKING

from rapidfuzz import fuzz

from ..models import Signal
from . import validators as V
from .name_match import match_cross_script, match_names
from .normalize import (extract_pin, normalize_address, normalize_gender, normalize_id,
                        normalize_name, parse_date, pin_to_region)
from .typo import classify_date, classify_string

if TYPE_CHECKING:
    from ..investigation import Investigation

LOW_OCR = 0.6
KEY_FIELDS = ("name", "dob", "gender", "id_number")
FIELD_LABELS = {"name": "Name", "dob": "Date of birth", "gender": "Gender", "id_number": "ID number",
                "address": "Address", "pin_code": "PIN code"}


def _age(dob: date, on: date | None = None) -> int:
    on = on or date.today()
    return on.year - dob.year - ((on.month, on.day) < (dob.month, dob.day))


def _iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


# ------------------------------------------------------------------ 1. extraction
def extract_document(inv: "Investigation"):
    doc = inv.app.document
    norm: dict[str, dict] = {}
    signals: list[Signal] = []
    for key, f in doc.ocr.items():
        if key == "name":
            value = normalize_name(f.value)
        elif key in ("dob", "issue_date", "expiry_date"):
            value = _iso(parse_date(f.value))
        elif key == "gender":
            value = normalize_gender(f.value)
        elif key == "id_number":
            value = normalize_id(f.value)
        elif key == "address":
            value = normalize_address(f.value)
        else:
            value = f.value
        norm[key] = {"raw": f.value, "value": value, "confidence": f.confidence}
        if key in KEY_FIELDS and f.confidence < LOW_OCR:
            signals.append(Signal(
                id=f"ocr_low_{key}", check="extract_document", field=key, points=2, strength="weak",
                action_hint="recapture",
                description=f"Low OCR confidence on '{key}' ({f.confidence:.0%}): glare/blur likely",
                evidence={"raw": f.value, "confidence": f.confidence},
            ))
    if "address" in norm:
        norm["pin_code"] = {"raw": extract_pin(doc.ocr["address"].value),
                            "value": extract_pin(doc.ocr["address"].value),
                            "confidence": doc.ocr["address"].confidence}
    inv.doc = norm
    key_conf = [norm[k]["confidence"] for k in KEY_FIELDS if k in norm]
    inv.ocr_confidence = sum(key_conf) / len(key_conf) if key_conf else 0.0
    sources = ["printed text"] + (["MRZ"] if doc.mrz else []) + (["secure QR"] if doc.qr else []) \
        + (["second-script name"] if doc.native_name else [])
    low = [s.field for s in signals]
    summary = (f"Extracted {len(norm)} fields from {doc.doc_type.upper()}; mean OCR confidence on key "
               f"fields {inv.ocr_confidence:.0%}. Data sources on card: {', '.join(sources)}."
               + (f" Low-confidence: {', '.join(low)}." if low else ""))
    data = {"fields": {k: {"value": v["value"], "confidence": v["confidence"]} for k, v in norm.items()},
            "sources": sources}
    return summary, data, signals


# ------------------------------------------------------------------ 2. ID structure + document logic
def validate_id_structure(inv: "Investigation"):
    doc_type = inv.app.document.doc_type
    signals: list[Signal] = []
    doc_id = inv.doc.get("id_number", {}).get("value") or ""
    id_conf = inv.doc.get("id_number", {}).get("confidence", 1.0)
    entered_id = normalize_id(inv.app.applicant.id_number)
    surname = (inv.doc.get("name", {}).get("value") or "").split()[-1:] or [None]

    def run(num: str):
        if doc_type == "aadhaar":
            return V.validate_aadhaar(num)
        if doc_type == "pan":
            return V.validate_pan(num, surname[0])
        if doc_type == "mock_id":
            return V.validate_mock_id(num)
        if doc_type == "passport":
            ok = bool(re.fullmatch(r"[A-Z0-9]{8,9}", num))
            return V.IdCheck(ok, "Passport number format valid" if ok else "Passport number format invalid")
        return V.IdCheck(True, "No validator")

    doc_res, ent_res = run(doc_id), run(entered_id)
    if not doc_res.valid:
        if id_conf < LOW_OCR:
            signals.append(Signal(id="doc_id_unreadable", check="validate_id_structure", field="id_number",
                                  points=5, strength="weak", action_hint="recapture",
                                  description=f"Document ID failed validation but OCR confidence is low "
                                              f"({id_conf:.0%}): likely a misread",
                                  evidence={"reason": doc_res.reason}))
        elif doc_type == "pan" and "5th character" in doc_res.reason:
            signals.append(Signal(id="pan_surname_initial", check="validate_id_structure", field="id_number",
                                  points=22, strength="medium", action_hint="review",
                                  description=f"PAN structure contradicts the holder's name: {doc_res.reason}",
                                  evidence={"pan": doc_id, "surname": surname[0]}))
        else:
            signals.append(Signal(id="doc_id_invalid", check="validate_id_structure", field="id_number",
                                  points=35, strength="strong", action_hint="review",
                                  description=f"Document ID number fails structural validation: {doc_res.reason}",
                                  evidence={"id": doc_id, "reason": doc_res.reason}))
    if doc_res.valid and not ent_res.valid:
        signals.append(Signal(id="entered_id_invalid", check="validate_id_structure", field="id_number",
                              points=3, strength="weak", action_hint="confirm",
                              description=f"Entered ID number is invalid ({ent_res.reason}) while the "
                                          "document's is valid: likely a typing error",
                              evidence={"entered": entered_id}))

    # Document logic (dates must make sense)
    dob = parse_date(inv.doc.get("dob", {}).get("value") or "")
    issue = parse_date(inv.doc.get("issue_date", {}).get("value") or "")
    expiry = parse_date(inv.doc.get("expiry_date", {}).get("value") or "")
    logic = []
    if dob and issue and issue <= dob:
        logic.append(("issue_before_dob", 30, "strong", "Issue date is before the date of birth"))
    if issue and expiry and expiry <= issue:
        logic.append(("expiry_before_issue", 25, "strong", "Expiry date is before the issue date"))
    if dob and not (0 <= _age(dob) <= 110):
        logic.append(("implausible_age", 30, "strong", f"Implied age {_age(dob)} is implausible"))
    if dob and _age(dob) < 18:
        logic.append(("minor", 10, "medium", f"Applicant is a minor (age {_age(dob)})"))
    if expiry and expiry < date.today():
        logic.append(("expired", 15, "medium", f"Document expired on {expiry.isoformat()}"))
    for sid, pts, strength, desc in logic:
        signals.append(Signal(id=f"logic_{sid}", check="validate_id_structure", points=pts, strength=strength,
                              action_hint="review", description=desc))
    summary = (f"Document ID: {'valid' if doc_res.valid else 'INVALID'} ({doc_res.reason}). "
               f"Entered ID: {'valid' if ent_res.valid else 'invalid'} ({ent_res.reason}). "
               + (f"{len(logic)} document-logic issue(s)." if logic else "Document dates are logically consistent."))
    return summary, {"document_id": doc_res.__dict__, "entered_id": ent_res.__dict__,
                     "logic_issues": [l[3] for l in logic]}, signals


# ------------------------------------------------------------------ 3. form vs document
def compare_applicant_fields(inv: "Investigation"):
    a = inv.app.applicant
    rows: list[dict] = []
    signals: list[Signal] = []

    def conf(k):
        return inv.doc.get(k, {}).get("confidence", 1.0)

    def add(field, entered, document, score, verdict, kind, pattern, explanation, pts, strength, hint):
        rows.append({"field": field, "entered": entered, "document": document,
                     "ocr_confidence": conf(field if field != "pin_code" else "address"),
                     "match_score": round(score, 3), "verdict": verdict, "classification": kind,
                     "pattern": pattern, "explanation": explanation})
        if pts:
            signals.append(Signal(id=f"field_{field}", check="compare_applicant_fields", field=field,
                                  points=pts, strength=strength, action_hint=hint,
                                  description=f"{FIELD_LABELS.get(field, field)}: {explanation}",
                                  evidence={"entered": entered, "document": document,
                                            "match_score": round(score, 3), "ocr_confidence": conf(field)}))

    # Name
    if "name" in inv.doc:
        nm = match_names(a.full_name, inv.doc["name"]["value"] or "")
        expl = f"{nm.score:.0%} match via {nm.method}" + (f" ({'; '.join(nm.notes)})" if nm.notes else "")
        if nm.score >= 0.9:
            add("name", a.full_name, inv.doc["name"]["raw"], nm.score, "match", "match", nm.method, expl, 0, "info", None)
        elif conf("name") < LOW_OCR:
            add("name", a.full_name, inv.doc["name"]["raw"], nm.score, "unreadable", "format", "low OCR confidence",
                expl + "; OCR unreliable", 4, "weak", "recapture")
        elif nm.score >= 0.75:
            add("name", a.full_name, inv.doc["name"]["raw"], nm.score, "partial", "typo", nm.method, expl, 8, "weak", "confirm")
        else:
            add("name", a.full_name, inv.doc["name"]["raw"], nm.score, "mismatch", "substantive", nm.method, expl, 30, "strong", "review")

    # DOB
    if "dob" in inv.doc:
        e, d = parse_date(a.dob), parse_date(inv.doc["dob"]["value"] or "")
        c = classify_date(e, d)
        doc_disp = inv.doc["dob"]["raw"]
        if c.kind == "match":
            add("dob", a.dob, doc_disp, 1.0, "match", "match", c.pattern, c.explanation, 0, "info", None)
        elif conf("dob") < LOW_OCR:
            add("dob", a.dob, doc_disp, 0.0, "unreadable", "format", "low OCR confidence",
                f"{c.explanation}; but OCR confidence is only {conf('dob'):.0%}", 4, "weak", "recapture")
        elif c.kind in ("typo", "format"):
            add("dob", a.dob, doc_disp, 0.8, "minor", c.kind, c.pattern, c.explanation, 10, "weak", "confirm")
        else:
            pts = 35 if c.pattern == "year shifted" else 30
            add("dob", a.dob, doc_disp, 0.0, "mismatch", "substantive", c.pattern, c.explanation, pts, "strong", "review")

    # Gender
    if "gender" in inv.doc:
        eg, dg = normalize_gender(a.gender), inv.doc["gender"]["value"]
        if eg == dg:
            add("gender", a.gender, inv.doc["gender"]["raw"], 1.0, "match", "match", "identical", "Same", 0, "info", None)
        elif conf("gender") < LOW_OCR:
            add("gender", a.gender, inv.doc["gender"]["raw"], 0.0, "unreadable", "format", "low OCR confidence",
                "Differs but OCR unreliable", 3, "weak", "recapture")
        else:
            add("gender", a.gender, inv.doc["gender"]["raw"], 0.0, "mismatch", "substantive", "different value",
                "Gender on form differs from document", 15, "medium", "review")

    # ID number
    if "id_number" in inv.doc:
        ei, di = normalize_id(a.id_number), inv.doc["id_number"]["value"] or ""
        c = classify_string(ei, di)
        if c.kind == "match":
            add("id_number", a.id_number, inv.doc["id_number"]["raw"], 1.0, "match", "match", c.pattern, c.explanation, 0, "info", None)
        elif conf("id_number") < LOW_OCR:
            add("id_number", a.id_number, inv.doc["id_number"]["raw"], 0.0, "unreadable", "format",
                "low OCR confidence", f"{c.explanation}; OCR unreliable", 4, "weak", "recapture")
        elif c.kind == "typo":
            add("id_number", a.id_number, inv.doc["id_number"]["raw"], 0.85, "minor", "typo", c.pattern, c.explanation, 10, "weak", "confirm")
        else:
            add("id_number", a.id_number, inv.doc["id_number"]["raw"], 0.0, "mismatch", "substantive", c.pattern,
                c.explanation, 35, "strong", "review")

    # Address + PIN (not every document carries an address, e.g. PAN / passport data page)
    if "address" in inv.doc and a.address:
        s = fuzz.token_set_ratio(normalize_address(a.address), inv.doc["address"]["value"] or "") / 100
        ep = a.pin_code or extract_pin(a.address)
        dp = inv.doc.get("pin_code", {}).get("value")
        if ep and dp and ep != dp:
            add("pin_code", ep, dp, 0.0, "mismatch", "substantive", "different PIN",
                f"PIN {ep} ({pin_to_region(ep) or '?'}) vs document PIN {dp} ({pin_to_region(dp) or '?'}); "
                "may be a recent move", 6, "weak", "confirm")
        if s >= 0.75:
            add("address", a.address, inv.doc["address"]["raw"], s, "match", "match", "token set",
                f"{s:.0%} token overlap after expanding abbreviations", 0, "info", None)
        else:
            add("address", a.address, inv.doc["address"]["raw"], s, "partial", "substantive", "token set",
                f"Only {s:.0%} token overlap", 5, "weak", "confirm")

    mism = [r["field"] for r in rows if r["verdict"] != "match"]
    summary = (f"Compared {len(rows)} fields: " +
               ("all consistent." if not mism else f"differences in {', '.join(mism)}."))
    inv.field_rows = rows
    return summary, {"fields": rows}, signals


# ------------------------------------------------------------------ 4. multi-source agreement on the card
def check_internal_document_consistency(inv: "Investigation"):
    doc = inv.app.document
    printed = {k: v["value"] for k, v in inv.doc.items()}
    signals: list[Signal] = []
    table: list[dict] = []  # per field: which source says what

    def row(field, sources: dict[str, str | None], agree: bool, note: str = ""):
        table.append({"field": field, "sources": sources, "agree": agree, "note": note})

    # --- Passport MRZ
    if doc.mrz:
        try:
            mrz = V.parse_td3(doc.mrz)
        except ValueError as e:
            signals.append(Signal(id="mrz_unparseable", check="check_internal_document_consistency",
                                  points=20, strength="medium", action_hint="recapture",
                                  description=f"MRZ could not be parsed: {e}"))
            mrz = None
        if mrz:
            bad = [k for k, ok in mrz.checks.items() if not ok]
            if bad:
                signals.append(Signal(id="mrz_checkdigit", check="check_internal_document_consistency",
                                      points=min(30 + 10 * (len(bad) - 1), 45), strength="strong",
                                      action_hint="review",
                                      description=f"MRZ check digit failure on {', '.join(bad)}: the MRZ itself was altered",
                                      evidence={"failed": bad}))
            mrz_name = f"{mrz.given_names} {mrz.surname}".strip()
            nm = match_names(mrz_name, printed.get("name") or "")
            row("name", {"printed": printed.get("name"), "MRZ": mrz_name}, nm.score >= 0.9)
            if nm.score < 0.9:
                signals.append(Signal(id="mrz_name", check="check_internal_document_consistency", field="name",
                                      points=35, strength="strong", action_hint="review",
                                      description=f"Printed name '{printed.get('name')}' differs from MRZ name '{mrz_name}'",
                                      evidence={"printed": printed.get("name"), "mrz": mrz_name}))
            mdob = _iso(parse_date(mrz.dob_yymmdd, mrz_kind="dob"))
            agree = mdob == printed.get("dob")
            row("dob", {"printed": printed.get("dob"), "MRZ": mdob}, agree,
                "" if agree else f"Original value recovered from MRZ: {mdob}")
            if not agree:
                signals.append(Signal(id="mrz_dob", check="check_internal_document_consistency", field="dob",
                                      points=40, strength="strong", action_hint="review",
                                      description=f"Printed DOB {printed.get('dob')} contradicts MRZ DOB {mdob}; "
                                                  f"the printed field was likely edited (original value: {mdob})",
                                      evidence={"printed": printed.get("dob"), "mrz": mdob, "recovered_original": mdob}))
            agree = mrz.passport_number == (printed.get("id_number") or "")
            row("id_number", {"printed": printed.get("id_number"), "MRZ": mrz.passport_number}, agree)
            if not agree:
                signals.append(Signal(id="mrz_id", check="check_internal_document_consistency", field="id_number",
                                      points=40, strength="strong", action_hint="review",
                                      description=f"Printed passport number differs from MRZ ({mrz.passport_number})",
                                      evidence={"printed": printed.get("id_number"), "mrz": mrz.passport_number}))
            msex = normalize_gender(mrz.sex)
            agree = msex == printed.get("gender")
            row("gender", {"printed": printed.get("gender"), "MRZ": msex}, agree)
            if not agree:
                signals.append(Signal(id="mrz_gender", check="check_internal_document_consistency", field="gender",
                                      points=25, strength="strong", action_hint="review",
                                      description="Printed sex differs from MRZ"))
            mexp = _iso(parse_date(mrz.expiry_yymmdd, mrz_kind="expiry"))
            if printed.get("expiry_date"):
                agree = mexp == printed.get("expiry_date")
                row("expiry_date", {"printed": printed.get("expiry_date"), "MRZ": mexp}, agree)
                if not agree:
                    signals.append(Signal(id="mrz_expiry", check="check_internal_document_consistency",
                                          points=20, strength="medium", action_hint="review",
                                          description=f"Printed expiry differs from MRZ expiry {mexp}"))

    # --- Secure QR / barcode
    if doc.qr:
        if not doc.qr.signature_valid:
            signals.append(Signal(id="qr_signature", check="check_internal_document_consistency",
                                  points=40, strength="strong", action_hint="review",
                                  description="Secure QR digital signature is INVALID: QR data was forged or altered"))
        q = doc.qr.fields
        if "name" in q:
            nm = match_names(q["name"], printed.get("name") or "")
            row("name", {"printed": printed.get("name"), "QR": normalize_name(q["name"])}, nm.score >= 0.9)
            if nm.score < 0.9:
                signals.append(Signal(id="qr_name", check="check_internal_document_consistency", field="name",
                                      points=35, strength="strong", action_hint="review",
                                      description=f"Printed name differs from signed QR name '{q['name']}'",
                                      evidence={"printed": printed.get("name"), "qr": q["name"]}))
        if "dob" in q:
            qd = _iso(parse_date(q["dob"]))
            agree = qd == printed.get("dob")
            row("dob", {"printed": printed.get("dob"), "QR": qd}, agree,
                "" if agree else f"Original value recovered from QR: {qd}")
            if not agree:
                signals.append(Signal(id="qr_dob", check="check_internal_document_consistency", field="dob",
                                      points=40, strength="strong", action_hint="review",
                                      description=f"Printed DOB contradicts signed QR DOB {qd} (original value recovered)",
                                      evidence={"printed": printed.get("dob"), "qr": qd, "recovered_original": qd}))
        if "gender" in q:
            agree = normalize_gender(q["gender"]) == printed.get("gender")
            row("gender", {"printed": printed.get("gender"), "QR": normalize_gender(q["gender"])}, agree)
            if not agree:
                signals.append(Signal(id="qr_gender", check="check_internal_document_consistency", field="gender",
                                      points=25, strength="strong", action_hint="review",
                                      description="Printed gender differs from signed QR"))
        if "id_last4" in q:
            agree = (printed.get("id_number") or "")[-4:] == q["id_last4"]
            row("id_number", {"printed": printed.get("id_number"), "QR (last 4)": q["id_last4"]}, agree)
            if not agree:
                signals.append(Signal(id="qr_id", check="check_internal_document_consistency", field="id_number",
                                      points=35, strength="strong", action_hint="review",
                                      description="Last 4 digits of printed ID differ from signed QR"))

    # --- Second-script name
    if doc.native_name:
        cm = match_cross_script(printed.get("name") or "", doc.native_name)
        row("name", {"printed (Latin)": printed.get("name"), "printed (native script)": cm.notes[0].split("-> ")[-1].strip("'")},
            cm.score >= 0.85, cm.notes[0])
        if cm.score < 0.85:
            signals.append(Signal(id="script_name", check="check_internal_document_consistency", field="name",
                                  points=30, strength="strong", action_hint="review",
                                  description=f"English name '{printed.get('name')}' does not match the native-script "
                                              f"name on the same card ({'; '.join(cm.notes)}). Forgers often edit only one script",
                                  evidence={"latin": printed.get("name"), "native": doc.native_name,
                                            "score": cm.score}))

    # Inclusion guardrail: if the printed field was itself read with low OCR confidence, a
    # disagreement is far more likely a misread (glare/blur) than a forgery -> recapture.
    for s in signals:
        if s.field in KEY_FIELDS and inv.doc.get(s.field, {}).get("confidence", 1.0) < LOW_OCR:
            c = inv.doc[s.field]["confidence"]
            s.points, s.strength, s.action_hint = 3, "weak", "recapture"
            s.description = re.sub(r";? ?\(?(the printed field was likely edited )?\(?original value[^)]*\)", "",
                                   s.description).strip()
            s.evidence.pop("recovered_original", None)
            s.description += (f". Printed field OCR confidence is only {c:.0%}, so this is most likely a "
                              "misread, not tampering")
            for r in table:
                if r["field"] == s.field and not r["agree"]:
                    r["note"] = (r["note"] + "; " if r["note"] else "") + "low OCR confidence: likely misread"

    has_secondary = bool(doc.mrz or doc.qr or doc.native_name)
    inv.has_secondary_source = has_secondary
    disagreements = [r for r in table if not r["agree"]]
    if not has_secondary:
        summary = "No machine-readable or second-script source on this document; relying on printed text only."
    elif not disagreements:
        summary = f"All {len(table)} cross-source comparisons agree (printed vs MRZ/QR/second script)."
    else:
        summary = (f"{len(disagreements)} of {len(table)} cross-source comparisons DISAGREE: "
                   + ", ".join(sorted({r['field'] for r in disagreements})) + ".")
    return summary, {"comparisons": table, "has_secondary_source": has_secondary}, signals


# ------------------------------------------------------------------ 5. behaviour
BASELINE_MS = {"full_name": 4000, "dob": 3500, "id_number": 6000, "address": 9000}


def check_behavioral_familiarity(inv: "Investigation"):
    b = inv.app.behavior
    signals: list[Signal] = []
    notes: list[str] = []
    if not b:
        inv.behavior_available = False
        return "No typing telemetry captured; behavioural check skipped.", {}, []
    inv.behavior_available = True
    for field, label, paste_pts in (("full_name", "name", 8), ("dob", "date of birth", 8), ("id_number", "ID number", 3)):
        t = b.get(field)
        if not t:
            continue
        ratio = t.time_ms / BASELINE_MS[field] if t.time_ms else 0
        if t.pastes:
            signals.append(Signal(id=f"paste_{field}", check="check_behavioral_familiarity", field=field,
                                  points=paste_pts, strength="weak" if paste_pts < 5 else "medium",
                                  description=f"Own {label} was pasted, not typed",
                                  evidence={"pastes": t.pastes}))
        if field in ("dob", "full_name") and ratio >= 3 and t.corrections >= 2:
            signals.append(Signal(id=f"hesitation_{field}", check="check_behavioral_familiarity", field=field,
                                  points=10, strength="medium",
                                  description=f"Low familiarity with own {label}: {t.time_ms/1000:.1f}s "
                                              f"({ratio:.1f}× typical) with {t.corrections} corrections",
                                  evidence={"time_ms": t.time_ms, "baseline_ms": BASELINE_MS[field],
                                            "corrections": t.corrections}))
        notes.append(f"{label}: {t.time_ms/1000:.1f}s, {t.pastes} paste(s), {t.corrections} correction(s)")
    summary = ("Typing pattern looks familiar and natural." if not signals
               else f"{len(signals)} behavioural anomaly(ies): " + "; ".join(s.description for s in signals))
    return summary, {"fields": notes}, signals


# ------------------------------------------------------------------ 6. context triangle
def cross_check_context(inv: "Investigation"):
    c = inv.app.context
    a = inv.app.applicant
    signals: list[Signal] = []
    checks: list[str] = []
    dob = parse_date(inv.doc.get("dob", {}).get("value") or "") or parse_date(a.dob)
    if dob and c.selfie_age_estimate is not None and c.selfie_age_confidence >= 0.5:
        age = _age(dob)
        gap = abs(c.selfie_age_estimate - age)
        checks.append(f"selfie age ≈{c.selfie_age_estimate:.0f} vs DOB age {age} (gap {gap:.0f})")
        if gap > 12:
            signals.append(Signal(id="age_gap", check="cross_check_context", field="dob", points=20, strength="medium",
                                  description=f"Face looks ≈{c.selfie_age_estimate:.0f} but document DOB implies {age}",
                                  evidence={"selfie_age": c.selfie_age_estimate, "doc_age": age}))
        elif gap > 8:
            signals.append(Signal(id="age_gap", check="cross_check_context", field="dob", points=8, strength="weak",
                                  description=f"Moderate gap between apparent age ≈{c.selfie_age_estimate:.0f} and DOB age {age}"))
    doc_pin = inv.doc.get("pin_code", {}).get("value") or a.pin_code or extract_pin(a.address)
    region = pin_to_region(doc_pin)
    if region and c.ip_region:
        checks.append(f"address region {region} vs IP region {c.ip_region}")
        if c.ip_region.lower() != region.lower():
            signals.append(Signal(id="ip_region", check="cross_check_context", points=5, strength="weak",
                                  description=f"IP geolocates to {c.ip_region}, address is in {region}"))
    if region and c.phone_region:
        checks.append(f"phone circle {c.phone_region}")
        if c.phone_region.lower() != region.lower():
            signals.append(Signal(id="phone_region", check="cross_check_context", points=3, strength="weak",
                                  description=f"Phone number registered in {c.phone_region}, address in {region}"))
    if a.email and dob:
        local = a.email.split("@")[0]
        years = re.findall(r"(?<!\d)(19[4-9]\d|20[0-2]\d)(?!\d)", local)
        if years:
            checks.append(f"email handle year {years[0]}")
            if int(years[0]) != dob.year:
                signals.append(Signal(id="email_year", check="cross_check_context", points=4, strength="weak",
                                      description=f"Email handle contains {years[0]} but DOB year is {dob.year}"))
        name_toks = [t.lower() for t in normalize_name(a.full_name).split() if len(t) >= 3]
        if any(t in local.lower() for t in name_toks):
            checks.append("email handle contains applicant's name")
    summary = ("Context consistent: " if not signals else f"{len(signals)} context inconsistency(ies): ") + \
        ("; ".join(checks) if checks else "no context data")
    return summary, {"checks": checks}, signals


# ------------------------------------------------------------------ 7. history
def search_application_history(inv: "Investigation"):
    from ..history import STORE
    a = inv.app.applicant
    dob = _iso(parse_date(inv.doc.get("dob", {}).get("value") or "") or parse_date(a.dob)) or ""
    doc_id = inv.doc.get("id_number", {}).get("value") or a.id_number
    hits = STORE.find(exclude_id=inv.app.application_id, id_number=doc_id, email=a.email,
                      phone=a.phone, name=a.full_name, dob_iso=dob)
    signals: list[Signal] = []
    linked: list[dict] = []
    for r in hits["id"]:
        same_person = match_names(a.full_name, r.name).score >= 0.85 and r.dob == dob
        linked.append({"application_id": r.application_id, "via": "ID number", "name": r.name, "dob": r.dob,
                       "decision": r.decision})
        if same_person:
            signals.append(Signal(id=f"dup_{r.application_id}", check="search_application_history", points=5,
                                  strength="weak", description=f"Same person applied before ({r.application_id})"))
        else:
            signals.append(Signal(id=f"id_reuse_{r.application_id}", check="search_application_history",
                                  field="id_number", points=45, strength="strong", action_hint="review",
                                  description=f"This ID number was used in {r.application_id} by a DIFFERENT "
                                              f"identity ({r.name}, DOB {r.dob}): stolen or synthetic ID",
                                  evidence={"linked_application": r.application_id, "their_name": r.name,
                                            "their_dob": r.dob}))
    for r in hits["name_dob"]:
        if r.id_hash and r not in hits["id"]:
            linked.append({"application_id": r.application_id, "via": "name + DOB", "name": r.name,
                           "dob": r.dob, "decision": r.decision})
            signals.append(Signal(id=f"multi_id_{r.application_id}", check="search_application_history",
                                  points=20, strength="medium", action_hint="review",
                                  description=f"Same name and DOB applied in {r.application_id} with a "
                                              "DIFFERENT ID number"))
    for via in ("email", "phone"):
        for r in hits[via]:
            if match_names(a.full_name, r.name).score < 0.85:
                linked.append({"application_id": r.application_id, "via": via, "name": r.name, "dob": r.dob,
                               "decision": r.decision})
                signals.append(Signal(id=f"{via}_shared_{r.application_id}", check="search_application_history",
                                      points=15, strength="medium", action_hint="review",
                                      description=f"Same {via} used by a different identity ({r.name}) in "
                                                  f"{r.application_id}"))
    summary = (f"Searched {len(STORE.all())} past applications: "
               + ("no links found." if not linked else f"{len(linked)} linked application(s)."))
    return summary, {"linked": linked}, signals


CHECKS = {
    "extract_document": extract_document,
    "validate_id_structure": validate_id_structure,
    "compare_applicant_fields": compare_applicant_fields,
    "check_internal_document_consistency": check_internal_document_consistency,
    "check_behavioral_familiarity": check_behavioral_familiarity,
    "cross_check_context": cross_check_context,
    "search_application_history": search_application_history,
}


def _register_image_checks() -> None:
    from .forensics import analyze_document_forensics
    from .vision import review_document_image
    CHECKS["analyze_document_forensics"] = analyze_document_forensics
    CHECKS["review_document_image"] = review_document_image


_register_image_checks()
