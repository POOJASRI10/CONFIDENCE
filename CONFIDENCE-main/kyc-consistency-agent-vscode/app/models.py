"""Input/output data models for the data-consistency agent."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

DocType = Literal["aadhaar", "pan", "passport", "mock_id"]


class OcrField(BaseModel):
    """One field read from the ID document, with the OCR engine's confidence (0-1)."""
    value: str
    confidence: float = Field(ge=0, le=1)


class QrPayload(BaseModel):
    """Decoded machine-readable payload (e.g. Aadhaar secure QR / barcode)."""
    fields: dict[str, str]
    signature_valid: bool = True


class DocumentInput(BaseModel):
    doc_type: DocType
    ocr: dict[str, OcrField]  # keys: name, dob, gender, id_number, address, issue_date, expiry_date
    mrz: Optional[list[str]] = None  # passport TD3: two lines of 44 chars
    qr: Optional[QrPayload] = None
    native_name: Optional[str] = None  # name printed in a second script (e.g. Devanagari)
    # Image forensics inputs
    image_b64: Optional[str] = Field(default=None, max_length=12_000_000)  # JPEG/PNG of the card
    field_boxes: Optional[dict[str, list[int]]] = None  # OCR boxes {field: [x, y, w, h]}
    box_space: Optional[list[int]] = None  # image size the boxes refer to (default 1000x630)
    capture_source: Optional[Literal["live", "upload"]] = None


class ApplicantInput(BaseModel):
    full_name: str
    dob: str
    gender: str
    id_number: str
    address: str = ""
    pin_code: str = ""
    email: str = ""
    phone: str = ""


class FieldTelemetry(BaseModel):
    """How the applicant filled a form field (captured in the browser)."""
    time_ms: int = 0
    pastes: int = 0
    corrections: int = 0


class ContextInput(BaseModel):
    selfie_age_estimate: Optional[float] = None  # from upstream face model
    selfie_age_confidence: float = 0.0
    ip_region: Optional[str] = None  # state/region resolved from IP geolocation
    phone_region: Optional[str] = None  # telecom circle of the phone number


class Application(BaseModel):
    application_id: str
    applicant: ApplicantInput
    document: DocumentInput
    behavior: dict[str, FieldTelemetry] = Field(default_factory=dict)
    context: ContextInput = Field(default_factory=ContextInput)


class Signal(BaseModel):
    """A single piece of evidence. Positive points add risk."""
    id: str
    check: str
    description: str
    points: float
    strength: Literal["info", "weak", "medium", "strong"] = "medium"
    evidence: dict = Field(default_factory=dict)
    # Action hint if this signal is the main driver: recapture a field, confirm a field, review.
    action_hint: Optional[Literal["recapture", "confirm", "review"]] = None
    field: Optional[str] = None


Decision = Literal["APPROVE", "REVERIFY", "REVIEW", "REJECT"]
