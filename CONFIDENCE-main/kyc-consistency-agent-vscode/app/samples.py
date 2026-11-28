"""Synthetic demo personas and seeded application history.

All identities and ID numbers here are generated; checksums are computed so that the
structurally-valid ones really pass Verhoeff / Luhn / MRZ validation.
"""
from __future__ import annotations

import random

from .checks.validators import build_td3, luhn_check_digit, verhoeff_check_digit
from .history import STORE
from .models import Application


def _aadhaar(seed_digits: str) -> str:
    n = seed_digits + verhoeff_check_digit(seed_digits)
    return f"{n[:4]} {n[4:8]} {n[8:]}"


def _mock_id(digits8: str) -> str:
    return "DNI-" + digits8 + luhn_check_digit(digits8)


AADHAAR_RAHUL = _aadhaar("52341987601")
AADHAAR_SNEHA = _aadhaar("73019265844")
AADHAAR_ROHIT = _aadhaar("64102938577")
STOLEN_DNI = _mock_id("40718233")


def _tel(name_ms, dob_ms, id_ms, addr_ms=8000, name_paste=0, dob_paste=0, id_paste=0, name_corr=0, dob_corr=0):
    return {
        "full_name": {"time_ms": name_ms, "pastes": name_paste, "corrections": name_corr},
        "dob": {"time_ms": dob_ms, "pastes": dob_paste, "corrections": dob_corr},
        "id_number": {"time_ms": id_ms, "pastes": id_paste, "corrections": 0},
        "address": {"time_ms": addr_ms, "pastes": 0, "corrections": 1},
    }


