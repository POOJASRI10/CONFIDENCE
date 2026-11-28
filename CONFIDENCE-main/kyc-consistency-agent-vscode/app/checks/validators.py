"""ID-number structure validators: Verhoeff (Aadhaar), PAN rules, ICAO MRZ, Luhn (mock ID)."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

# ---------------------------------------------------------------- Verhoeff (Aadhaar)
_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]
_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]
_INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9]


def verhoeff_valid(num: str) -> bool:
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = _D[c][_P[i % 8][int(ch)]]
    return c == 0


def verhoeff_check_digit(num: str) -> str:
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = _D[c][_P[(i + 1) % 8][int(ch)]]
    return str(_INV[c])


@dataclass
class IdCheck:
    valid: bool
    reason: str
    details: Optional[dict] = None


def validate_aadhaar(num: str) -> IdCheck:
    n = re.sub(r"\s", "", num)
    if not re.fullmatch(r"\d{12}", n):
        return IdCheck(False, "Aadhaar must be 12 digits")
    if n[0] in "01":
        return IdCheck(False, "Aadhaar cannot start with 0 or 1")
    if not verhoeff_valid(n):
        return IdCheck(False, "Verhoeff checksum failed")
    return IdCheck(True, "12 digits, Verhoeff checksum valid")


# ---------------------------------------------------------------- PAN
PAN_HOLDER_TYPES = {
    "P": "Individual", "C": "Company", "H": "HUF", "F": "Firm", "A": "AOP",
    "T": "Trust", "B": "BOI", "L": "Local authority", "J": "Artificial juridical person",
    "G": "Government",
}


def validate_pan(pan: str, surname: Optional[str] = None) -> IdCheck:
    p = pan.strip().upper()
    if not re.fullmatch(r"[A-Z]{5}\d{4}[A-Z]", p):
        return IdCheck(False, "PAN must match AAAAA9999A")
    holder = p[3]
    if holder not in PAN_HOLDER_TYPES:
        return IdCheck(False, f"4th character '{holder}' is not a valid holder type")
    details = {"holder_type": PAN_HOLDER_TYPES[holder]}
    if holder != "P":
        return IdCheck(False, f"PAN holder type is {PAN_HOLDER_TYPES[holder]}, not Individual", details)
    if surname and p[4] != surname[0].upper():
        return IdCheck(
            False,
            f"5th character '{p[4]}' should be the surname initial '{surname[0].upper()}'",
            details,
        )
    return IdCheck(True, "Format valid, individual holder, surname initial matches", details)


# ---------------------------------------------------------------- Luhn (mock national ID)
def luhn_valid(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def luhn_check_digit(digits: str) -> str:
    for d in "0123456789":
        if luhn_valid(digits + d):
            return d
    raise ValueError


def validate_mock_id(num: str) -> IdCheck:
    m = re.fullmatch(r"DNI-?(\d{9})", num.strip().upper())
    if not m:
        return IdCheck(False, "Mock ID must look like DNI-#########")
    if not luhn_valid(m.group(1)):
        return IdCheck(False, "Luhn checksum failed")
    return IdCheck(True, "Format valid, Luhn checksum valid")


# ---------------------------------------------------------------- ICAO 9303 MRZ (TD3 passport)
def _mrz_val(ch: str) -> int:
    if ch.isdigit():
        return int(ch)
    if ch == "<":
        return 0
    return ord(ch) - 55  # A=10


def mrz_check_digit(s: str) -> str:
    weights = (7, 3, 1)
    return str(sum(_mrz_val(c) * weights[i % 3] for i, c in enumerate(s)) % 10)


@dataclass
class MrzResult:
    surname: str
    given_names: str
    passport_number: str
    nationality: str
    dob_yymmdd: str
    sex: str
    expiry_yymmdd: str
    checks: dict[str, bool]

    @property
    def all_valid(self) -> bool:
        return all(self.checks.values())


def parse_td3(lines: list[str]) -> MrzResult:
    if len(lines) != 2 or any(len(l) != 44 for l in lines):
        raise ValueError("TD3 MRZ must be two lines of 44 characters")
    l1, l2 = (l.upper() for l in lines)
    names = l1[5:].split("<<", 1)
    surname = names[0].replace("<", " ").strip()
    given = names[1].replace("<", " ").strip() if len(names) > 1 else ""
    pno, pno_cd = l2[0:9], l2[9]
    dob, dob_cd = l2[13:19], l2[19]
    exp, exp_cd = l2[21:27], l2[27]
    pers, pers_cd = l2[28:42], l2[42]
    composite = l2[0:10] + l2[13:20] + l2[21:43]
    checks = {
        "passport_number": mrz_check_digit(pno) == pno_cd,
        "dob": mrz_check_digit(dob) == dob_cd,
        "expiry": mrz_check_digit(exp) == exp_cd,
        "personal_number": (pers_cd == "<" and set(pers) <= {"<"}) or mrz_check_digit(pers) == pers_cd,
        "composite": mrz_check_digit(composite) == l2[43],
    }
    return MrzResult(surname, given, pno.replace("<", ""), l2[10:13], dob, l2[20], exp, checks)


def build_td3(surname: str, given: str, pno: str, nat: str, dob: str, sex: str, exp: str) -> list[str]:
    """Build a valid TD3 MRZ (used to create demo data). dob/exp are YYMMDD."""
    name = (surname.upper().replace(" ", "<") + "<<" + given.upper().replace(" ", "<"))
    l1 = ("P<" + nat + name).ljust(44, "<")[:44]
    pno9 = pno.upper().ljust(9, "<")[:9]
    pers = "<" * 14
    body = (pno9 + mrz_check_digit(pno9) + nat + dob + mrz_check_digit(dob) + sex
            + exp + mrz_check_digit(exp) + pers + "<")
    composite = body[0:10] + body[13:20] + body[21:43]
    return [l1, body + mrz_check_digit(composite)]
