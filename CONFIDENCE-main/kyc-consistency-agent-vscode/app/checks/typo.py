"""Typo-vs-fraud classifier for mismatched values.

A genuine applicant's mistakes have recognisable shapes (adjacent key, swapped digits,
day/month confusion). Deliberate changes look different (whole value different, year
shifted to change age). Typo-like mismatches lead to "please confirm" instead of rejection.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Literal, Optional

import jellyfish

_ROWS = ["1234567890", "QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"]
_POS = {ch: (r, c) for r, row in enumerate(_ROWS) for c, ch in enumerate(row)}
# numeric keypad layout for digit entry on phones
_PAD = {"1": (0, 0), "2": (0, 1), "3": (0, 2), "4": (1, 0), "5": (1, 1), "6": (1, 2),
        "7": (2, 0), "8": (2, 1), "9": (2, 2), "0": (3, 1)}


def _adjacent(a: str, b: str) -> bool:
    for layout in (_POS, _PAD):
        if a in layout and b in layout:
            (r1, c1), (r2, c2) = layout[a], layout[b]
            if abs(r1 - r2) <= 1 and abs(c1 - c2) <= 1:
                return True
    return False


Kind = Literal["match", "typo", "format", "substantive"]


@dataclass
class MismatchClass:
    kind: Kind
    pattern: str
    explanation: str


def classify_string(entered: str, doc: str) -> MismatchClass:
    a, b = entered.upper(), doc.upper()
    if a == b:
        return MismatchClass("match", "identical", "Values are identical")
    if len(a) == len(b):
        diffs = [i for i in range(len(a)) if a[i] != b[i]]
        if len(diffs) == 2 and diffs[1] == diffs[0] + 1 and a[diffs[0]] == b[diffs[1]] and a[diffs[1]] == b[diffs[0]]:
            return MismatchClass("typo", "adjacent transposition",
                                 f"Characters at positions {diffs[0]+1}-{diffs[1]+1} are swapped")
        if len(diffs) == 1:
            i = diffs[0]
            if _adjacent(a[i], b[i]):
                return MismatchClass("typo", "adjacent key",
                                     f"'{a[i]}' typed instead of neighbouring key '{b[i]}'")
            return MismatchClass("typo", "single substitution",
                                 f"One character differs ('{a[i]}' vs '{b[i]}')")
    dist = jellyfish.damerau_levenshtein_distance(a, b)
    if dist == 1:
        return MismatchClass("typo", "single insert/delete", "One character added or missing")
    return MismatchClass("substantive", "different value",
                         f"{dist} edits apart: not explained by a typing slip")


def classify_date(entered: Optional[date], doc: Optional[date]) -> MismatchClass:
    if entered is None or doc is None:
        return MismatchClass("format", "unparseable", "One of the dates could not be read")
    if entered == doc:
        return MismatchClass("match", "identical", "Dates are identical")
    if entered.year == doc.year and entered.day == doc.month and entered.month == doc.day:
        return MismatchClass("format", "day/month swap",
                             "Day and month swapped (DD/MM vs MM/DD confusion)")
    if entered.month == doc.month and entered.day == doc.day:
        gap = entered.year - doc.year
        s_e, s_d = str(entered.year), str(doc.year)
        c = classify_string(s_e, s_d)
        if c.kind == "typo" and c.pattern == "adjacent transposition":
            return MismatchClass("typo", "year digits transposed", c.explanation)
        older = "older" if gap < 0 else "younger"
        return MismatchClass("substantive", "year shifted",
                             f"Only the year differs ({abs(gap)} yr): applicant appears {older} "
                             "on the form; a classic age-manipulation pattern")
    c = classify_string(entered.strftime("%d%m%Y"), doc.strftime("%d%m%Y"))
    return MismatchClass(c.kind, c.pattern, c.explanation)