PERSONAS: dict[str, dict] = {
    "genuine_aadhaar": {
        "title": "Genuine applicant (initials, abbreviations)",
        "expect": "APPROVE: fast path, image clean, optional checks skipped",
        "app": {
            "application_id": "DEMO-GENUINE",
            "applicant": {"full_name": "Rahul K. Sharma", "dob": "1995-03-12", "gender": "Male",
                          "id_number": AADHAAR_RAHUL, "address": "Flat 4, MG Rd, Kothrud, Pune",
                          "pin_code": "411038", "email": "rahul.sharma@example.com", "phone": "+919800000001"},
            "document": {
                "doc_type": "aadhaar",
                "ocr": {
                    "name": {"value": "Rahul Kumar Sharma", "confidence": 0.97},
                    "dob": {"value": "12/03/1995", "confidence": 0.95},
                    "gender": {"value": "MALE", "confidence": 0.98},
                    "id_number": {"value": AADHAAR_RAHUL, "confidence": 0.96},
                    "address": {"value": "Flat 4, Mahatma Gandhi Road, Kothrud, Pune, Maharashtra 411038", "confidence": 0.9},
                },
                "qr": {"fields": {"name": "Rahul Kumar Sharma", "dob": "12-03-1995", "gender": "M",
                                  "id_last4": AADHAAR_RAHUL[-4:]}, "signature_valid": True},
                "native_name": "राहुल कुमार शर्मा",
            },
            "behavior": _tel(3100, 2600, 5200),
            "context": {"selfie_age_estimate": 30, "selfie_age_confidence": 0.8,
                        "ip_region": "Maharashtra", "phone_region": "Maharashtra"},
        },
    },
    "typo_pan": {
        "title": "Genuine applicant with a typo (PAN)",
        "expect": "REVERIFY: DOB digits swapped and card image is clean, so it's a typo",
        "app": {
            "application_id": "DEMO-TYPO",
            "applicant": {"full_name": "Priya Iyer", "dob": "21-03-1992", "gender": "Female",
                          "id_number": "AJKPI4821L", "email": "priya.iyer@example.com", "phone": "+919800000002"},
            "document": {
                "doc_type": "pan",
                "ocr": {
                    "name": {"value": "PRIYA VENKATESH IYER", "confidence": 0.95},
                    "dob": {"value": "12/03/1992", "confidence": 0.94},
                    "id_number": {"value": "AJKPI4821L", "confidence": 0.97},
                },
            },
            "behavior": _tel(2900, 3200, 4800),
            "context": {"selfie_age_estimate": 35, "selfie_age_confidence": 0.75,
                        "ip_region": "Karnataka", "phone_region": "Karnataka"},
        },
    },
    "tampered_passport": {
        "title": "Tampered passport (printed DOB edited)",
        "expect": "REJECT: MRZ holds the original DOB and the image shows the year was retyped",
        "app": {
            "application_id": "DEMO-TAMPER",
            "applicant": {"full_name": "Arjun Mehta", "dob": "1995-03-12", "gender": "M",
                          "id_number": "Z1234567", "email": "arjun.m@example.com", "phone": "+919800000003"},
            "document": {
                "doc_type": "passport",
                "ocr": {
                    "name": {"value": "ARJUN MEHTA", "confidence": 0.96},
                    "dob": {"value": "12/03/1995", "confidence": 0.93},
                    "gender": {"value": "M", "confidence": 0.97},
                    "id_number": {"value": "Z1234567", "confidence": 0.95},
                    "issue_date": {"value": "05/06/2021", "confidence": 0.9},
                    "expiry_date": {"value": "04/06/2031", "confidence": 0.9},
                },
                "mrz": build_td3("MEHTA", "ARJUN", "Z1234567", "IND", "980312", "M", "310604"),
            },
            "behavior": _tel(2500, 3900, 5600),
            "context": {"selfie_age_estimate": 25, "selfie_age_confidence": 0.8,
                        "ip_region": "Gujarat", "phone_region": "Gujarat"},
        },
    },
    "stolen_id": {
        "title": "Stolen ID number + forged card",
        "expect": "REJECT: victim's card photo with name/DOB/sex retyped; ID used before by the victim",
        "app": {
            "application_id": "DEMO-STOLEN",
            "applicant": {"full_name": "Vikram Singh", "dob": "1990-01-15", "gender": "M",
                          "id_number": STOLEN_DNI, "address": "22 Sector 15, Rohini, Delhi 110085",
                          "pin_code": "110085", "email": "vikram.s.loans2001@example.com", "phone": "+919800000099"},
            "document": {
                "doc_type": "mock_id",
                "ocr": {
                    "name": {"value": "VIKRAM SINGH", "confidence": 0.94},
                    "dob": {"value": "15-01-1990", "confidence": 0.93},
                    "gender": {"value": "M", "confidence": 0.95},
                    "id_number": {"value": STOLEN_DNI, "confidence": 0.96},
                    "address": {"value": "22 Sector 15 Rohini Delhi 110085", "confidence": 0.88},
                    "issue_date": {"value": "10-02-2019", "confidence": 0.9},
                    "expiry_date": {"value": "09-02-2029", "confidence": 0.9},
                },
                "qr": {"fields": {"name": "Meera Nair", "dob": "04-07-1988", "gender": "F"}, "signature_valid": True},
            },
            "behavior": _tel(9800, 14200, 1200, name_paste=1, id_paste=1, dob_corr=3),
            "context": {"selfie_age_estimate": 22, "selfie_age_confidence": 0.85,
                        "ip_region": "West Bengal", "phone_region": "Delhi"},
        },
    },
    "glare_aadhaar": {
        "title": "Genuine applicant, glare on the card",
        "expect": "REVERIFY: re-capture (inclusion guardrail), never reject on quality",
        "app": {
            "application_id": "DEMO-GLARE",
            "applicant": {"full_name": "Sneha Patil", "dob": "18-08-1995", "gender": "F",
                          "id_number": AADHAAR_SNEHA, "address": "Plot 7, Shivaji Nagar, Kolhapur",
                          "pin_code": "416003", "email": "sneha.patil@example.com", "phone": "+919800000005"},
            "document": {
                "doc_type": "aadhaar",
                "ocr": {
                    "name": {"value": "Sneha Patil", "confidence": 0.93},
                    "dob": {"value": "13/08/1996", "confidence": 0.41},
                    "gender": {"value": "FEMALE", "confidence": 0.95},
                    "id_number": {"value": AADHAAR_SNEHA, "confidence": 0.9},
                    "address": {"value": "Plot 7, Shivaji Nagar, Kolhapur, Maharashtra 416003", "confidence": 0.86},
                },
                "qr": {"fields": {"name": "Sneha Patil", "dob": "18-08-1995", "gender": "F",
                                  "id_last4": AADHAAR_SNEHA[-4:]}, "signature_valid": True},
            },
            "behavior": _tel(2700, 2400, 5900),
            "context": {"selfie_age_estimate": 29, "selfie_age_confidence": 0.7,
                        "ip_region": "Maharashtra", "phone_region": "Maharashtra"},
        },
    },
    "script_tamper": {
        "title": "Edited English name (Hindi + QR untouched)",
        "expect": "REJECT: Hindi name + QR disagree, and pixels show 'Rohit' was painted over",
        "app": {
            "application_id": "DEMO-SCRIPT",
            "applicant": {"full_name": "Rohit Kumar Sharma", "dob": "1993-11-02", "gender": "M",
                          "id_number": AADHAAR_ROHIT, "address": "B-12 Ashok Vihar, Jaipur",
                          "pin_code": "302012", "email": "rohit.ks@example.com", "phone": "+919800000006"},
            "document": {
                "doc_type": "aadhaar",
                "ocr": {
                    "name": {"value": "Rohit Kumar Sharma", "confidence": 0.95},
                    "dob": {"value": "02/11/1993", "confidence": 0.94},
                    "gender": {"value": "MALE", "confidence": 0.96},
                    "id_number": {"value": AADHAAR_ROHIT, "confidence": 0.95},
                    "address": {"value": "B-12, Ashok Vihar, Jaipur, Rajasthan 302012", "confidence": 0.9},
                },
                "qr": {"fields": {"name": "Rahul Kumar Sharma", "dob": "02-11-1993", "gender": "M",
                                  "id_last4": AADHAAR_ROHIT[-4:]}, "signature_valid": True},
                "native_name": "राहुल कुमार शर्मा",
            },
            "behavior": _tel(3300, 2900, 5000),
            "context": {"selfie_age_estimate": 31, "selfie_age_confidence": 0.8,
                        "ip_region": "Rajasthan", "phone_region": "Rajasthan"},
        },
    },
}


