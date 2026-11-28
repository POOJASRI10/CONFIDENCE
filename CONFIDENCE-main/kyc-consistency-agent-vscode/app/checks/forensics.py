"""Document image forensics: has the card been altered or fabricated?

Pixel-level checks (numpy + Pillow only, no GPU models):
  * per-field sensor-noise residual  - painted-over areas lose camera noise and background print
  * sliding-window noise map        - localises the edit to the exact characters
  * per-glyph metrics                - baseline shift, ink darkness, glyph height vs the rest of the card
  * per-field ELA                    - JPEG re-compression error level vs other fields
  * metadata / capture pipeline      - editing software in EXIF, gallery upload without camera data
  * generation fingerprint           - no sensor noise anywhere + resampling (upscaling) trace
  * template DNA                     - background noise fingerprint matched against past applications

Fused with the data checks: a field that is BOTH visually edited AND inconsistent in the data
(form, MRZ, QR) is corroborated tampering, and turns a "typo" into "tampered".
"""
from __future__ import annotations

import base64
import io
from typing import TYPE_CHECKING, Optional

from ..models import Signal

try:
    import numpy as np
    from PIL import Image, ImageDraw
    AVAILABLE = True
except ImportError:  # pragma: no cover - forensics degrades gracefully
    AVAILABLE = False

if TYPE_CHECKING:
    from ..investigation import Investigation

EDITING_SOFTWARE = ("photoshop", "gimp", "canva", "pixlr", "paint.net", "affinity", "snapseed",
                    "picsart", "fotor", "lightroom", "illustrator", "inkscape", "faceapp", "mspaint")
REF_SPACE = (1000, 630)
DNA_PATCHES = [(340, 530, 64, 64), (600, 530, 64, 64), (860, 530, 64, 64), (900, 140, 64, 64)]

# Thresholds (calibrated on the synthetic cards; see tests/test_forensics.py)
WIN = 24                # sliding-window width (px) along a field
FLAT_FRAC = 0.36        # share of near-zero residual pixels that means "painted fill" (genuine max 0.33)
GENUINE_FLAT = 0.33     # highest share seen on genuine camera captures during calibration
BASELINE_PX = 2         # glyph bottom deviating from its field's baseline by >= this
INK_DELTA = 14          # glyph core noticeably lighter/darker than the card's ink
ELA_RATIO = 1.8         # field error level vs median of other fields
SATURATED = 0.12        # fraction of blown-out pixels -> no forensic verdict (glare)
_DEFAULT_HISTORY_STORE = object()


# ------------------------------------------------------------------ image helpers
def _load(b64: str):
    raw = base64.b64decode(b64)
    im = Image.open(io.BytesIO(raw))
    exif = {}
    try:
        ex = im.getexif()
        exif = {"make": ex.get(271), "model": ex.get(272), "software": ex.get(305)}
    except Exception:
        pass
    return im.convert("RGB"), exif, (im.format or "").upper(), len(raw)


def _gray(im) -> "np.ndarray":
    return np.asarray(im.convert("L"), np.float32)


def _residual(g: "np.ndarray") -> "np.ndarray":
    """High-pass residual: pixel minus its 3x3 neighbourhood mean."""
    p = np.pad(g, 1, mode="edge")
    s = sum(p[dy:dy + g.shape[0], dx:dx + g.shape[1]] for dy in range(3) for dx in range(3))
    return g - s / 9.0


def _ela(im) -> "np.ndarray":
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    re = Image.open(io.BytesIO(buf.getvalue())).convert("RGB")
    return np.abs(np.asarray(im, np.float32) - np.asarray(re, np.float32)).mean(axis=2)


def _scale_boxes(boxes: dict, size: tuple[int, int], space: tuple[int, int]) -> dict:
    sx, sy = size[0] / space[0], size[1] / space[1]
    out = {}
    for k, (x, y, w, h) in boxes.items():
        x0, y0 = max(0, int(x * sx)), max(0, int(y * sy))
        x1, y1 = min(size[0], int((x + w) * sx)), min(size[1], int((y + h) * sy))
        if x1 - x0 > 8 and y1 - y0 > 8:
            out[k] = (x0, y0, x1, y1)
    return out


