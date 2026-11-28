export const PHOTO_POLICY = Object.freeze({stageMs:900,settleMs:250,baselineMs:1400,transitionMs:360,maxBaselineMs:3000,maxStageMs:1900,minBaselineFrames:4,minColorFrames:4,minRegionPixels:20,minStageSamples:2});
export const LIGHTS = Object.freeze({red:'#aa4943',green:'#4b936c',blue:'#527cb4',white:'#b8b8ad'});
const COLORS=['red','green','blue','white'];
const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]??null;};
const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function createLightChallenge(sessionId,random=crypto) {
  if(!sessionId||typeof random.getRandomValues!=='function'||typeof random.randomUUID!=='function') throw new Error('A session ID and secure random source are required');
  const seed=random.getRandomValues(new Uint8Array(2));
  const source=['red','green','blue',COLORS[seed[0]%3],COLORS[seed[1]%4]];
  let colors;
  for(let attempt=0;attempt<100;attempt++){
    colors=[...source];const bytes=random.getRandomValues(new Uint8Array(5));
    for(let i=colors.length-1;i>0;i--){const j=bytes[i]%(i+1);[colors[i],colors[j]]=[colors[j],colors[i]];}
    if(colors[0]!=='white'&&colors.at(-1)!=='white'&&colors.every((c,i)=>!i||c!==colors[i-1]))break;
  }
  if(colors[0]==='white'||colors.at(-1)==='white'||colors.some((c,i)=>i&&c===colors[i-1]))
    colors=seed[0]%2?['red','white','green','blue','red']:['blue','white','red','green','blue'];
  return {id:random.randomUUID(),sessionId,colors:['white',...colors,'white'],stageMs:PHOTO_POLICY.stageMs};
}

export function faceRegions(points) {
  if(!points||points.length<455) return {};
  const nose=points[1],left=points[454],right=points[234],eyeLeft=points[33],eyeRight=points[263];
  if([nose,left,right,eyeLeft,eyeRight,points[10],points[152]].some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)))return {};
  const span=dist(eyeLeft,eyeRight),mid=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  if(span<0.01)return {};
  // Orient each polygon with the eye line, so the ROI follows head roll.
  const ux=(eyeRight.x-eyeLeft.x)/span,uy=(eyeRight.y-eyeLeft.y)/span;
  const polygon=(center,rx,ry)=>[[-1,-0.5],[-0.5,-1],[0.5,-1],[1,-0.5],[1,0.5],[0.5,1],[-0.5,1],[-1,0.5]].map(([x,y])=>({x:center.x+span*(x*rx*ux-y*ry*uy),y:center.y+span*(x*rx*uy+y*ry*ux)}));
  const region=(center,rx,ry)=>({center,radius:span*rx,polygon:polygon(center,rx,ry)});
  return {
    forehead:region(mid(points[10],nose,0.34),0.11,0.10),
    leftCheek:region(mid(nose,left,0.61),0.105,0.09),
    rightCheek:region(mid(nose,right,0.61),0.105,0.09),
    nose:region(nose,0.065,0.09),
    chin:region(mid(points[152],nose,0.27),0.085,0.075)
  };
}

const insidePolygon=(x,y,polygon)=>{
  let inside=false;
  for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
    const a=polygon[i],b=polygon[j];
    if((a.y>y)!==(b.y>y)&&x<(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x)inside=!inside;
  }
  return inside;
};
const trimmedMean=values=>{const sorted=[...values].sort((a,b)=>a-b),n=Math.floor(sorted.length*0.1);return mean(sorted.slice(n,sorted.length-n));};

