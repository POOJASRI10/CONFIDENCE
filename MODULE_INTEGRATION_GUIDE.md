# Module integration guide

This project is an identity-defense **platform prototype**. Liveness, photometric deepfake defense, data consistency, data fabrication, and velocity intelligence are implemented evidence modules. Other registry placeholders are hidden from the applicant workflow. The overview combines actual module results into an explainable recommendation; a module pass alone never approves an entire application.

Signal 05 implements independent document-to-applicant data comparison. See [DATA_CONSISTENCY_MODULE.md](DATA_CONSISTENCY_MODULE.md) for the teammate algorithm boundary, OCR adapter, run instructions, and limitations.

## Architecture

| Responsibility | Location |
| --- | --- |
| Shared onboarding shell and stage status | `components/Onboarding.jsx` |
| Interactive liveness UI and MediaPipe pipeline | `components/Verification.jsx`, `lib/vision.js`, `lib/challenge-progress.js`, `lib/policy.js` |
| Verification context and input projection | `lib/platform/context.js` |
| Evidence-module registry | `lib/platform/registry.js` |
| Sequential/parallel orchestration and stale-result protection | `lib/platform/orchestrator.js` |
| Shared result validation | `lib/platform/contract.js`, `schemas/verification-module-result.schema.json` |
| Liveness-to-platform adapter | `lib/platform/liveness-adapter.js` |
| Photometric module | `components/DeepfakeVerification.jsx`, `lib/deepfake/photometry.js`, `lib/deepfake/model.js`, `lib/deepfake/result.js` |
| Document consistency and image fabrication | `app/api/data-consistency/verify/route.js`, `lib/data-consistency/`, `lib/data-fabrication/`, `CONFIDENCE-main/kyc-consistency-agent-vscode/app/platform_forensics.py` |
| Velocity and overall recommendation | `Project/risk_engine.py`, `app/api/velocity/verify/route.js`, `lib/velocity/result.js`, `lib/platform/overall.js` |
| Browser-local or Firebase persistence | `lib/persistence.js`, `firestore.rules` |

The orchestrator collects module evidence and statuses. The overall assessment uses only completed results, takes the highest observed module risk score, and explains missing or contradictory evidence. The displayed confidence is an average of available module confidence scores with coverage disclosed; null confidence is never replaced with zero. Suspicious results require human review, incomplete or inconclusive results require re-verification, and only five passing results can recommend approval. Scores and rules are prototype heuristics, not calibrated fraud probabilities. A module owns its detection logic and returns a validated result; it does not decide the overall application outcome.

Stage 02 is an `interactive_browser` module registered at the onboarding composition root. It uses the same session/application IDs and generic `saveModuleResult` persistence path as liveness. The UI mounts only one interactive stage at a time, and each stage owns and releases its camera stream. See [DEEPFAKE_MODULE.md](DEEPFAKE_MODULE.md) for model provenance, light-challenge details, scoring, and independent testing.

## Input contract

`createVerificationContext()` creates one `schemaVersion: "1.0"` context per onboarding session with `sessionId`, `applicationId`, optional `applicantId` and `applicantDetails`, evidence references, device/network context, consent, and `createdAt`. IDs are generated, not applicant records. The orchestrator passes only keys listed in a module's `requiredInputs` via `projectContext`. Use secure evidence references rather than copying images, recordings, or documents into the context.

Every result must carry the same `sessionId` and `applicationId`. If a module needs a document, list `evidenceReferences` among its required inputs and validate the reference before fetching it. Null means unavailable, not a fabricated applicant value.

## Output contract

The machine-readable schema is [`schemas/verification-module-result.schema.json`](schemas/verification-module-result.schema.json). `validateModuleResult(result, context, registry)` checks schema version, required fields, score ranges, enums, registered module ID/version, and matching session/application IDs. The orchestrator additionally checks the active execution ID and timestamps, and rejects duplicate or stale results. Do not submit partial results as `completed`.

- `executionStatus`: `pending`, `running`, `completed`, `skipped`, `unavailable`, `error`.
- `verificationStatus`: `passed`, `suspicious`, `failed`, `inconclusive`, `not_applicable`, `not_evaluated`.
- `recommendedAction`: `continue`, `retry`, `recapture`, `additional_verification`, `human_review`.
- `riskScore`: integer 0–100, **higher means more assessed risk**. Use `null` for unavailable or inconclusive risk. Do not convert missing data into high risk.
- `confidenceScore`: integer 0–100, higher means a more reliable assessment. Use `null` if unavailable.
- `signals`: independent measurements with status, explanation, evidence, and nullable scores. Avoid treating correlated signals as independent proof.
- `metadata.executionId`: the ID returned by the orchestrator for this attempt. Include model/policy versions and actual timestamps.
- `moduleSpecificData`: namespaced derived details. The shared consumer should not inspect it to decide whether the module ran successfully.

Scores in this prototype are heuristic, not calibrated probabilities. The liveness adapter retains its original higher-is-stronger liveness score internally and only converts a **passed** assessment to platform risk as `100 - livenessScore`. Inconclusive/reverification results receive `riskScore: null`. The liveness result marks passive screening as unavailable; no anti-spoofing score is fabricated.

## Register a module

