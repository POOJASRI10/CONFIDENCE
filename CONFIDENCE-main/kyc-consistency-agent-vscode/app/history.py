"""In-memory store of past applications for cross-application consistency checks.

Identifiers are stored as salted SHA-256 hashes, so the history index can be searched
without keeping raw ID numbers around (a privacy-by-design point for the pitch).
"""
from __future__ import annotations

import hashlib
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .checks.normalize import normalize_id, normalize_name

_SALT = b"demo-salt-rotate-in-production"


def h(value: str) -> str:
    return hashlib.sha256(_SALT + value.encode()).hexdigest()[:16]


@dataclass
class HistoryRecord:
    application_id: str
    name: str  # normalised name (kept for reviewer display in the demo)
    dob: str  # ISO date
    id_hash: str
    email_hash: str
    phone_hash: str
    decision: str
    fingerprint: object = None  # background-noise DNA of the card image (numpy vector)
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class HistoryStore:
    def __init__(self) -> None:
        self._records: dict[str, HistoryRecord] = {}
        self._lock = threading.Lock()

    def add(self, application_id: str, name: str, dob_iso: str, id_number: str,
            email: str, phone: str, decision: str, fingerprint=None) -> None:
        rec = HistoryRecord(
            application_id=application_id,
            name=normalize_name(name),
            dob=dob_iso,
            id_hash=h(normalize_id(id_number)),
            email_hash=h(email.strip().lower()) if email else "",
            phone_hash=h(phone.strip()[-10:]) if phone else "",
            decision=decision,
            fingerprint=fingerprint,
        )
        with self._lock:
            self._records[application_id] = rec

    def all(self) -> list[HistoryRecord]:
        with self._lock:
            return list(self._records.values())

    def find(self, *, exclude_id: str, id_number: str = "", email: str = "",
             phone: str = "", name: str = "", dob_iso: str = "") -> dict[str, list[HistoryRecord]]:
        idh = h(normalize_id(id_number)) if id_number else None
        eh = h(email.strip().lower()) if email else None
        ph = h(phone.strip()[-10:]) if phone else None
        nn = normalize_name(name) if name else None
        out: dict[str, list[HistoryRecord]] = {"id": [], "email": [], "phone": [], "name_dob": []}
        for r in self.all():
            if r.application_id == exclude_id:
                continue
            if idh and r.id_hash == idh:
                out["id"].append(r)
            if eh and r.email_hash == eh:
                out["email"].append(r)
            if ph and r.phone_hash == ph:
                out["phone"].append(r)
            if nn and dob_iso and r.name == nn and r.dob == dob_iso:
                out["name_dob"].append(r)
        return out


    def find_fingerprint(self, fp, exclude_id: str, threshold: float = 0.6):
        """Best background-DNA match above threshold: (record, correlation) or None."""
        best = None
        for r in self.all():
            if r.application_id == exclude_id or r.fingerprint is None or len(r.fingerprint) != len(fp):
                continue
            corr = float((r.fingerprint * fp).sum())
            if corr >= threshold and (best is None or corr > best[1]):
                best = (r, corr)
        return best


STORE = HistoryStore()