export function measureRegions(imageData,points) {
  const {width,height,data}=imageData||{},regions=faceRegions(points),out={};
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||!data||data.length<width*height*4)return out;
  for(const [name,{polygon}] of Object.entries(regions)) {
    const pixels=[[],[],[]];let saturated=0,totalPixels=0,transparent=0;
    const xs=polygon.map(p=>p.x*width),ys=polygon.map(p=>p.y*height);
    for(let y=Math.max(0,Math.floor(Math.min(...ys)));y<Math.min(height,Math.ceil(Math.max(...ys)));y++)
      for(let x=Math.max(0,Math.floor(Math.min(...xs)));x<Math.min(width,Math.ceil(Math.max(...xs)));x++) {
        if(!insidePolygon((x+0.5)/width,(y+0.5)/height,polygon)) continue;
        // Canvas ImageData is RGBA: R, G, B are offsets 0, 1, 2; this browser path does not use OpenCV BGR.
        const i=(y*width+x)*4,rgb=[data[i],data[i+1],data[i+2]];
        totalPixels++;
        if(data[i+3]<250){transparent++;continue;}
        if(Math.max(...rgb)>=250||Math.min(...rgb)<=8){saturated++;continue;}
        rgb.forEach((value,c)=>pixels[c].push(value));
      }
    const count=pixels[0].length;
    if(count<PHOTO_POLICY.minRegionPixels){out[name]={valid:false,pixelCount:count,totalPixels,saturatedFraction:totalPixels?saturated/totalPixels:0,transparentFraction:totalPixels?transparent/totalPixels:0};continue;}
    const rgb=pixels.map(trimmedMean),med=pixels.map(median),brightness=mean(rgb),total=rgb.reduce((a,b)=>a+b,0)||1;
    const variance=mean(pixels[0].map((v,i)=>rgb.reduce((sum,m,c)=>sum+(pixels[c][i]-m)**2,0)/3));
    const saturatedFraction=saturated/totalPixels,transparentFraction=transparent/totalPixels;
    out[name]={valid:brightness>=28&&brightness<=230&&saturatedFraction<0.27&&transparentFraction<0.1,
      pixelCount:count,totalPixels,transparentFraction,meanRgb:rgb.map(x=>Math.round(x*100)/100),medianRgb:med,
      chromaticity:rgb.map(x=>x/total),brightness:Math.round(brightness*100)/100,
      variance:Math.round(variance*100)/100,saturatedFraction:Math.round(saturatedFraction*1000)/1000};
  }
  return out;
}

const pearson=(x,y)=>{
  if(x.length<8)return null;
  const a=mean(x),b=mean(y),cov=x.reduce((sum,v,i)=>sum+(v-a)*(y[i]-b),0);
  const sx=Math.sqrt(x.reduce((sum,v)=>sum+(v-a)**2,0)),sy=Math.sqrt(y.reduce((sum,v)=>sum+(v-b)**2,0));
  return sx>1e-8&&sy>1e-8?cov/(sx*sy):null;
};

export function temporalCorrelation(samples,challenge,regions,minChannels=6) {
  if(!challenge.stages?.length)return {status:'inconclusive',estimatedDelayMs:null,correlation:null,lagSearch:[]};
  const lagSearch=[];
  for(const lag of [0,100,200,300,400]){
    const correlations=[];
    for(const [name,region] of Object.entries(regions)){
      if(!region.baseline)continue;
      for(let channel=0;channel<3;channel++){
        const expected=[],observed=[];
        for(const sample of samples){
          const value=sample.regions?.[name];if(!sample.quality?.ok||!value?.valid||!Number.isFinite(value.chromaticity?.[channel])||!Number.isFinite(sample.at))continue;
          const stage=challenge.stages.findLast(s=>s.startAt<=sample.at-lag);
          if(!stage||sample.at-lag-stage.startAt<PHOTO_POLICY.settleMs||(Number.isFinite(stage.endedAt)&&sample.at-lag>=stage.endedAt))continue;
          expected.push(stage.color===['red','green','blue'][channel]?1:0);
          observed.push(value.chromaticity[channel]-region.baseline[channel]);
        }
        const correlation=pearson(expected,observed);
        if(correlation!==null)correlations.push(correlation);
      }
    }
    lagSearch.push({lagMs:lag,correlation:correlations.length>=minChannels?median(correlations):null,channels:correlations.length});
  }
  const ranked=lagSearch.filter(x=>x.correlation!==null).sort((a,b)=>b.correlation-a.correlation);
  const best=ranked[0];
  return {status:best?.correlation>=0.18?'passed':'inconclusive',estimatedDelayMs:best?.lagMs??null,
    correlation:best?.correlation??null,lagSearch};
}

