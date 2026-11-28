"""Synthetic ID-card images for the forensics demo.

Cards are generic, clearly marked SPECIMEN, and never imitate a real issuer's design.
Each card has a seeded background (gradient + guilloche lines + wear) and camera-like
sensor noise, so pixel forensics has something real to measure. Tampering helpers
reproduce what forgers actually do: paint over a field, retype it, re-save.
"""
from __future__ import annotations

import base64
import io
from typing import Optional

import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H = 1000, 630
VALUE_SIZE = 30
FIELDS_LAYOUT = [  # field, label, y
    ("name", "Name", 150), ("dob", "Date of birth", 225), ("gender", "Sex", 300),
    ("id_number", "ID number", 375), ("address", "Address", 450),
]
VALUE_X = 340
PORTRAIT = (60, 140, 300, 460)
# Areas that never contain text: used for the template "DNA" fingerprint.
DNA_PATCHES = [(340, 530, 64, 64), (600, 530, 64, 64), (860, 530, 64, 64), (900, 140, 64, 64)]
_EXIF_CAMERA = {271: "DemoPhone", 272: "DP-12 Camera", 305: "DemoPhone Camera 4.2"}


def _font(size: int):
    return ImageFont.load_default(size=size)


def _background(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    base = np.array([226, 233, 240], np.float32) + rng.uniform(-6, 6, 3)
    img = np.ones((H, W, 3), np.float32) * base
    img += (yy / H * 14)[..., None] * np.array([0.6, 0.3, -0.4])  # gentle gradient
    # guilloche: interleaved sine curves, parameters vary per card
    for k in range(9):
        f, ph, amp = rng.uniform(0.006, 0.02), rng.uniform(0, 6.28), rng.uniform(18, 60)
        cy = rng.uniform(60, H - 60)
        d = np.abs(yy - (cy + amp * np.sin(f * xx + ph)))
        line = np.clip(1.2 - d, 0, 1)
        img -= line[..., None] * np.array([28, 18, 8])
    # wear: a few faint blotches
    for _ in range(6):
        cx, cy, r = rng.uniform(0, W), rng.uniform(0, H), rng.uniform(20, 80)
        img -= (np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r)) * rng.uniform(2, 6))[..., None]
    return img


def _sensor_noise(img: np.ndarray, seed: int, sigma: float = 3.2) -> np.ndarray:
    rng = np.random.default_rng(seed + 10_000)
    return img + rng.normal(0, sigma, img.shape)


def _to_jpeg_b64(arr_or_img, quality: int, camera_exif: bool) -> str:
    im = arr_or_img if isinstance(arr_or_img, Image.Image) else Image.fromarray(np.clip(arr_or_img, 0, 255).astype(np.uint8))
    buf = io.BytesIO()
    kw = {}
    if camera_exif:
        ex = Image.Exif()
        for k, v in _EXIF_CAMERA.items():
            ex[k] = v
        kw["exif"] = ex.tobytes()
    im.save(buf, "JPEG", quality=quality, **kw)
    return base64.b64encode(buf.getvalue()).decode()


def decode(b64: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(b64)))


def render_card(fields: dict[str, str], title: str, seed: int, *, noise: bool = True,
                background_seed: Optional[int] = None) -> tuple[np.ndarray, dict[str, list[int]]]:
    """Return (float RGB array, field_boxes). background_seed lets two cards share a base image."""
    bseed = seed if background_seed is None else background_seed
    bg = _background(bseed)
    if noise:
        bg = _sensor_noise(bg, bseed)  # noise is part of the base image (template DNA)
    im = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im)
    d.rectangle((0, 0, W, 90), fill=(38, 64, 120))
    d.text((40, 22), title, font=_font(34), fill=(255, 255, 255))
    d.text((W - 300, 30), "SPECIMEN · DEMO ONLY", font=_font(22), fill=(255, 210, 120))
    x0, y0, x1, y1 = PORTRAIT
    d.rectangle(PORTRAIT, fill=(190, 198, 210), outline=(120, 130, 150), width=2)
    d.ellipse((x0 + 75, y0 + 50, x1 - 75, y0 + 150), fill=(140, 150, 168))
    d.pieslice((x0 + 30, y0 + 160, x1 - 30, y1 + 120), 180, 360, fill=(140, 150, 168))
    boxes: dict[str, list[int]] = {}
    for key, label, y in FIELDS_LAYOUT:
        if key not in fields:
            continue
        d.text((VALUE_X, y - 26), label.upper(), font=_font(16), fill=(90, 100, 120))
        size = VALUE_SIZE if key != "address" else 22
        text = fields[key]
        d.text((VALUE_X, y), text, font=_font(size), fill=(20, 24, 32))
        l, t, r, b = d.textbbox((VALUE_X, y), text, font=_font(size))
        boxes[key] = [l - 6, t - 6, r - l + 12, b - t + 12]
    return np.asarray(im, np.float32), boxes