def persona(key: str) -> Application:
    return Application.model_validate(PERSONAS[key]["app"])


_FIRST = ["Amit", "Neha", "Karan", "Pooja", "Ravi", "Anjali", "Suresh", "Divya", "Manoj", "Kavya",
          "Nikhil", "Isha", "Rakesh", "Shreya", "Gaurav", "Tanvi", "Deepak", "Ritu", "Ajay", "Lakshmi"]
_LAST = ["Gupta", "Reddy", "Das", "Kulkarni", "Joshi", "Menon", "Chopra", "Banerjee", "Pillai", "Yadav"]


def seed_history(n_random: int = 40) -> None:
    rng = random.Random(7)
    for i in range(n_random):
        name = f"{rng.choice(_FIRST)} {rng.choice(_LAST)}"
        dob = f"{rng.randint(1960, 2003)}-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}"
        idn = _aadhaar(str(rng.randint(2, 9)) + "".join(str(rng.randint(0, 9)) for _ in range(10)))
        STORE.add(f"H-{1000 + i}", name, dob, idn, f"{name.split()[0].lower()}{i}@example.com",
                  f"+9197{rng.randint(10_000_000, 99_999_999)}", "APPROVE")
    # Planted links for the stolen-ID persona
    STORE.add("H-2041", "Meera Nair", "1988-07-04", STOLEN_DNI, "meera.nair@example.com", "+919811111111", "APPROVE")
    STORE.add("H-1877", "Sunil Rao", "1985-05-21", _mock_id("55120934"), "vikram.s.loans2001@example.com",
              "+919822222222", "REVIEW")
    # Planted card images: the stolen-ID victim's real card, and the first use of a forgery template
    fps = {}
    try:
        from .checks.forensics import fingerprint_from_b64
        fps = {k: fingerprint_from_b64(v) for k, v in _HISTORY_IMAGES.items()}
    except ImportError:
        pass
    if "H-2041" in fps:
        STORE.add("H-2041", "Meera Nair", "1988-07-04", STOLEN_DNI, "meera.nair@example.com", "+919811111111",
                  "APPROVE", fingerprint=fps["H-2041"])
    STORE.add("H-3100", "Farhan Ali", "1991-09-09", _mock_id("77003121"), "farhan.ali@example.com",
              "+919833333333", "APPROVE", fingerprint=fps.get("H-3100"))