def _dilate(mask: "np.ndarray", r: int) -> "np.ndarray":
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            out |= np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
    return out


# Glyphs whose baseline and ink density are comparable: digits and capitals without descenders
# or hair-thin strokes. Punctuation, lowercase, '1', 'I', 'J', 'Q' are excluded.
ELIGIBLE = set("0234567890ABCDEFGHKLMNOPRSTUVWXYZ")


def _glyphs(ink: "np.ndarray") -> list[tuple[int, int]]:
    """Split a field's ink mask into glyph column ranges using gaps in the column projection."""
    cols = ink.any(axis=0)
    out, start = [], None
    for i, c in enumerate(cols):
        if c and start is None:
            start = i
        elif not c and start is not None:
            if i - start >= 2:
                out.append((start, i))
            start = None
    if start is not None and len(cols) - start >= 2:
        out.append((start, len(cols)))
    return out


def fingerprint(im) -> Optional["np.ndarray"]:
    """Background-noise 'DNA': residual of fixed text-free patches, normalised."""
    if not AVAILABLE:
        return None
    g = _gray(im)
    r = _residual(g)
    sx, sy = g.shape[1] / REF_SPACE[0], g.shape[0] / REF_SPACE[1]
    parts = []
    for x, y, w, h in DNA_PATCHES:
        x0, y0 = int(x * sx), int(y * sy)
        patch = r[y0:y0 + h, x0:x0 + w]
        if patch.shape != (h, w):
            return None
        parts.append(patch.ravel())
    v = np.concatenate(parts)
    v = v - v.mean()
    n = np.linalg.norm(v)
    return v / n if n else None


def fingerprint_from_b64(b64: str):
    if not AVAILABLE:
        return None
    return fingerprint(_load(b64)[0])


