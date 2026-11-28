import { MODEL_VERSION } from './model.js';

const signal=(id,name,status,reason,evidence={},risk=null,confidence=null)=>({signalId:id,name,status,riskScore:risk,confidenceScore:confidence,reason,evidence});
const bounded=value=>Math.max(0,Math.min(100,Math.round(value)));

export function buildDeepfakeResult({context,executionId,startedAt,challenge,photometric,passive,consented,captureEvidence=null,actions=[]}) {
  const passiveStatus=passive?.status||'unavailable',photoStatus=consented?(photometric?.status||'inconclusive'):'not_applicable';
  const conflict=passiveStatus==='suspicious'&&photoStatus==='passed';
  const suspicious=passiveStatus==='suspicious'||photoStatus==='suspicious';
  const supporting=passiveStatus==='passed'&&photoStatus==='passed';
  const verificationStatus=suspicious?'suspicious':supporting?'passed':'inconclusive';
  const recommendedAction=suspicious||conflict?'human_review':supporting?'continue':'additional_verification';
  const passiveRisk=passive?.medianManipulatedScore==null?null:bounded(passive.medianManipulatedScore*100);
  // One supporting channel cannot independently establish a low overall risk.
  const riskScore=suspicious?passiveStatus==='suspicious'?passiveRisk:null:supporting?passiveRisk:null;
  const confidenceScore=supporting?bounded(40+Math.min(5,passive.frameCount)*5+Math.min(5,photometric.measuredRegions)*5):
    suspicious&&passiveStatus==='suspicious'?bounded(30+Math.min(5,passive.frameCount)*6):null;
  const signals=[
    signal('passive_deepfake_detection','Passive AI deepfake detection',passiveStatus,
      passive?.reason|| (passiveStatus==='unavailable'?'Pretrained model could not be loaded or evaluated.':'Median of sampled model predictions.'),
      {model:MODEL_VERSION,frameCount:passive?.frameCount||0,medianManipulatedScore:passive?.medianManipulatedScore??null,predictions:passive?.predictions||[]},passiveRisk,null),
    signal('illumination_response','Active illumination response',photoStatus,
      consented?(captureEvidence?.interruption||photometric?.reason||'No sufficient illumination response was measured.'):'Applicant selected the non-illumination alternative.',
      {challengeId:challenge?.id||null,captureMode:captureEvidence?.captureMode||null,feasibility:captureEvidence?.feasibility||null,
        validFrames:photometric?.validFrames||0,supportingRegions:photometric?.supportingRegions||0,measuredRegions:photometric?.measuredRegions||0}),
    signal('spatial_reflection','Spatial reflection consistency',consented?(photometric?.spatialStatus||'inconclusive'):'not_applicable',
      'Independent tracked facial regions were compared without requiring identical intensity.',
      {regions:photometric?.regions||{}}),
    signal('temporal_reflection','Temporal colour response',consented?(photometric?.temporal?.status||'inconclusive'):'not_applicable',
      'Stage-bound colour changes were compared after allowing the screen and camera to settle.',
      {stageSummary:photometric?.stageSummary||[],repeatConsistency:photometric?.repeatConsistency||[],temporal:photometric?.temporal||null})
  ];
  const completedAt=new Date().toISOString();
  return {schemaVersion:'1.0',moduleId:'deepfake',moduleVersion:'1.0.0',sessionId:context.sessionId,applicationId:context.applicationId,
    executionStatus:'completed',verificationStatus,riskScore,confidenceScore,
    summary:verificationStatus==='passed'?'Passive and photometric evidence support authenticity, subject to prototype limits.':
      verificationStatus==='suspicious'?'Possible manipulation indicator requires human review.':'Available evidence cannot establish media authenticity.',
    signals,riskFlags:[...(passiveStatus==='suspicious'?['passive_model_manipulation_indicator']:[]),...(photoStatus==='suspicious'?['contrary_illumination_response']:[])],
    recommendedAction,evidenceReferences:[],
    limitations:['Photometric response thresholds are prototype heuristics and require validation across devices and lighting','Browser camera and challenge timing are not trusted hardware evidence','Screen illumination can affect replay displays and real-time deepfakes',
      'Model outputs are not calibrated fraud probabilities','Lighting and camera auto-exposure can weaken the photometric response',
      'No raw frames or full landmark histories are retained'],errors:[],
    metadata:{executionId,startedAt,completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(startedAt)),
      modelVersion:passiveStatus==='unavailable'?null:MODEL_VERSION,policyVersion:'photometric-policy-0.2.0'},
    moduleSpecificData:{captureEvidence,photometricChallenge:challenge||null,photometricAnalysis:photometric||null,passiveModelAssessment:passive||{status:'unavailable'},agentActions:actions}
  };
}
