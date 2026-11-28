"""FastAPI service: runs the investigation agent and serves the reviewer UI."""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from fastapi import Body, FastAPI, HTTPException, Header
import hmac
import os
from fastapi.responses import FileResponse
from pydantic import ValidationError

from .agent import MODEL, _has_credentials, run_investigation
from .checks.normalize import parse_date
from .history import STORE
from .models import Application
from .platform import compare_application
from .platform_forensics import PlatformForensicsInput, analyze_platform_forensics
from .samples import IMAGES_AVAILABLE, PERSONAS, seed_history

STATIC = Path(__file__).resolve().parent.parent / "static"


@asynccontextmanager
async def lifespan(_: FastAPI):
    seed_history()
    yield


app = FastAPI(title="Data-Consistency Investigation Agent", lifespan=lifespan)


@app.post("/api/platform/compare")
def platform_compare(application: Application, x_consistency_token: str | None = Header(default=None)):
    expected = os.environ.get("DATA_CONSISTENCY_SERVICE_TOKEN")
    if expected and not hmac.compare_digest(x_consistency_token or "", expected):
        raise HTTPException(status_code=401, detail="Unauthorized comparison request")
    return compare_application(application)


@app.post("/api/platform/forensics")
def platform_forensics(body: Any = Body(...),
                       x_consistency_token: str | None = Header(default=None)):
    expected = os.environ.get("DATA_CONSISTENCY_SERVICE_TOKEN")
    if expected and not hmac.compare_digest(x_consistency_token or "", expected):
        raise HTTPException(status_code=401, detail="Unauthorized forensics request")
    if not isinstance(body, dict):
        raise HTTPException(status_code=422, detail={"message": "Invalid forensics request"})
    try:
        parsed = (Application if "document" in body else PlatformForensicsInput).model_validate(body)
    except ValidationError:
        raise HTTPException(status_code=422, detail={"message": "Invalid forensics request"}) from None
    return analyze_platform_forensics(parsed)


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/status")
def status():
    return {"claude_available": _has_credentials(), "model": MODEL, "history_size": len(STORE.all()),
            "forensics_available": IMAGES_AVAILABLE}


@app.get("/api/personas")
def personas():
    return [{"key": k, "title": v["title"], "expect": v["expect"]} for k, v in PERSONAS.items()]


@app.get("/api/personas/{key}")
def persona(key: str):
    if key not in PERSONAS:
        raise HTTPException(404, "unknown persona")
    return PERSONAS[key]["app"]


@app.get("/api/history")
def history():
    return [{"application_id": r.application_id, "name": r.name, "dob": r.dob,
             "id_hash": r.id_hash, "decision": r.decision} for r in STORE.all()]


def build_report(inv) -> dict:
    out = inv.outcome
    a = out["assessment"]
    internal = inv.results.get("check_internal_document_consistency", {}).get("data", {})
    hist = inv.results.get("search_application_history", {}).get("data", {})
    foren = inv.results.get("analyze_document_forensics", {})
    vision = inv.results.get("review_document_image", {})
    return {
        "application_id": inv.app.application_id,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "orchestrator": inv.orchestrator,
        "model": MODEL if inv.orchestrator.startswith("claude") else None,
        **a,
        "briefing": out["briefing"],
        "notes": out.get("notes", []),
        "timeline": inv.timeline,
        "skipped": inv.skipped,
        "fields": inv.field_rows,
        "document_sources": internal.get("comparisons", []),
        "linked_applications": hist.get("linked", []),
        "forensics": {"summary": foren.get("summary"), **foren.get("data", {})} if foren else None,
        "vision_review": vision.get("data") or None,
        "audit": {"entries": inv.ledger.entries, "head": inv.ledger.head, "verified": inv.ledger.verify()},
    }


@app.post("/api/verify")
def verify(application: Application, mode: Literal["auto", "rules", "claude"] = "auto"):
    inv = run_investigation(application, mode=mode)
    report = build_report(inv)
    doc_dob = parse_date(inv.doc.get("dob", {}).get("value") or "") or parse_date(application.applicant.dob)
    STORE.add(application.application_id, application.applicant.full_name,
              doc_dob.isoformat() if doc_dob else "",
              inv.doc.get("id_number", {}).get("value") or application.applicant.id_number,
              application.applicant.email, application.applicant.phone, report["decision"],
              fingerprint=inv.image_fingerprint)
    return report