# ------------------------------------------------------------------ main check
def analyze_document_forensics(inv: "Investigation", *, history_store=_DEFAULT_HISTORY_STORE,
                               include_heatmap: bool = True):
    doc = inv.app.document
    if not AVAILABLE:
        inv.forensics_available = False
        return ("Image forensics unavailable on this server (numpy/Pillow not installed); "
                "decision relies on data checks only."), {}, []
    if not doc.image_b64:
        inv.forensics_available = False
        return "No document image supplied; image forensics skipped.", {}, []
    inv.forensics_available = True
    im, exif, fmt, nbytes = _load(doc.image_b64)
    g = _gray(im)
    res = _residual(g)
    ela = _ela(im)
    signals: list[Signal] = []
    findings: list[str] = []

    # ---------- card-level reference values
    sx, sy = g.shape[1] / REF_SPACE[0], g.shape[0] / REF_SPACE[1]
    bg_noise = []
    for x, y, w, h in DNA_PATCHES:
        p = res[int(y * sy):int(y * sy) + h, int(x * sx):int(x * sx) + w]
        if p.size:
            bg_noise.append(p.std())
    card_noise = float(np.median(bg_noise)) if bg_noise else float(res.std())

    # ---------- metadata & capture pipeline
    sw = (exif.get("software") or "").lower()
    meta = {"format": fmt, "bytes": nbytes, **{k: v for k, v in exif.items() if v},
            "capture_source": doc.capture_source or "unknown"}
    if any(s in sw for s in EDITING_SOFTWARE):
        signals.append(Signal(id="exif_editor", check="analyze_document_forensics", points=30, strength="strong",
                              action_hint="review",
                              description=f"Image metadata shows it was saved by editing software ('{exif['software']}')"))
    if doc.capture_source == "upload" and not (exif.get("make") or exif.get("model")):
        signals.append(Signal(id="upload_no_camera", check="analyze_document_forensics", points=5, strength="weak",
                              description="Uploaded from gallery with no camera metadata (not captured live)"))

    # ---------- generation / resampling fingerprint
    dx = np.abs(np.diff(g, axis=1))
    dy = np.abs(np.diff(g, axis=0))
    rx = min(dx[:, 0::2].mean(), dx[:, 1::2].mean()) / max(dx[:, 0::2].mean(), dx[:, 1::2].mean(), 1e-6)
    ry = min(dy[0::2].mean(), dy[1::2].mean()) / max(dy[0::2].mean(), dy[1::2].mean(), 1e-6)
    resample = float(min(rx, ry))
    gen = {"card_noise": round(card_noise, 2), "resampling_symmetry": round(resample, 3)}
    if resample < 0.7:
        signals.append(Signal(id="resampled", check="analyze_document_forensics", points=30, strength="strong",
                              action_hint="review",
                              description=f"Periodic resampling trace (pixel-pair symmetry {resample:.2f}, genuine ≈1.0): "
                                          "image was upscaled/generated, not photographed"))
    if card_noise < 1.0:
        signals.append(Signal(id="no_sensor_noise", check="analyze_document_forensics", points=12, strength="medium",
                              description=f"Almost no camera sensor noise (σ={card_noise:.2f}): typical of rendered "
                                          "or AI-generated images"))

    # ---------- per-field analysis
    space = tuple(doc.box_space or REF_SPACE)
    boxes = _scale_boxes(doc.field_boxes or {}, im.size, space)
    raw_text = {k: (doc.ocr[k].value if k in doc.ocr else "") for k in boxes}
    fields: dict[str, dict] = {}
    all_glyph_ink = []
    for k, (x0, y0, x1, y1) in boxes.items():
        crop = g[y0:y1, x0:x1]
        bg_level = np.percentile(crop, 80)
        ink = crop < bg_level - 70
        sat = float((crop >= 250).mean())
        f = {"box": [x0, y0, x1 - x0, y1 - y0], "saturated": round(sat, 3), "ela": float(ela[y0:y1, x0:x1].mean())}
        if sat > SATURATED:
            f["verdict"] = "no verdict (glare)"
            fields[k] = f
            continue
        # Sliding windows over background pixels away from ink. Statistic: share of pixels whose
        # high-pass residual is ~0. Real camera noise almost never yields flat runs; a painted fill does.
        bgmask = ~_dilate(crop < bg_level - 20, 2)
        r = res[y0:y1, x0:x1]
        wins = []
        for wx in range(0, max(1, crop.shape[1] - WIN + 1), 4):
            m = bgmask[:, wx:wx + WIN]
            if m.sum() >= 30:
                wins.append((wx, float((np.abs(r[:, wx:wx + WIN][m]) < 0.2).mean())))
        f["windows"] = wins
        gl = []
        for gx0, gx1 in _glyphs(ink):
            rows = np.where(ink[:, gx0:gx1].any(axis=1))[0]
            if rows.size == 0:
                continue
            core = crop[:, gx0:gx1][ink[:, gx0:gx1]]
            gl.append({"x": (gx0, gx1), "bottom": int(rows.max()), "ink": float(np.percentile(core, 20))})
        chars = [c for c in raw_text.get(k, "") if not c.isspace()]
        mapped = len(chars) == len(gl)
        for i, gg in enumerate(gl):
            c = chars[i] if mapped else ""
            gg["char"] = c or None
            gg["eligible"] = bool(c and c in ELIGIBLE and gg["x"][1] - gg["x"][0] >= 6)
        elig = [gg for gg in gl if gg["eligible"]]
        if elig:
            med_bottom = float(np.median([gg["bottom"] for gg in elig]))
            for gg in elig:
                gg["bottom_dev"] = gg["bottom"] - med_bottom
        f["glyphs"] = gl
        f["max_flat"] = max((v for _, v in wins), default=None)
        f["painted"] = f["max_flat"] is not None and f["max_flat"] >= FLAT_FRAC
        fields[k] = f

    synthetic = any(s.id == "resampled" for s in signals)
    # Reference ink: glyphs from fields whose background is intact (a forger may retype most fields)
    def _inks(only_intact: bool):
        return [gg["ink"] for kk, f in fields.items() if kk != "address" and "glyphs" in f
                and not (only_intact and f["painted"]) for gg in f["glyphs"] if gg["eligible"]]
    ref_pool = _inks(True) or _inks(False)
    card_ink = float(np.median(ref_pool)) if ref_pool else 0.0
    ela_vals = {k: f["ela"] for k, f in fields.items() if "glyphs" in f}
    heat_ranges: dict[str, list[tuple[int, int]]] = {}
    field_rows = []
    for k, f in fields.items():
        if synthetic and "glyphs" in f:
            field_rows.append({"field": k, "verdict": "n/a (whole image synthetic)", "indicators": []})
            continue
        if f.get("verdict"):
            field_rows.append({"field": k, "verdict": f["verdict"], "indicators": []})
            signals.append(Signal(id=f"forensic_glare_{k}", check="analyze_document_forensics", field=k, points=0,
                                  strength="info", description=f"{k}: glare prevents a forensic verdict on this field"))
            continue
        indicators, flagged = [], np.zeros(len(f["glyphs"]), bool)
        if f["painted"]:
            flat_cols = np.zeros(f["box"][2], bool)
            for wx, v in f["windows"]:
                if v >= FLAT_FRAC:
                    flat_cols[wx:wx + WIN] = True
            indicators.append(f"painted-over background ({f['max_flat']:.0%} of pixels perfectly flat; "
                              f"camera images ≤ {GENUINE_FLAT:.0%})")
            for i, gg in enumerate(f["glyphs"]):
                if flat_cols[gg["x"][0]:gg["x"][1]].mean() > 0.5:
                    flagged[i] = True
        base_dev = [i for i, gg in enumerate(f["glyphs"]) if gg["eligible"] and abs(gg["bottom_dev"]) >= BASELINE_PX]
        if base_dev:
            indicators.append(f"{len(base_dev)} glyph(s) off the field's baseline")
            flagged[base_dev] = True
        if k == "address":  # different font size: compare with its own glyphs
            own = [gg["ink"] for gg in f["glyphs"] if gg["eligible"]]
            ref_ink = float(np.median(own)) if own else card_ink
        else:
            ref_ink = card_ink
        ink_dev = [i for i, gg in enumerate(f["glyphs"]) if gg["eligible"] and abs(gg["ink"] - ref_ink) >= INK_DELTA]
        if ink_dev:
            indicators.append(f"{len(ink_dev)} glyph(s) in a different ink from the rest of the card")
            flagged[ink_dev] = True
        others = [v for kk, v in ela_vals.items() if kk != k]
        if others and float(np.median(others)) > 0.05 and f["ela"] > ELA_RATIO * float(np.median(others)):
            indicators.append(f"error level {f['ela'] / float(np.median(others)):.1f}× other fields")
        idx = [i for i, v in enumerate(flagged) if v]
        where = ""
        if idx:
            heat_ranges[k] = [f["glyphs"][i]["x"] for i in idx]
            if all(f["glyphs"][i]["char"] for i in idx):
                where = f" → characters {idx[0] + 1}–{idx[-1] + 1} ('{''.join(f['glyphs'][i]['char'] for i in idx)}')"
        field_rows.append({"field": k, "verdict": "edited" if indicators else "clean",
                           "max_flat": round(f["max_flat"], 3) if f["max_flat"] is not None else None,
                           "ela": round(f["ela"], 2), "indicators": indicators, "where": where.strip(" →")})
        if not indicators:
            continue
        # Fuse with data evidence on the same field
        data_sig = [s for s in inv.signals if s.field == k and s.points >= 8
                    and s.check in ("compare_applicant_fields", "check_internal_document_consistency",
                                    "validate_id_structure", "check_behavioral_familiarity")]
        strong_pixel = len(indicators) >= 2
        if data_sig:
            pts, strength = 35, "strong"
            desc = (f"{k}: image shows editing traces{where} ({'; '.join(indicators)}) AND the data for this field "
                    f"is inconsistent ({data_sig[0].description[:90]}). Corroborated tampering")
            for s in data_sig:  # a 'typo' on an edited field is not a typo
                if s.action_hint == "confirm":
                    s.action_hint = "review"
                    s.description += " [reclassified: field was edited on the document, not mistyped]"
        else:
            pts, strength = (22, "medium") if strong_pixel else (12, "weak")
            desc = f"{k}: image shows editing traces{where} ({'; '.join(indicators)})"
        signals.append(Signal(id=f"forensic_{k}", check="analyze_document_forensics", field=k, points=pts,
                              strength=strength, action_hint="review", description=desc,
                              evidence={"indicators": indicators, "where": where.strip(" →")}))

    # Clean verdicts help explain typos
    for row in field_rows:
        if row["verdict"] == "clean" and any(s.field == row["field"] and s.action_hint == "confirm" for s in inv.signals):
            signals.append(Signal(id=f"forensic_clean_{row['field']}", check="analyze_document_forensics",
                                  field=row["field"], points=0, strength="info",
                                  description=f"{row['field']}: no editing traces on the document, so the mismatch "
                                              "is most likely the applicant's typo"))

    # ---------- template DNA vs history
    if history_store is _DEFAULT_HISTORY_STORE:
        from ..history import STORE
        history_store = STORE
    fp = fingerprint(im) if history_store is not None else None
    inv.image_fingerprint = fp
    match = (history_store.find_fingerprint(fp, exclude_id=inv.app.application_id)
             if history_store is not None and fp is not None else None)
    if match:
        rec, corr = match
        from .name_match import match_names
        same = match_names(inv.app.applicant.full_name, rec.name).score >= 0.85
        if not same:
            signals.append(Signal(id="template_reuse", check="analyze_document_forensics", points=40, strength="strong",
                                  action_hint="review",
                                  description=f"Card background is pixel-identical (noise correlation {corr:.2f}) to "
                                              f"{rec.application_id} issued to a DIFFERENT person ({rec.name}): "
                                              "one base image reused with new text, a forgery template",
                                  evidence={"linked_application": rec.application_id, "correlation": round(corr, 3)}))
        findings.append(f"background matches {rec.application_id} (r={corr:.2f})")

    heat = _heatmap(im, boxes, fields, heat_ranges, signals) if include_heatmap else None
    pos = [s for s in signals if s.points > 0]
    summary = ("No signs of alteration or fabrication: camera noise present, all fields consistent with the card."
               if not pos else f"{len(pos)} forensic finding(s): " + "; ".join(s.description.split(' (')[0] for s in pos[:3]))
    data = {"metadata": meta, "generation": gen, "fields": field_rows, "heatmap_jpeg_b64": heat,
            "template_match": findings}
    return summary, data, signals


