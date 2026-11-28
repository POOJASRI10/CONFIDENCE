export function buildVelocityResult({context,executionId,startedAt,report}){
  if(report?.applicationId!==context.applicationId||!report.counts||!report.riskPoints)
    throw new Error('Velocity response does not match the active application');
  const deviceCount=report.counts.sameDevice?.value;
  const networkCount=report.counts.sameIp?.available?report.counts.sameIp.value:null;
  if(!Number.isInteger(deviceCount)||deviceCount<1||networkCount!==null&&(!Number.isInteger(networkCount)||networkCount<1))
    throw new Error('Invalid velocity counts');
  const devicePoints=report.riskPoints.device;
  const networkPoints=report.riskPoints.network;
  if(!Number.isFinite(devicePoints)||!Number.isFinite(networkPoints))throw new Error('Invalid velocity score');
  const suspicious=devicePoints>0||networkPoints>0;
  const status=suspicious?'suspicious':'passed';
  const signal=(id,name,count,points,available)=>({signalId:id,name,status:!available?'unavailable':points>0?'suspicious':'passed',
    riskScore:available?Math.min(100,Math.round(points)):null,confidenceScore:null,
    reason:!available?'Network source was unavailable.':points>0?`${count} applications shared this source within one hour.`:`${count} application${count===1?'':'s'} from this source within one hour.`,
    evidence:{count:available?count:null,windowMs:report.window?.durationMs||3600000}});
  const completedAt=new Date().toISOString();
  return {schemaVersion:'1.0',moduleId:'velocity_analysis',moduleVersion:'1.0.0',sessionId:context.sessionId,
    applicationId:context.applicationId,executionStatus:'completed',verificationStatus:status,
    riskScore:Math.min(100,Math.round(devicePoints+networkPoints)),confidenceScore:null,
    summary:suspicious?report.reasons.join(' '):'No application burst was detected for the observed browser identifier.',
    signals:[signal('device_velocity','Device submission velocity',deviceCount,devicePoints,true),
      signal('network_velocity','Network submission velocity',networkCount,networkPoints,networkCount!==null)],
    riskFlags:[...(devicePoints>0?['DEVICE_APPLICATION_BURST']:[]),...(networkPoints>0?['NETWORK_APPLICATION_BURST']:[])],
    recommendedAction:suspicious?'human_review':'continue',evidenceReferences:[],
    limitations:['Velocity is based on a browser-held identifier and the available server history; it is not a trusted device fingerprint.',
      ...(networkCount===null?['Network source was unavailable, so network velocity was not evaluated.']:[])],errors:[],
    metadata:{executionId,startedAt,completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(startedAt)),modelVersion:null,policyVersion:'project-velocity-1.0.0'},
    moduleSpecificData:{windowMs:report.window?.durationMs||3600000,deviceCount,networkCount,source:'Project/risk_engine.py velocity_signals'}};
}