// Capture feasibility is a quality indicator, not an authenticity score.
export function assessIlluminationFeasibility(samples,challenge,firstColorIndex=1) {
  const color=challenge?.colors?.[firstColorIndex],channel={red:0,green:1,blue:2}[color];
  const result={status:'inconclusive',reason:'The selected stage is not a coloured illumination stage.',color:color??null,stageIndex:firstColorIndex,baselineFrames:0,colorFrames:0,measuredRegions:0,responsiveRegions:0};
  if(!challenge?.id||!Number.isInteger(firstColorIndex)||firstColorIndex<1||channel===undefined||!Array.isArray(samples))return result;
  const valid=samples.filter(s=>s?.challengeId===challenge.id&&s.quality?.ok&&s.faceTracked&&s.settled);
  const baseline=valid.filter(s=>s.stageIndex===0),colored=valid.filter(s=>s.stageIndex===firstColorIndex);
  result.baselineFrames=baseline.length;result.colorFrames=colored.length;
  if(baseline.length<PHOTO_POLICY.minStageSamples||colored.length<PHOTO_POLICY.minStageSamples){result.reason='Insufficient settled baseline or colour frames.';return result;}
  for(const name of ['forehead','leftCheek','rightCheek','nose','chin']){
    const rows=frames=>frames.map(s=>s.regions?.[name]).filter(r=>r?.valid&&Array.isArray(r.chromaticity)&&r.chromaticity.length===3&&r.chromaticity.every(Number.isFinite));
    const neutral=rows(baseline),lit=rows(colored);
    if(neutral.length<PHOTO_POLICY.minStageSamples||lit.length<PHOTO_POLICY.minStageSamples)continue;
    const base=[0,1,2].map(c=>median(neutral.map(r=>r.chromaticity[c])));
    const noise=[0,1,2].map(c=>median(neutral.map(r=>Math.abs(r.chromaticity[c]-base[c]))));
    if(mean(noise)>0.018)continue;
    const delta=[0,1,2].map(c=>median(lit.map(r=>r.chromaticity[c]))-base[c]);
    const contrast=delta[channel]-mean(delta.filter((_,c)=>c!==channel));
    result.measuredRegions++;
    if(contrast>0.006&&contrast/Math.max(0.004,mean(noise)*3)>1)result.responsiveRegions++;
  }
  if(result.responsiveRegions>=2){result.status='measurable';result.reason='The first colour produced a measurable response in multiple facial regions.';}
  else result.reason=result.measuredRegions<2?'Insufficient stable facial-region measurements.':'The first colour response was too weak to measure reliably.';
  return result;
}

export function assessPhotometryFeasibility(samples,challenge) {
  const relevant=samples.filter(s=>s.challengeId===challenge.id);
  const usable=relevant.filter(s=>s.quality?.ok&&s.faceTracked&&s.settled&&Object.values(s.regions||{}).filter(r=>r?.valid).length>=2);
  const baselineFrames=usable.filter(s=>s.stageIndex===0).length;
  const coveredStages=challenge.colors.slice(1,-1).filter((color,i)=>color!=='white'&&usable.filter(s=>s.stageIndex===i+1).length>=PHOTO_POLICY.minStageSamples).length;
  return {status:baselineFrames>=PHOTO_POLICY.minStageSamples&&coveredStages>=3?'feasible':'inconclusive',totalFrames:relevant.length,usableFrames:usable.length,baselineFrames,coveredStages};
}

