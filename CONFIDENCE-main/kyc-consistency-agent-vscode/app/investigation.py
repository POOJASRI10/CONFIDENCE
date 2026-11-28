"""Investigation state: evidence collected so far, the timeline the UI shows, and a
hash-chained audit ledger (each entry commits to the previous one, so any later edit
to the record is detectable)."""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from typing import Any, Optional

from .checks.consistency import CHECKS
from .models import Application, Signal

# Checks the policy requires on every application; the orchestrator cannot skip them.
MANDATORY = ["extract_document", "validate_id_structure", "compare_applicant_fields",
             "check_internal_document_consistency", "analyze_document_forensics",
             "search_application_history"]
# Checks the orchestrator adds only when uncertainty justifies the extra friction/cost.
ADAPTIVE = ["check_behavioral_familiarity", "cross_check_context", "review_document_image"]
# Vision review needs Claude; skipping it in rules mode is not a confidence penalty.
LLM_ONLY = ["review_document_image"]
PREREQS = {k: ["extract_document"] for k in CHECKS if k != "extract_document"}
# Forensics fuses pixel evidence with data evidence, so the data checks must run first.
PREREQS["analyze_document_forensics"] = ["extract_document", "compare_applicant_fields",
                                         "check_internal_document_consistency"]
PREREQS["review_document_image"] = ["extract_document", "analyze_document_forensics"]


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()


class AuditLedger:
    def __init__(self) -> None:
        self.entries: list[dict] = []

    def append(self, actor: str, action: str, payload: dict) -> dict:
        prev = self.entries[-1]["hash"] if self.entries else "0" * 64
        entry = {
            "seq": len(self.entries),
            "ts": datetime.now(timezone.utc).isoformat(),
            "actor": actor,
            "action": action,
            "payload_hash": _sha(payload),
            "prev_hash": prev,
        }
        entry["hash"] = _sha(entry)
        self.entries.append(entry)
        return entry

    def verify(self) -> bool:
        prev = "0" * 64
        for e in self.entries:
            body = {k: v for k, v in e.items() if k != "hash"}
            if e["prev_hash"] != prev or _sha(body) != e["hash"]:
                return False
            prev = e["hash"]
        return True

    @property
    def head(self) -> str:
        return self.entries[-1]["hash"] if self.entries else ""


class Investigation:
    def __init__(self, app: Application, orchestrator: str) -> None:
        self.app = app
        self.orchestrator = orchestrator
        self.doc: dict[str, dict] = {}
        self.ocr_confidence: float = 0.0
        self.has_secondary_source: Optional[bool] = None
        self.behavior_available: Optional[bool] = None
        self.forensics_available: Optional[bool] = None
        self.image_fingerprint = None
        self.llm_client = None  # set by the Claude orchestrator (used by vision review)
        self.field_rows: list[dict] = []
        self.results: dict[str, dict] = {}
        self.signals: list[Signal] = []
        self.timeline: list[dict] = []
        self.skipped: list[dict] = []
        self.ledger = AuditLedger()
        self.ledger.append("system", "application_received", app.model_dump())

    def ran(self, name: str) -> bool:
        return name in self.results

    def run_check(self, name: str, reason: str, actor: str) -> dict:
        if name not in CHECKS:
            raise KeyError(name)
        for pre in PREREQS.get(name, []):
            if not self.ran(pre):
                self.run_check(pre, f"prerequisite for {name}", "policy")
        if self.ran(name):
            return self.results[name]
        t0 = time.perf_counter()
        summary, data, signals = CHECKS[name](self)
        ms = round((time.perf_counter() - t0) * 1000, 1)
        self.signals.extend(signals)
        result = {"check": name, "summary": summary, "data": data,
                  "signals": [s.model_dump() for s in signals]}
        self.results[name] = result
        self.timeline.append({
            "step": len(self.timeline) + 1, "check": name, "actor": actor, "reason": reason,
            "summary": summary, "risk_points": round(sum(s.points for s in signals), 1),
            "signals": [s.description for s in signals if s.points > 0], "duration_ms": ms,
            "mandatory": name in MANDATORY,
        })
        self.ledger.append(actor, f"check:{name}", result)
        return result

    def skip(self, name: str, reason: str, actor: str) -> None:
        if not self.ran(name) and not any(s["check"] == name for s in self.skipped):
            self.skipped.append({"check": name, "reason": reason, "actor": actor})
            self.ledger.append(actor, f"skip:{name}", {"reason": reason})