# ============================================================== card images (forensics)
TITLES = {"aadhaar": "RESIDENT ID CARD", "pan": "TAX ID CARD", "passport": "PASSPORT · DATA PAGE",
          "mock_id": "NATIONAL ID CARD"}
_CARD_FIELDS = ("name", "dob", "gender", "id_number", "address")
_HISTORY_IMAGES: dict[str, str] = {}  # application_id -> image b64 (for template DNA seeding)


def _printed(doc: dict, overrides: dict | None = None) -> dict:
    vals = {k: doc["ocr"][k]["value"] for k in _CARD_FIELDS if k in doc["ocr"]}
    vals.update(overrides or {})
    return vals


def _set_image(key: str, b64: str, boxes: dict, source: str) -> None:
    doc = PERSONAS[key]["app"]["document"]
    doc.update({"image_b64": b64, "field_boxes": boxes, "box_space": [1000, 630], "capture_source": source})


def _attach_images() -> None:
    from . import cardgen as C

    def doc(k):
        return PERSONAS[k]["app"]["document"]

    for i, k in enumerate(["genuine_aadhaar", "typo_pan"]):
        b, bx = C.genuine_card(_printed(doc(k)), TITLES[doc(k)["doc_type"]], 100 + i)
        _set_image(k, b, bx, "live")

    # Passport: printed DOB year edited 1998 -> 1995 (MRZ untouched)
    d = doc("tampered_passport")
    b, bx = C.genuine_card(_printed(d, {"dob": "12/03/1998"}), TITLES["passport"], 103)
    b, bx = C.tamper_card(b, bx, "dob", "12/03/1998", "12/03/1995", substring="1998")
    _set_image("tampered_passport", b, bx, "upload")

    # Stolen ID: the victim's genuine card photo with name / DOB / sex retyped
    d = doc("stolen_id")
    victim = _printed(d, {"name": "MEERA NAIR", "dob": "04-07-1988", "gender": "F"})
    b, bx = C.genuine_card(victim, TITLES["mock_id"], 104)
    _HISTORY_IMAGES["H-2041"] = b
    for f, old, new in (("name", "MEERA NAIR", d["ocr"]["name"]["value"]),
                        ("dob", "04-07-1988", d["ocr"]["dob"]["value"]),
                        ("gender", "F", d["ocr"]["gender"]["value"])):
        b, bx = C.tamper_card(b, bx, f, old, new)
    _set_image("stolen_id", b, bx, "upload")

    # Glare over the DOB on a genuine card
    d = doc("glare_aadhaar")
    b, bx = C.genuine_card(_printed(d, {"dob": "18/08/1995"}), TITLES["aadhaar"], 105)
    x, y, w, h = bx["dob"]
    _set_image("glare_aadhaar", C.glare(b, x + w // 2, y + h // 2, 70), bx, "live")

    # English name edited RAHUL -> ROHIT (Hindi name + QR untouched)
    d = doc("script_tamper")
    b, bx = C.genuine_card(_printed(d, {"name": "Rahul Kumar Sharma"}), TITLES["aadhaar"], 106)
    b, bx = C.tamper_card(b, bx, "name", "Rahul Kumar Sharma", "Rohit Kumar Sharma", substring="Rahul")
    _set_image("script_tamper", b, bx, "live")

    # AI-generated card: data perfectly consistent, image never photographed
    d = doc("ai_generated")
    b, bx = C.generated_card(_printed(d), TITLES["mock_id"], 107)
    _set_image("ai_generated", b, bx, "upload")

    # Template farm: same base image as an earlier application, new text
    d = doc("template_farm")
    first = {"name": "FARHAN ALI", "dob": "09-09-1991", "gender": "M", "id_number": _mock_id("77003121"),
             "address": "14 Lake Road, Kolkata 700029"}
    arr, bx0 = C.render_card(first, TITLES["mock_id"], 900)
    _HISTORY_IMAGES["H-3100"] = C._to_jpeg_b64(arr, 88, camera_exif=True)
    arr, bx = C.render_card(_printed(d), TITLES["mock_id"], 901, background_seed=900)
    _set_image("template_farm", C._to_jpeg_b64(arr, 88, camera_exif=True), bx, "live")


PERSONAS["ai_generated"] = {
    "title": "AI-generated ID card",
    "expect": "REVIEW: every data check passes, but the image was never photographed",
    "app": {
        "application_id": "DEMO-AIGEN",
        "applicant": {"full_name": "Ankit Bose", "dob": "1994-06-21", "gender": "M",
                      "id_number": _mock_id("31415926"), "address": "9 Park Street, Kolkata 700016",
                      "pin_code": "700016", "email": "ankit.bose@example.com", "phone": "+919800000007"},
        "document": {"doc_type": "mock_id", "ocr": {
            "name": {"value": "ANKIT BOSE", "confidence": 0.97},
            "dob": {"value": "21-06-1994", "confidence": 0.96},
            "gender": {"value": "M", "confidence": 0.97},
            "id_number": {"value": _mock_id("31415926"), "confidence": 0.97},
            "address": {"value": "9 Park Street, Kolkata 700016", "confidence": 0.93}}},
        "behavior": _tel(3000, 2700, 5100),
        "context": {"selfie_age_estimate": 31, "selfie_age_confidence": 0.8,
                    "ip_region": "West Bengal", "phone_region": "West Bengal"},
    },
}
PERSONAS["template_farm"] = {
    "title": "Forgery template reused",
    "expect": "REVIEW: card background is pixel-identical to another person's application",
    "app": {
        "application_id": "DEMO-FARM",
        "applicant": {"full_name": "Kiran Das", "dob": "1996-02-11", "gender": "F",
                      "id_number": _mock_id("88120457"), "address": "3 Gariahat Road, Kolkata 700019",
                      "pin_code": "700019", "email": "kiran.das@example.com", "phone": "+919800000008"},
        "document": {"doc_type": "mock_id", "ocr": {
            "name": {"value": "KIRAN DAS", "confidence": 0.96},
            "dob": {"value": "11-02-1996", "confidence": 0.95},
            "gender": {"value": "F", "confidence": 0.96},
            "id_number": {"value": _mock_id("88120457"), "confidence": 0.96},
            "address": {"value": "3 Gariahat Road, Kolkata 700019", "confidence": 0.9}}},
        "behavior": _tel(3200, 2500, 5600),
        "context": {"selfie_age_estimate": 28, "selfie_age_confidence": 0.8,
                    "ip_region": "West Bengal", "phone_region": "West Bengal"},
    },
}

try:
    _attach_images()
    IMAGES_AVAILABLE = True
except ImportError:  # numpy/Pillow missing: personas still work without images
    IMAGES_AVAILABLE = False