def _heatmap(im, boxes, fields, heat_ranges, signals) -> str:
    base = im.convert("L").convert("RGB")
    over = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(over)
    for k, (x0, y0, x1, y1) in boxes.items():
        f = fields.get(k, {})
        if f.get("verdict"):
            col = (150, 150, 150, 255)
        elif k in heat_ranges or any(s.field == k and s.check == "analyze_document_forensics" and s.points > 0 for s in signals):
            col = (220, 40, 40, 255)
        else:
            col = (30, 160, 80, 255)
        d.rectangle((x0, y0, x1, y1), outline=col, width=3)
        for gx0, gx1 in heat_ranges.get(k, []):
            d.rectangle((x0 + gx0 - 1, y0 + 2, x0 + gx1 + 1, y1 - 2), fill=(230, 30, 30, 95))
    if any(s.id in ("resampled", "no_sensor_noise", "template_reuse", "exif_editor") for s in signals):
        d.rectangle((0, 0, im.size[0] - 1, im.size[1] - 1), outline=(220, 40, 40, 255), width=8)
    out = Image.alpha_composite(base.convert("RGBA"), over).convert("RGB")
    out.thumbnail((820, 820))
    buf = io.BytesIO()
    out.save(buf, "JPEG", quality=82)
    return base64.b64encode(buf.getvalue()).decode()
