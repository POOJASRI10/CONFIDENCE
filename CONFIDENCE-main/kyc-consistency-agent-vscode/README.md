# Data-Consistency Investigation Agent

An agentic workflow that checks whether an onboarding applicant's details are consistent with
their ID document and other evidence. It catches tampering, stolen IDs and synthetic identities,
and it does not reject genuine applicants for typos or blurry photos.

Supports **Aadhaar, PAN, Passport (MRZ)** and a fictional **mock national ID**, and examines the
**document image** for alteration or fabrication.

## Run

**Using VS Code? Follow [RUN_IN_VSCODE.md](RUN_IN_VSCODE.md)** (Windows: `setup.bat`, then F5).

```bash
pip install -r requirements.txt
```

```bash
python run.py
```

Open http://localhost:8000, pick a persona and click **Run investigation**.

To let Claude orchestrate the investigation, set a key before starting the server.
Without a key, the deterministic rule-based agent runs instead.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

Tests: `python -m pytest -q`

## How it works

```
Application (form + typing telemetry + OCR/MRZ/QR payload + card image + context)
        │
        ▼
 Orchestrator (Claude tool use, or rule-based fallback)
   picks the next check and states WHY ─────────────┐
        │                                            │
  Mandatory (policy, cannot be skipped)              │  Adaptive (only when evidence is doubtful)
   1 extract_document          OCR confidence        │   7 check_behavioral_familiarity
   2 validate_id_structure     Verhoeff/PAN/MRZ/Luhn │     paste, hesitation, corrections
   3 compare_applicant_fields  form vs document      │   8 cross_check_context
   4 check_internal_document_consistency             │     selfie age, IP/phone region, email
        printed vs MRZ vs signed QR vs 2nd script    │   9 review_document_image (Claude vision,
   5 analyze_document_forensics  image: edited or    │     only with an API key; can escalate,
        generated? fused with the data checks        │     never reject on its own)
   6 search_application_history  ID/email/phone reuse│
        │                                            │
        ▼                                            │
 Risk policy (deterministic): score, confidence, decision, counterfactuals
   "LLM proposes, policy disposes": the agent may only ESCALATE to review
        │
        ▼
 APPROVE · REVERIFY (re-capture / confirm field) · REVIEW · REJECT
 + reviewer briefing + hash-chained audit ledger
```

### What's new compared with a typical form-vs-OCR match

| Technique | Where |
|---|---|
| Culture-aware name matching: initials, token order, phonetic variants, missing middle names | `app/checks/name_match.py` |
| Cross-script check: Devanagari name transliterated and compared with the English name on the same card | `name_match.py` |
| Typo vs fraud classifier: adjacent key, transposition, day/month swap vs "year shifted" | `app/checks/typo.py` |
| OCR-confidence weighting: low-confidence mismatch leads to re-capture, not rejection | `consistency.py` |
| Multi-source agreement with **original-value recovery** from MRZ/QR | `consistency.py` |
| PAN structural semantics (holder type, surname initial) and document date logic | `validators.py` |
| Typing-familiarity signals per field | `consistency.py` |
| Cross-application links on hashed identifiers | `app/history.py` |
| Adaptive orchestration: optional checks skipped when mandatory evidence is clean | `app/agent.py` |
| Counterfactuals ("without X, the decision would be Y") | `app/risk.py` |
| Inclusion guardrail: never review or reject purely for image quality; no auto-reject below 75% confidence | `app/risk.py` |
| Tamper-evident audit ledger (hash chain) | `app/investigation.py` |

### Document forensics (`app/checks/forensics.py`)

| Check | How it works | Catches |
|---|---|---|
| Painted-over background | Share of pixels with ~zero high-pass residual in sliding windows along each field. Camera noise is never flat; a paint fill is | Retyped fields, located to the exact characters |
| Glyph baseline / ink | Per-character bottom line and ink darkness vs fields whose background is intact | Narrow edits (e.g. only the year) that are too small for the noise test |
| Error level analysis | JPEG re-compression error per field vs other fields | Spliced regions (weak signal on its own) |
| Metadata / capture | Editing software in EXIF; gallery upload with no camera data | Photoshop/Canva edits, non-live capture |
| Generation fingerprint | No sensor noise + periodic resampling trace (pixel-pair symmetry) | AI-generated or upscaled cards |
| Template DNA | Noise fingerprint of text-free background patches, correlated with past applications | One base image reused with new text (forgery farms, stolen card photos) |

**Fusion with the data checks.** A field that is visually edited and also inconsistent in the
data (form, MRZ, QR) becomes *corroborated tampering* (strong). An edit found on a field the
applicant "mistyped" reclassifies that typo as tampering. A clean image confirms a typo really
is a typo. Glare produces "no verdict", never fraud. A document showing editing traces always
goes to a human, never back to the applicant (which would coach the forger).

**Calibration (synthetic cards):** 0 false positives on 80 genuine cards; genuine background windows
reach at most 26–33% flat pixels, retyped fields 39–58%. Try it yourself: **Download card**,
edit a field in Paint, **Upload edited card**, run.

### Demo personas

| Persona | Decision | Why |
|---|---|---|
| Genuine (initials, abbreviations) | APPROVE | Image clean; optional checks skipped |
| Typo on PAN | REVERIFY | DOB digits swapped and image clean, so ask to confirm |
| Tampered passport | REJECT | Printed DOB ≠ MRZ (original recovered) and pixels show '995' retyped |
| Stolen ID + forged card | REJECT | Victim's card photo (template DNA), name/DOB/sex retyped, ID used before |
| Glare on card | REVERIFY | Re-capture; no forensic verdict under glare, never fraud |
| Edited English name | REJECT | Hindi name + signed QR say "Rahul"; pixels show "Rohit" painted over |
| AI-generated card | REVIEW | Data perfect, but no sensor noise and an upscaling trace |
| Forgery template | REVIEW | Background pixel-identical to another person's card |

## Limitations (demo scope)

- **Forensic thresholds are calibrated on synthetic cards.** Real phone photos (different
  cameras, compression, lighting) need recalibration on real genuine/forged samples, and a trained
  model (e.g. TruFor) would be the next step. Uploaded images are not re-OCR'd in this demo.
- If numpy/Pillow can't be installed, forensics switches off and the data checks still run.
- **OCR, MRZ and QR reading are not included.** The agent takes the *output* of those readers
  (field values plus confidence) as JSON. Plug in PaddleOCR or a vendor SDK in front of it.
- Selfie age comes from an upstream face model; here it is part of the input.
- Aadhaar QR signature verification is represented by a `signature_valid` flag; real
  verification uses UIDAI's public certificate.
- The history store is in memory and seeded with synthetic records.
- All identities and ID numbers are synthetic, generated with valid checksums.
