# Presence / Identity

An identity-defense platform prototype with five evidence modules: adaptive liveness, [photometric deepfake defense](DEEPFAKE_MODULE.md), document data consistency, document image fabrication indicators, and application velocity. The overview shows only implemented modules and combines their actual results into a conservative recommendation. See [MODULE_INTEGRATION_GUIDE.md](MODULE_INTEGRATION_GUIDE.md) and the shared [JSON Schema](schemas/verification-module-result.schema.json).

## Run

```bash
npm install
npm run dev
```

For document and velocity checks, also run these two local Python services in separate terminals:

```powershell
cd CONFIDENCE-main/kyc-consistency-agent-vscode
.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

```powershell
cd Project
python risk_engine.py
```

Install the teammate Python requirements in its virtual environment first if needed. Document verification uploads one image; the server extracts OCR fields once and returns separate consistency and fabrication results. Velocity runs for the same application after submission and compares the current browser identifier against the last hour of locally recorded submissions. The overall assessment recommends approval only when all five modules pass; suspicious results require human review, and missing or inconclusive results require re-verification. Reported risk is the highest available module score, not a calibrated fraud probability. Unavailable confidence remains unscored.

The local velocity history is stored in ignored `data/velocity-events.json` with salted hashes of the browser identifier and any trusted network source. Network velocity is unavailable unless `TRUST_PROXY=true` behind a proxy that controls `X-Forwarded-For`; do not turn it on for direct public traffic. For remote Python services, use HTTPS and matching server-only service tokens. A shared persistent, authenticated event store is needed for multi-instance deployment; the local file is intended for the hackathon demo.

Open `http://localhost:3000`, choose the liveness stage, and begin verification. Camera access requires localhost or HTTPS. Only camera permission is requested while audio verification is disabled. Look naturally at the camera for neutral calibration, then follow the live prompts. Challenges complete on validated evidence with a brief success confirmation and no visible countdown. The reviewer panel shows derived evidence and decisions; development mode also shows gesture diagnostics and a landmark overlay. `npm test` runs policy, contract, orchestration, gesture, and preserved phrase-matching tests; `npm run build` verifies the production bundle.

Stage 02 opens independently from the overview. It offers a consented gentle screen-light challenge and a non-illumination alternative. Its pretrained image model downloads on first use; see [DEEPFAKE_MODULE.md](DEEPFAKE_MODULE.md) for model source, setup, policy, developer testing, and limitations.

The MediaPipe WASM runtime and bundled official float16 Face Landmarker and Hand Landmarker task models are copied into `public/mediapipe` by `postinstall`. They are served locally, so live verification does not need a model download. The code tries GPU first and falls back to CPU. Model source URLs and setup are documented in `assets/models/README.md`.

## Persistence

By default, results are stored in browser `localStorage`, visibly labeled `browser-local-development`. The onboarding session contains separate module results; the original liveness result is also retained for compatibility. Only derived challenge results and agent actions are stored. No raw images, video, audio, or landmark histories are persisted. Download a versioned module JSON result from the overview after completion.

For Firestore, copy `.env.example` to `.env.local`, set the four public Firebase variables, enable Anonymous Authentication and Firestore, and deploy `firestore.rules`. Firebase saves `verificationSessions/{sessionId}/moduleResults/{moduleId}` and related audit events with the authenticated anonymous user ID. Older liveness data remains untouched. If cloud saving fails, the UI reports the failure; it does not claim successful persistence. Firebase administrative credentials are never used in the browser.

## Assessment and behavior

The policy requests one successful facial action and one successful hand-to-face interaction. A stable neutral view is measured first; gestures then require fresh movement relative to that baseline. Blinks require closing and reopening, expressions and head movement need a brief stable transition, and hand interactions need an approach followed by proximity to the requested region. Challenges advance automatically after measured success; the applicant can retry or request a different action. Poor capture pauses challenge selection and asks for a better view. Challenge IDs and action choices use browser cryptographic randomness. An extended ten-minute session limit releases media resources and asks the applicant to restart; inactivity is not fraud evidence.

Audio verification is paused by `LIVENESS_FEATURES.audioVerification` in `lib/features.js`. With the flag off, no microphone, speech recognition, audio monitor, speech challenge, or compound challenge runs. Speech and audio-visual signals use the supported `not_applicable` status with null scores and are excluded from required evidence coverage. To reactivate, set `audioVerification: true` and run the live-device calibration and security tests described below; the existing speech recognition, matching, and applicant UI remain in the codebase.

The internal liveness result contains signals, challenges, decisions, evidence coverage, heuristic score, confidence, timestamps and limitations. The adapter produces the shared `schemaVersion: 1.0` module result with consistent risk-score direction. Missing or inconclusive evidence receives `riskScore: null`. No score is a statistically calibrated probability. The module cannot approve or reject an entire onboarding application.

## Known limitations / incomplete features

- **Passive anti-spoofing is unavailable.** No validated, licensed pretrained model is bundled. Its status is always `unavailable`; no fabricated score is used. Static photos should fail motion and interaction requirements, but sophisticated replays or injected camera streams remain possible.
- Hand-to-face detection uses normalized 2D landmark proximity across several frames. It does not establish actual contact or depth. Anatomical left/right is mapped against raw front-camera coordinates; device-specific mirroring may need calibration.
- Eye covering, hair adjustment, and camera-distance challenges are excluded from the enabled challenge pools because the present 2D evidence cannot validate them consistently enough. Head yaw and pitch are relative 2D landmark pose proxies, not calibrated 3D angles; direction and threshold behavior need camera-device testing.
- Speech recognition is preserved but disabled. When re-enabled, browser support and vendor speech services vary. Mouth movement offers basic temporal consistency, not phoneme-level lip synchronization.
- Compound multimodal challenges are implemented as an adaptive escalation path, but no dedicated validation dataset or live-device calibration has been performed. Optional identity-mark verification is not implemented.
- Browser-based biometric capture is not trusted hardware capture and does not defend against all virtual cameras, injected streams, real-time deepfakes, or presentation attacks. No anti-spoofing accuracy claim is made.

For manual demonstration: test genuine applicants with varied faces and glasses; natural and double blinks; both head directions; expressions; correct and wrong cheek, nose, and chin targets; temporary landmark loss; lighting changes; a static photo; a prerecorded video; and a disconnected camera. Check that no microphone permission appears. Inspect the development diagnostics and exported JSON. These scenarios have not been validated here with a live camera and applicants.