def genuine_card(fields, title, seed) -> tuple[str, dict]:
    arr, boxes = render_card(fields, title, seed)
    return _to_jpeg_b64(arr, 88, camera_exif=True), boxes


def tamper_card(b64: str, boxes: dict, field: str, old_text: str, new_text: str, *,
                substring: Optional[str] = None) -> tuple[str, dict]:
    """Forge a field: paint over it (or just the changed substring) with a flat fill sampled
    from the surrounding card, retype it in a heavier weight, re-save without camera EXIF."""
    im = decode(b64).convert("RGB")
    arr = np.asarray(im, np.float32).copy()
    x, y, w, h = boxes[field]
    font = _font(VALUE_SIZE if field != "address" else 22)
    if substring:
        prefix = old_text[: old_text.index(substring)]
        px = x + 6 + int(font.getlength(prefix))
        pw = int(font.getlength(substring)) + 4
        rx0, rx1 = px - 2, px + pw
    else:
        rx0, rx1 = x, x + w
    border = np.concatenate([arr[y - 4:y - 1, rx0:rx1].reshape(-1, 3), arr[y + h + 1:y + h + 4, rx0:rx1].reshape(-1, 3)])
    arr[y:y + h, rx0:rx1] = border.mean(axis=0)  # flat patch: no sensor noise, no guilloche
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(out)
    # Retyped with a near-identical font: 1px larger, baseline 2px low, slightly lighter ink.
    f2 = _font((VALUE_SIZE if field != "address" else 22) + 1)
    ty = y + 6 - d.textbbox((0, 0), new_text, font=font)[1] + 2
    ink = (46, 50, 60)
    if substring:
        new_sub = new_text[len(prefix): len(new_text) - (len(old_text) - len(prefix) - len(substring))]
        d.text((px, ty), new_sub, font=f2, fill=ink)
    else:
        d.text((x + 6, ty), new_text, font=f2, fill=ink)
        l, t, r, b = d.textbbox((x + 6, ty), new_text, font=f2)
        boxes = {**boxes, field: [min(x, l - 6), min(y, t - 6), max(w, r - l + 12), max(h, b - t + 12)]}
    return _to_jpeg_b64(out, 92, camera_exif=False), boxes


def generated_card(fields, title, seed) -> tuple[str, dict]:
    """Mimic an AI-generated ID: rendered clean (no sensor noise) at low resolution and
    upscaled 2x, the resampling trace generators/upscalers leave behind."""
    arr, boxes = render_card(fields, title, seed, noise=False)
    small = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).resize((W // 2, H // 2), Image.BILINEAR)
    big = small.resize((W, H), Image.NEAREST)
    return _to_jpeg_b64(big, 95, camera_exif=False), boxes


def glare(b64: str, cx: int, cy: int, r: int) -> str:
    arr = np.asarray(decode(b64).convert("RGB"), np.float32).copy()
    yy, xx = np.mgrid[0:H, 0:W]
    m = np.exp(-((xx - cx) ** 2 / (2 * r * r) + (yy - cy) ** 2 / (2 * (r * 0.45) ** 2)))
    arr = arr + m[..., None] * 260
    return _to_jpeg_b64(arr, 88, camera_exif=True)
