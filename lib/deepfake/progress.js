export const CHECKS=Object.freeze([
  ['camera','Camera initialization'],
  ['face','Face detection'],
  ['quality','Capture quality assessment'],
  ['calibration','Neutral illumination calibration'],
  ['illumination','Randomized illumination challenge'],
  ['regions','Multi-region facial reflection analysis'],
  ['temporal','Temporal colour response analysis'],
  ['spatial','Spatial reflection consistency analysis'],
  ['passive','Passive AI deepfake detection'],
  ['assessment','Final evidence assessment']
]);

export const REGIONS=Object.freeze([
  ['forehead','Forehead'],['leftCheek','Left cheek'],['rightCheek','Right cheek'],['nose','Nose'],['chin','Chin']
]);

export function initialProgress(){
  return Object.fromEntries(CHECKS.map(([key])=>[key,{status:'pending',detail:''}]));
}

export function observedStage(samples,index,challengeId){
  const rows=samples.filter(sample=>sample.challengeId===challengeId&&sample.stageIndex===index&&sample.settled&&sample.faceTracked&&sample.quality?.ok);
  return {validFrames:rows.filter(row=>Object.values(row.regions||{}).some(region=>region.valid)).length,
    measuredRegions:REGIONS.filter(([key])=>rows.filter(row=>row.regions?.[key]?.valid).length>=2).length};
}

export function finalProgress(progress,{photometric,passive,consented,result,faceSeen=false,qualitySeen=false,baselineRegions=0,measuredColorStages=0}){
  const next={...progress};
  next.face=progress.face.status==='failed'?progress.face:{status:faceSeen?'completed':'inconclusive',detail:faceSeen?'Face tracked in camera frames':'No suitable face was tracked'};
  next.quality={status:qualitySeen?'completed':'inconclusive',detail:qualitySeen?'Suitable facial frames observed':'Capture quality was insufficient'};
  if(consented){
    next.calibration={status:baselineRegions>=2?'completed':'inconclusive',detail:baselineRegions>=2?'Neutral reference collected':'Neutral reference insufficient'};
    next.illumination={status:measuredColorStages>=3?'completed':'inconclusive',detail:measuredColorStages+' colour stages measured; response validation follows separately'};
    next.regions={status:photometric?.measuredRegions>=2?'completed':'inconclusive',detail:(photometric?.measuredRegions||0)+' regions measured'};
    next.temporal={status:photometric?.temporal?.status==='passed'?'completed':photometric?.temporal?.status||'inconclusive',detail:photometric?.temporal?.correlation==null?'Correlation unavailable':'Correlation '+photometric.temporal.correlation.toFixed(3)};
    next.spatial={status:photometric?.spatialStatus==='passed'?'completed':photometric?.spatialStatus||'inconclusive',detail:(photometric?.supportingRegions||0)+' responsive regions; '+(photometric?.contradictoryRegions||0)+' contrary'};
  }else for(const key of ['calibration','illumination','regions','temporal','spatial'])
    next[key]={status:'unavailable',detail:'Not requested: non-illumination alternative'};
  next.passive={status:passive?.status==='passed'?'completed':passive?.status||'unavailable',detail:passive?.reason||'No suitable frames or model output'};
  next.assessment={status:result.verificationStatus==='passed'?'completed':result.verificationStatus,detail:result.summary};
  return next;
}
