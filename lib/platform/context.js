export function createVerificationContext(overrides = {}) {
  return {
    schemaVersion: '1.0', sessionId: overrides.sessionId || crypto.randomUUID(),
    applicationId: overrides.applicationId || crypto.randomUUID(),
    applicantId: overrides.applicantId ?? null,
    applicantDetails: overrides.applicantDetails || { fullName: null, dateOfBirth: null, address: null },
    evidenceReferences: overrides.evidenceReferences || { document: null, selfie: null, video: null },
    deviceContext: overrides.deviceContext || {}, networkContext: overrides.networkContext || {},
    consent: overrides.consent || {}, createdAt: overrides.createdAt || new Date().toISOString()
  };
}

export function projectContext(context, requiredInputs) {
  const input={ schemaVersion: context.schemaVersion };
  for (const key of requiredInputs) {
    if (!(key in context) || context[key] === undefined) throw new Error(`Missing required context input: ${key}`);
    input[key]=context[key];
  }
  return input;
}
