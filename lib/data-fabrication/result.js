const safeScore=value=>Number.isFinite(value)?Math.max(0,Math.min(100,Math.round(value))):null;

export function buildFabricationResult({context,executionId,startedAt,report,documentHash}){
  if(!Array.isArray(report?.findings)||!Array.isArray(report?.signals)||!documentHash)
    throw new Error('Invalid document forensics evidence');
  const material=report.signals.some(signal=>signal.points>0&&['strong','medium'].includes(signal.strength)&&signal.id!=='upload_no_camera')||
    report.findings.some(field=>field.verdict==='edited');
  const measured=report.findings.some(field=>field.verdict==='clean');
  const status=material?'suspicious':measured?'passed':'inconclusive';
  const completedAt=new Date().toISOString();
  const signals=report.signals.map(signal=>({signalId:`image_${signal.id}`.replace(/[^a-z0-9_]/g,'_'),
    name:signal.field?`${signal.field.replaceAll('_',' ')} image indicator`:'Document image indicator',
    status:signal.points>0&&signal.id!=='upload_no_camera'?'suspicious':signal.points>0?'inconclusive':'passed',
    riskScore:signal.points>0?safeScore(signal.points):0,confidenceScore:null,
    reason:signal.description||'Image check completed.',evidence:{field:signal.field||null,strength:signal.strength}}));
  return {schemaVersion:'1.0',moduleId:'data_fabrication',moduleVersion:'1.0.0',sessionId:context.sessionId,
    applicationId:context.applicationId,executionStatus:'completed',verificationStatus:status,
    riskScore:status==='inconclusive'?null:safeScore(report.score),confidenceScore:null,
    summary:status==='suspicious'?'Document image indicators require human review.':status==='passed'? 'No material image editing indicators were detected in the examined fields.':'Image evidence was insufficient for a fabrication assessment.',
    signals,riskFlags:material?['DOCUMENT_IMAGE_ANOMALY']:[],recommendedAction:material?'human_review':measured?'continue':'recapture',
    evidenceReferences:[`sha256:${documentHash}`],
    limitations:[...(report.limitations||[]),'The image rules were calibrated on synthetic cards and do not establish document authenticity.'],errors:[],
    metadata:{executionId,startedAt,completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(startedAt)),modelVersion:null,policyVersion:'confidence-forensics-1.0.0'},
    moduleSpecificData:{findings:report.findings.map(field=>({field:field.field,verdict:field.verdict,
      indicators:field.indicators||[],maxFlat:field.max_flat??null,ela:field.ela??null})),source:'CONFIDENCE forensics'}};
}