Create your implementation in an independent folder (for example `modules/data-consistency/`). Export a descriptor and an async runner. Register a new ID with `registerModule(registry, descriptor, runner)`, or fill a planned placeholder with `implementModule(registry, descriptor, runner)`. The latter preserves the existing liveness module. Wire the registration in the onboarding composition root before constructing `VerificationOrchestrator`; only the composition root and your module need to change.

The descriptor must include `id`, `name`, `description`, `version`, `requiredInputs`, `dependencies`, `executionMode`, `enabled`, and `implemented`. Execution modes are `interactive_browser`, `automated_browser`, and `backend_api`. A noninteractive implemented module must supply a runner. A dependency must have completed before the dependent module starts. Keep unimplemented modules disabled; they remain `unavailable` in the UI and cannot produce a passed result.

### JavaScript example

```js
import { implementModule } from './lib/platform/registry.js';
import { moduleRegistry } from './lib/platform/registry.js';

const descriptor = {
  id: 'data_consistency', name: 'Applicant Data Consistency',
  description: 'Compare supplied fields with trusted extracted fields',
  version: '1.0.0', requiredInputs: ['sessionId', 'applicationId', 'applicantDetails', 'evidenceReferences'],
  dependencies: [], executionMode: 'backend_api'
};

async function run(input, { executionId }) {
  const startedAt = new Date().toISOString();
  const response = await fetch('/api/data-consistency', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input, executionId })
  });
  if (!response.ok) throw new Error(`Module API returned ${response.status}`);
  return response.json(); // Must match the shared schema and these IDs.
}

implementModule(moduleRegistry, descriptor, run);
```

For a fully browser-side automated module, change `executionMode` to `automated_browser` and compute the result in `run`. For an interactive module, call `beginInteractive(id)` when applicant interaction begins, then `complete(id, executionId, result)` when evidence is ready, or `fail`/`cancel` as appropriate. `runSequential([...ids])` waits for interactive completion; `runParallel([...ids])` can execute independent modules together. Neither API runs unavailable placeholders.

### Python API integration

Implement a separate Python/FastAPI service if Python inference is needed. The JavaScript runner sends the projected input and execution ID over HTTPS to a protected endpoint. The API validates input, performs actual inference, and returns the **same JSON result contract**. Do not expose Python service credentials in `NEXT_PUBLIC_` variables. Validate the returned result again in the orchestrator. Keep the Python service independently runnable when Vercel cannot host its model.

### Example output shape

This is an illustrative **shape**, not an actual verification result. Scores remain `null` until the module computes them from evidence.

```json
{
  "schemaVersion": "1.0", "moduleId": "data_consistency", "moduleVersion": "1.0.0",
  "sessionId": "<active session ID>", "applicationId": "<active application ID>",
  "executionStatus": "completed", "verificationStatus": "inconclusive",
  "riskScore": null, "confidenceScore": null,
  "summary": "Required comparison evidence was unavailable.",
  "signals": [{"signalId":"dob_consistency","name":"Date of birth consistency","status":"inconclusive","riskScore":null,"confidenceScore":null,"reason":"Trusted document field was unavailable.","evidence":{}}],
  "riskFlags": [], "recommendedAction": "additional_verification",
  "evidenceReferences": [], "limitations": ["Trusted document field unavailable"], "errors": [],
  "metadata": {"executionId":"<active execution ID>","startedAt":"2026-01-01T00:00:00.000Z","completedAt":"2026-01-01T00:00:01.000Z","durationMs":1000,"modelVersion":null,"policyVersion":"1.0.0"},
  "moduleSpecificData": {}
}
```

Replace IDs and timestamps with actual runtime values. The example is deliberately inconclusive and contains no invented comparison score.

## Session storage, errors, and privacy

`saveModuleResult` stores all module results under one onboarding session. Firebase paths are `verificationSessions/{sessionId}`, `verificationSessions/{sessionId}/moduleResults/{moduleId}`, and `verificationSessions/{sessionId}/auditEvents/{eventId}`. Existing legacy liveness sessions remain untouched. In local development, `onboardingSessions` and the legacy `livenessSessions` are saved in browser localStorage and clearly labeled local. Configure anonymous Firebase Authentication, Firestore, environment variables in `.env.example`, and `firestore.rules` for cloud mode.

Module execution errors affect only that module. A persistence failure is reported separately from verification evidence; it cannot turn an inconclusive module into a pass. Reject malformed, duplicate, mismatched, or stale results, log a diagnostic reason, and allow a new attempt or human review according to policy. Keep secrets server-side. Never persist raw biometric media or identity documents by default; use minimal derived evidence and consented, access-controlled references when a future module needs media.

## Independent testing

Run `npm test` and `npm run build`. Add tests for your module's measured behavior, input projection, schema-valid outputs, unavailable evidence, and API failure. Run your module runner with a synthetic context and verify that the orchestrator accepts only the current execution ID and matching session/application IDs. For Python modules, test the service independently and then exercise its JavaScript runner against the local service. Finally, check the onboarding UI labels execution status and implementation availability separately. With audio verification paused, a live liveness walkthrough requires a camera and applicant, not a microphone. Unit tests alone do not establish anti-spoofing accuracy.
