"""Normalisation of names, dates, gender, addresses and ID numbers."""
from __future__ import annotations

import re
from datetime import date, datetime
from typing import Optional

HONORIFICS = {"MR", "MRS", "MS", "MISS", "DR", "SHRI", "SMT", "KUMARI", "KM", "SRI", "MASTER"}

_MONTHS = {m: i for i, m in enumerate(
    ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}

ADDRESS_ABBREV = {
    "RD": "ROAD", "ST": "STREET", "NGR": "NAGAR", "MG": "MAHATMA GANDHI", "M G": "MAHATMA GANDHI",
    "APT": "APARTMENT", "APTS": "APARTMENTS", "FLT": "FLAT", "NO": "NUMBER", "OPP": "OPPOSITE",
    "NR": "NEAR", "SEC": "SECTOR", "BLDG": "BUILDING", "SOC": "SOCIETY", "COL": "COLONY",
    "LN": "LANE", "AVE": "AVENUE", "CHS": "SOCIETY", "DIST": "DISTRICT",
}


def name_tokens(name: str) -> list[str]:
    s = re.sub(r"[^A-Za-z\s]", " ", name.upper().replace(".", ". "))
    return [t for t in s.split() if t not in HONORIFICS]


def normalize_name(name: str) -> str:
    return " ".join(name_tokens(name))


def parse_date(raw: str, *, mrz_kind: Optional[str] = None) -> Optional[date]:
    """Parse common date formats. mrz_kind='dob'|'expiry' handles YYMMDD century pivot."""
    if not raw:
        return None
    s = raw.strip().upper()
    if re.fullmatch(r"\d{6}", s) and mrz_kind:
        yy, mm, dd = int(s[:2]), int(s[2:4]), int(s[4:6])
        this_yy = date.today().year % 100
        if mrz_kind == "dob":
            century = 1900 if yy > this_yy else 2000
        else:
            century = 2000
        try:
            return date(century + yy, mm, dd)
        except ValueError:
            return None
    for fmt in ("%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y-%m-%d", "%Y/%m/%d", "%d %m %Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            pass
    m = re.fullmatch(r"(\d{1,2})[\s\-/]*([A-Z]{3})[A-Z]*[\s\-/,]*(\d{4})", s)
    if m and m.group(2) in _MONTHS:
        try:
            return date(int(m.group(3)), _MONTHS[m.group(2)], int(m.group(1)))
        except ValueError:
            return None
    if re.fullmatch(r"\d{4}", s):  # some Aadhaar cards print only the year of birth
        return date(int(s), 1, 1)
    return None


def normalize_gender(raw: str) -> Optional[str]:
    s = (raw or "").strip().upper()
    if s in {"M", "MALE", "पुरुष"}:
        return "M"
    if s in {"F", "FEMALE", "महिला"}:
        return "F"
    if s in {"T", "X", "O", "TRANSGENDER", "OTHER", "<"}:
        return "X"
    return None


def normalize_id(raw: str) -> str:
    return re.sub(r"[\s\-]", "", (raw or "").upper())


def normalize_address(raw: str) -> str:
    s = re.sub(r"[^A-Za-z0-9\s]", " ", (raw or "").upper())
    s = re.sub(r"\s+", " ", s).strip()
    out = []
    for tok in s.split():
        out.append(ADDRESS_ABBREV.get(tok, tok))
    return " ".join(out)


def extract_pin(text: str) -> Optional[str]:
    m = re.search(r"\b(\d{6})\b", text or "")
    return m.group(1) if m else None


# First two digits of an Indian PIN code -> state / region (simplified postal circles).
_PIN_PREFIX = [
    (11, 11, "Delhi"), (12, 13, "Haryana"), (14, 16, "Punjab"), (17, 17, "Himachal Pradesh"),
    (18, 19, "Jammu & Kashmir"), (20, 28, "Uttar Pradesh"), (30, 34, "Rajasthan"),
    (36, 39, "Gujarat"), (40, 44, "Maharashtra"), (45, 48, "Madhya Pradesh"),
    (49, 49, "Chhattisgarh"), (50, 50, "Telangana"), (51, 53, "Andhra Pradesh"),
    (56, 59, "Karnataka"), (60, 64, "Tamil Nadu"), (67, 69, "Kerala"),
    (70, 74, "West Bengal"), (75, 77, "Odisha"), (78, 78, "Assam"), (79, 79, "North East"),
    (80, 85, "Bihar/Jharkhand"),
]


def pin_to_region(pin: Optional[str]) -> Optional[str]:
    if not pin or not pin.isdigit() or len(pin) != 6:
        return None
    p = int(pin[:2])
    for lo, hi, region in _PIN_PREFIX:
        if lo <= p <= hi:
            return region
    return None