export function summarizePhotometry(samples,challenge) {
  const valid=samples.filter(s=>s.challengeId===challenge.id&&s.quality?.ok&&s.faceTracked&&s.stageIndex>=0&&s.settled);
  const baseline=valid.filter(s=>s.stageIndex===0),names=['forehead','leftCheek','rightCheek','nose','chin'];
  const baselinePose=baseline.map(s=>s.pose).filter(Boolean);
  if(baselinePose.length>=4){
    const neutralYaw=median(baselinePose.map(p=>p.yaw)),neutralPitch=median(baselinePose.map(p=>p.pitch));
    const movement=median(baselinePose.map(p=>Math.abs(p.yaw-neutralYaw)+Math.abs(p.pitch-neutralPitch)));
    if(movement>0.085)return {status:'inconclusive',spatialStatus:'inconclusive',temporal:{status:'inconclusive',correlation:null,estimatedDelayMs:null,lagSearch:[]},
      validFrames:valid.length,baselineFrames:baseline.length,measuredRegions:0,supportingRegions:0,contradictoryRegions:0,regions:Object.fromEntries(names.map(name=>[name,{status:'unavailable',reason:'Unstable head pose',validFrames:valid.filter(s=>{const r=s.regions?.[name];return r?.valid&&Array.isArray(r.chromaticity)&&r.chromaticity.length===3&&r.chromaticity.every(Number.isFinite);}).length,temporalCorrelation:null,estimatedDelayMs:null,signalToNoise:null,signalQuality:'unavailable',baselineRgb:null,baselineBrightness:null,baselineNoise:null,stages:[],repeatConsistency:[],neutralDrift:null}])),stageSummary:[],repeatConsistency:[],neutralDrift:[],
      reason:'Head movement during neutral calibration prevented a stable reference.'};
  }
  const regions={};let supporting=0,contradictory=0,measured=0;
  for(const name of names){
    const regionFrames=valid.filter(s=>{const r=s.regions?.[name];return r?.valid&&Array.isArray(r.chromaticity)&&r.chromaticity.length===3&&r.chromaticity.every(Number.isFinite);});
    const details={validFrames:regionFrames.length,temporalCorrelation:null,estimatedDelayMs:null,signalToNoise:null,signalQuality:'unavailable',baselineRgb:null,baselineBrightness:null,baselineNoise:null,stages:[],repeatConsistency:[],neutralDrift:null};
    const neutral=baseline.map(s=>s.regions?.[name]).filter(r=>r?.valid&&Array.isArray(r.chromaticity)&&r.chromaticity.length===3&&r.chromaticity.every(Number.isFinite));
    if(neutral.length<PHOTO_POLICY.minStageSamples){regions[name]={...details,status:'unavailable',reason:'Insufficient neutral samples'};continue;}
    const base=[0,1,2].map(c=>median(neutral.map(r=>r.chromaticity[c])));
    const noise=[0,1,2].map(c=>median(neutral.map(r=>Math.abs(r.chromaticity[c]-base[c])))||0);
    const rgbRows=neutral.filter(r=>Array.isArray(r.meanRgb)&&r.meanRgb.length===3&&r.meanRgb.every(Number.isFinite));
    const baselineRgb=rgbRows.length>=PHOTO_POLICY.minStageSamples?[0,1,2].map(c=>median(rgbRows.map(r=>r.meanRgb[c]))):null;
    const rgbMad=baselineRgb?[0,1,2].map(c=>median(rgbRows.map(r=>Math.abs(r.meanRgb[c]-baselineRgb[c])))):null;
    const brightness=neutral.map(r=>r.brightness).filter(Number.isFinite);
    Object.assign(details,{baselineRgb,baselineBrightness:brightness.length>=PHOTO_POLICY.minStageSamples?median(brightness):baselineRgb?mean(baselineRgb):null,baselineNoise:mean(noise)});
    if(mean(noise)>0.018){regions[name]={...details,status:'unavailable',reason:'Neutral colour measurements were unstable',baseline:base,noise,rgbMad,chromaticityMad:noise};continue;}
    const lastIndex=challenge.colors.length-1;
    const finalNeutral=challenge.colors[lastIndex]==='white'?regionFrames.filter(s=>s.stageIndex===lastIndex).map(s=>s.regions[name]):[];
    if(finalNeutral.length>=PHOTO_POLICY.minStageSamples){
      const delta=[0,1,2].map(c=>median(finalNeutral.map(r=>r.chromaticity[c]))-base[c]);
      const magnitude=Math.max(...delta.map(Math.abs)),threshold=Math.max(0.03,mean(noise)*6);
      details.neutralDrift={samples:finalNeutral.length,delta,magnitude,threshold,status:magnitude>threshold?'disagree':'consistent'};
    }
    const stages=[];
    for(let index=1;index<challenge.colors.length-1;index++){
      const rows=valid.filter(s=>s.stageIndex===index).map(s=>s.regions?.[name]).filter(r=>r?.valid&&Array.isArray(r.chromaticity)&&r.chromaticity.length===3&&r.chromaticity.every(Number.isFinite));
      if(rows.length<PHOTO_POLICY.minStageSamples) continue;
      const chroma=[0,1,2].map(c=>median(rows.map(r=>r.chromaticity[c])));
      const delta=chroma.map((v,c)=>v-base[c]);
      const color=challenge.colors[index],channel={red:0,green:1,blue:2}[color];
      if(channel===undefined) continue;
      const contrast=delta[channel]-mean(delta.filter((_,c)=>c!==channel));
      const strength=clamp(contrast/Math.max(0.004,mean(noise)*3),-20,20);
      stages.push({index,color,samples:rows.length,delta:delta.map(v=>+v.toFixed(5)),contrast:+contrast.toFixed(5),strength:+strength.toFixed(2),snr:+strength.toFixed(2)});
    }
    details.repeatConsistency=COLORS.flatMap(color=>{
      const repeated=stages.filter(stage=>stage.color===color);
      if(repeated.length<2)return [];
      const range=Math.max(...repeated.map(stage=>stage.contrast))-Math.min(...repeated.map(stage=>stage.contrast));
      const threshold=Math.max(0.025,mean(noise)*6);
      return [{color,stageIndices:repeated.map(stage=>stage.index),range,threshold,status:range>threshold?'disagree':'consistent'}];
    });
    Object.assign(details,{stages,signalToNoise:median(stages.map(s=>s.snr))});
    if(stages.length<3){regions[name]={...details,status:'unavailable',reason:'Insufficient valid illumination stages',baseline:base,noise,rgbMad,chromaticityMad:noise};continue;}
    const positive=stages.filter(s=>s.contrast>0.006&&s.strength>1).length;
    const negative=stages.filter(s=>s.contrast< -0.012&&s.strength< -2).length;
    measured++;supporting+=positive>=2?1:0;contradictory+=negative>=3?1:0;
    details.signalQuality=positive>=2?'good':'weak';
    regions[name]={...details,status:positive>=2?'responsive':negative>=3?'contradictory':'weak',baseline:base,noise,rgbMad,chromaticityMad:noise,
      medianContrast:median(stages.map(s=>s.contrast))};
  }
  const spatialStatus=measured<2?'inconclusive':supporting>=2?'passed':contradictory>=2?'suspicious':'inconclusive';
  const temporalRegions=Object.fromEntries(Object.entries(regions).filter(([,region])=>region.baseline&&region.baselineNoise<=0.018));
  const temporal=temporalCorrelation(valid,challenge,temporalRegions);
  if(temporal.estimatedDelayMs!==null){
    for(const [name,region] of Object.entries(temporalRegions)){
      const perRegion=temporalCorrelation(valid,challenge,{[name]:region},2);
      const atSharedLag=perRegion.lagSearch.find(entry=>entry.lagMs===temporal.estimatedDelayMs);
      region.temporalCorrelation=atSharedLag?.correlation??null;
      region.estimatedDelayMs=region.temporalCorrelation===null?null:temporal.estimatedDelayMs;
    }
  }
  const repeatConsistency=Object.entries(regions).flatMap(([region,value])=>value.repeatConsistency.map(entry=>({region,...entry})));
  const neutralDrift=Object.entries(regions).flatMap(([region,value])=>value.neutralDrift?[{region,...value.neutralDrift}]:[]);
  const unstableEvidence=repeatConsistency.some(entry=>entry.status==='disagree')||neutralDrift.some(entry=>entry.status==='disagree');
  const status=spatialStatus==='suspicious'?'suspicious':spatialStatus==='passed'&&temporal.status==='passed'&&!unstableEvidence?'passed':'inconclusive';
  return {status,spatialStatus,temporal,feasibility:assessPhotometryFeasibility(samples,challenge),validFrames:valid.length,baselineFrames:baseline.length,measuredRegions:measured,supportingRegions:supporting,contradictoryRegions:contradictory,
    regions,repeatConsistency,neutralDrift,stageSummary:challenge.colors.map((color,index)=>({index,color,validFrames:valid.filter(s=>s.stageIndex===index).length})),
    reason:status==='passed'?'Several facial regions responded to the randomized screen colours.':status==='suspicious'?'Multiple tracked regions showed contrary colour responses; review is needed.':unstableEvidence?'Repeated colours or the final neutral reference disagreed with earlier measurements.':'Lighting response was too weak or incomplete for a reliable conclusion.'};
}
