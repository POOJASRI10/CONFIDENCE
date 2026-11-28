"""Culture-aware name matching: initials, token order, phonetics, missing middle names,
and cross-script comparison (Devanagari -> Latin)."""
from __future__ import annotations

from dataclasses import dataclass, field

import jellyfish
from rapidfuzz import fuzz

from .normalize import name_tokens


@dataclass
class NameMatch:
    score: float  # 0..1
    method: str
    notes: list[str] = field(default_factory=list)


def _token_eq(a: str, b: str) -> tuple[float, str]:
    """Compare two full tokens. Returns (score, how)."""
    if a == b:
        return 1.0, "exact"
    if jellyfish.metaphone(a) == jellyfish.metaphone(b) and a[0] == b[0]:
        return 0.95, "phonetic"
    jw = jellyfish.jaro_winkler_similarity(a, b)
    if jw >= 0.92:
        return jw, "spelling variant"
    if jw >= 0.85:
        return jw, "similar"
    return jw, "different"


def _initials_aware(short: list[str], long: list[str]) -> tuple[float, list[str]]:
    """Align tokens of the shorter name onto the longer one, allowing initials
    (R. K. Sharma ~ Rahul Kumar Sharma) and order changes. Surname must be a full match."""
    notes: list[str] = []
    remaining = list(long)
    scores: list[float] = []
    for tok in short:
        best, best_i, best_how = 0.0, -1, "different"
        for i, cand in enumerate(remaining):
            if len(tok) == 1:
                s, how = (0.9, "initial") if cand[0] == tok else (0.0, "different")
            elif len(cand) == 1:
                s, how = (0.9, "initial") if tok[0] == cand else (0.0, "different")
            else:
                s, how = _token_eq(tok, cand)
            if s > best:
                best, best_i, best_how = s, i, how
        if best_i >= 0 and best >= 0.85:
            if best_how != "exact":
                notes.append(f"'{tok}' ~ '{remaining[best_i]}' ({best_how})")
            remaining.pop(best_i)
            scores.append(best)
        else:
            notes.append(f"'{tok}' has no counterpart in the other name")
            scores.append(0.0)
    if not scores:
        return 0.0, notes
    score = sum(scores) / len(scores)
    # Surname (last token of the longer name) must be accounted for with a full token.
    surname = long[-1]
    if surname in remaining:
        score *= 0.6
        notes.append(f"surname '{surname}' not matched")
    # Tolerate a missing middle name, with a small penalty.
    missing = [t for t in remaining if t != surname]
    if missing:
        score -= 0.04 * len(missing)
        notes.append(f"missing name part(s): {', '.join(missing)}")
    return max(score, 0.0), notes


def match_names(entered: str, document: str) -> NameMatch:
    a, b = name_tokens(entered), name_tokens(document)
    if not a or not b:
        return NameMatch(0.0, "empty")
    if a == b:
        return NameMatch(1.0, "exact")
    if sorted(a) == sorted(b):
        return NameMatch(0.98, "token order", ["same tokens in a different order"])
    short, long = (a, b) if len(a) <= len(b) else (b, a)
    init_score, notes = _initials_aware(short, long)
    sort_score = fuzz.token_sort_ratio(" ".join(a), " ".join(b)) / 100
    unmatched = any("no counterpart" in n for n in notes)
    # Fuzzy token-sort is only a fallback for tokenisation quirks (e.g. "RAHULKUMAR");
    # it must not paper over a whole name part being replaced.
    if unmatched or init_score >= sort_score:
        return NameMatch(round(init_score, 3), "culture-aware alignment", notes)
    return NameMatch(round(sort_score, 3), "fuzzy token sort", notes)


# ---------------------------------------------------------------- Devanagari transliteration
_CONS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j",
    "झ": "jh", "ञ": "n", "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t",
    "थ": "th", "द": "d", "ध": "dh", "न": "n", "प": "p", "फ": "ph", "ब": "b", "भ": "bh",
    "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh", "ष": "sh", "स": "s",
    "ह": "h", "ळ": "l",
}
_VOWELS = {"अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ए": "e", "ऐ": "ai",
           "ओ": "o", "औ": "au", "ऋ": "ri"}
_MATRAS = {"ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "े": "e", "ै": "ai", "ो": "o",
           "ौ": "au", "ृ": "ri"}
_VIRAMA, _ANUSVARA, _NUKTA = "्", "ं", "़"


def transliterate_devanagari(text: str) -> str:
    """Simplified Devanagari -> Latin with schwa deletion at word end. Good enough for
    phonetic comparison of names (not a general-purpose transliterator)."""
    words = []
    for word in text.split():
        out = []
        chars = [c for c in word if c != _NUKTA]
        for i, ch in enumerate(chars):
            nxt = chars[i + 1] if i + 1 < len(chars) else ""
            if ch in _CONS:
                out.append(_CONS[ch])
                if nxt not in _MATRAS and nxt != _VIRAMA:
                    out.append("a")  # inherent vowel
            elif ch in _VOWELS:
                out.append(_VOWELS[ch])
            elif ch in _MATRAS:
                out.append(_MATRAS[ch])
            elif ch == _ANUSVARA:
                out.append("n")
            elif ch == _VIRAMA:
                continue
            elif ch.isascii():
                out.append(ch)
        w = "".join(out)
        if w.endswith("a") and len(w) > 2 and not w.endswith("aa"):
            # schwa deletion: राहुल -> rahula -> rahul (keep long final vowels like शर्मा)
            last = chars[-1] if chars else ""
            if last in _CONS:
                w = w[:-1]
        words.append(w.upper())
    return " ".join(words)


def is_devanagari(text: str) -> bool:
    return any("ऀ" <= c <= "ॿ" for c in text or "")


def match_cross_script(latin_name: str, native_name: str) -> NameMatch:
    translit = transliterate_devanagari(native_name) if is_devanagari(native_name) else native_name
    m = match_names(latin_name, translit)
    m.notes.insert(0, f"native script '{native_name}' -> '{translit}'")
    return m
