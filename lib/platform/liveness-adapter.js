const names = {
  captureQuality:'Capture Quality', activeLiveness:'Facial Movement', physicalInteraction:'Physical Interaction',
  speechVerification:'Speech Phrase', audioVisualConsistency:'Basic Audio-Visual Consistency',
  passiveLiveness:'Passive Anti-Spoofing', identityAnchoredVerification:'Identity-Anchored Evidence'
};
const snake = value => value.replace(/[A-Z]/g,match=>'_'+match.toLowerCase());

export function adaptLivenessResult(context,legacy,executionId) {
  const passed=legacy.decision==='LIVENESS_PASSED';
  const signals=Object.entries(legacy.signals).map(([key,value])=>({
    signalId:snake(key), name:names[key] || key,
    status:value.status==='unavailable'?'unavailable':value.status,
    riskScore:value.status==='passed' && value.score!==null ? 100-value.score : null,
    confidenceScore:null,
    reason:value.reason || (value.status==='passed'?'Measured supporting evidence collected.':`Evidence ${value.status.replaceAll('_',' ')}.`),
    evidence:value.score===null?{}:{heuristicSignalScore:value.score}
  }));
  return {
    schemaVersion:'1.0',moduleId:'liveness',moduleVersion:'1.0.0',
    sessionId:context.sessionId,applicationId:context.applicationId,
    executionStatus:'completed',verificationStatus:passed?'passed':'inconclusive',
    riskScore:passed?Math.max(0,100-legacy.livenessScore):null,
    confidenceScore:legacy.evidenceCoverage.evaluatedSignals>0?legacy.confidenceScore:null,
    summary:legacy.decisionReasons.join(' ') || 'Liveness assessment completed.',
    signals,riskFlags:[],
    recommendedAction:passed?'continue':legacy.decision==='REVERIFICATION_REQUIRED'?'retry':'human_review',
    evidenceReferences:[],limitations:legacy.limitations,errors:[],
    metadata:{executionId,startedAt:legacy.startedAt,completedAt:legacy.completedAt,durationMs:legacy.durationMs,
      modelVersion:'MediaPipe Face/Hand Landmarker task models v1',policyVersion:'liveness-policy-1.0.0'},
    moduleSpecificData:{livenessAssessment:legacy}
  };
}
