import test from 'node:test';
import assert from 'node:assert/strict';
import {PHOTO_POLICY,createLightChallenge,faceRegions,measureRegions,summarizePhotometry,assessPhotometryFeasibility,assessIlluminationFeasibility,temporalCorrelation} from '../lib/deepfake/photometry.js';
import {interpretPrediction,summarizePredictions} from '../lib/deepfake/model.js';
import {buildDeepfakeResult} from '../lib/deepfake/result.js';
import {createRegistry,implementModule} from '../lib/platform/registry.js';
import {createVerificationContext} from '../lib/platform/context.js';
import {validateModuleResult} from '../lib/platform/contract.js';
import {VerificationOrchestrator} from '../lib/platform/orchestrator.js';
import {initialProgress,observedStage,finalProgress,CHECKS} from '../lib/deepfake/progress.js';

test('light challenges are session-bound, fresh, varied, and never repeat adjacent colours',()=>{
  assert.deepEqual([PHOTO_POLICY.transitionMs,PHOTO_POLICY.maxBaselineMs,PHOTO_POLICY.maxStageMs],[360,3000,1900]);
  const ids=new Set(),sequences=new Set();
  for(let i=0;i<80;i++){
    const c=createLightChallenge('session-test');ids.add(c.id);sequences.add(c.colors.join(','));
    assert.equal(c.sessionId,'session-test');assert.equal(c.colors.length,7);
    assert.ok(['red','green','blue'].every(color=>c.colors.includes(color)));
    assert.ok(['red','green','blue'].some(color=>c.colors.filter(stage=>stage===color).length>=2));
    assert.ok(c.colors.every((color,index)=>index===0||color!==c.colors[index-1]));
  }
  assert.equal(ids.size,80);assert.ok(sequences.size>5);
  const forced={getRandomValues:bytes=>bytes.fill(3),randomUUID:()=> 'fixed-id'};
  const c=createLightChallenge('forced-white-seed',forced);
  assert.equal(c.colors.length,7);
  assert.ok(['red','green','blue'].some(color=>c.colors.filter(stage=>stage===color).length>=2));
  assert.ok(c.colors.every((color,index)=>index===0||color!==c.colors[index-1]));
});

test('facial regions follow landmarks and measure actual pixels',()=>{
  const points=Array.from({length:455},()=>({x:0.5,y:0.5}));
  points[1]={x:0.5,y:0.5};points[10]={x:0.5,y:0.15};points[152]={x:0.5,y:0.85};
  points[33]={x:0.25,y:0.4};points[263]={x:0.75,y:0.4};points[234]={x:0.16,y:0.55};points[454]={x:0.84,y:0.55};
  const regions=faceRegions(points);assert.equal(Object.keys(regions).length,5);
  assert.ok(regions.leftCheek.center.x>0.5);
  const data=new Uint8ClampedArray(160*120*4);
  for(let i=0;i<data.length;i+=4){data[i]=100;data[i+1]=80;data[i+2]=60;data[i+3]=255;}
  const measured=measureRegions({width:160,height:120,data},points);
  assert.ok(Object.values(measured).every(region=>region.valid&&region.pixelCount>=20));
  assert.equal(measured.nose.meanRgb[0],100);
  assert.ok(measured.nose.chromaticity[0]>measured.nose.chromaticity[2]);
  const shifted=points.map(p=>({x:p.x+0.05,y:p.y}));
  assert.ok(faceRegions(shifted).nose.center.x>regions.nose.center.x);
});

function syntheticSamples(challenge,responsive=true){
  const names=['forehead','leftCheek','rightCheek','nose','chin'];
  const stages=challenge.colors.map((color,index)=>({index,color,startAt:1000+index*900,endedAt:1900+index*900}));
  const samples=[];
  for(const stage of stages)for(const offset of [300,450,600,750]){
    const rgb=[1/3,1/3,1/3],channel={red:0,green:1,blue:2}[stage.color];
    if(responsive&&channel!==undefined){rgb[channel]+=0.035;for(let c=0;c<3;c++)if(c!==channel)rgb[c]-=0.0175;}
    samples.push({challengeId:challenge.id,at:stage.startAt+offset,stageIndex:stage.index,settled:true,faceTracked:true,quality:{ok:true},
      regions:Object.fromEntries(names.map(name=>[name,{valid:true,chromaticity:rgb}]))});
  }
  return {samples,challenge:{...challenge,stages}};
}

test('measured stage response passes while constant or missing illumination stays inconclusive',()=>{
  const base=createLightChallenge('session-test');
  const live=syntheticSamples(base,true);
  const positive=summarizePhotometry(live.samples,live.challenge);
  assert.equal(positive.status,'passed');assert.equal(positive.measuredRegions,5);
  assert.ok(positive.temporal.correlation>0.18);
  const constant=syntheticSamples(base,false);
  const weak=summarizePhotometry(constant.samples,constant.challenge);
  assert.equal(weak.status,'inconclusive');assert.equal(weak.temporal.correlation,null);
  assert.equal(summarizePhotometry([],live.challenge).status,'inconclusive');
});

test('dark capture has no valid region measurement and cannot establish a light response',()=>{
  const points=Array.from({length:455},()=>({x:0.5,y:0.5}));
  points[1]={x:0.5,y:0.5};points[10]={x:0.5,y:0.15};points[152]={x:0.5,y:0.85};
  points[33]={x:0.25,y:0.4};points[263]={x:0.75,y:0.4};points[234]={x:0.16,y:0.55};points[454]={x:0.84,y:0.55};
  const data=new Uint8ClampedArray(160*120*4);
  for(let i=0;i<data.length;i+=4){data[i]=10;data[i+1]=10;data[i+2]=10;data[i+3]=255;}
  const regions=measureRegions({width:160,height:120,data},points);
  assert.ok(Object.values(regions).every(region=>region.valid===false));
  const challenge=createLightChallenge('dark-session');
  const {samples,challenge:timed}=syntheticSamples(challenge,true);
  for(const sample of samples)sample.regions=regions;
  assert.equal(summarizePhotometry(samples,timed).status,'inconclusive');
});

test('polygon pixels reject transparency and resist outliers',()=>{
  const points=Array.from({length:455},()=>({x:0.5,y:0.5}));
  Object.assign(points,{1:{x:0.5,y:0.5},10:{x:0.5,y:0.15},152:{x:0.5,y:0.85},33:{x:0.25,y:0.4},263:{x:0.75,y:0.4},234:{x:0.16,y:0.55},454:{x:0.84,y:0.55}});
  const data=new Uint8ClampedArray(160*120*4);
  for(let i=0;i<data.length;i+=4){data[i]=100;data[i+1]=80;data[i+2]=60;data[i+3]=255;}
  assert.equal(faceRegions(points).nose.polygon.length,8);
  for(let x=77;x<81;x++){const i=(60*160+x)*4;data[i]=240;data[i+1]=230;data[i+2]=220;}
  let nose=measureRegions({width:160,height:120,data},points).nose;
  assert.equal(nose.valid,true);assert.equal(nose.meanRgb[0],100);
  for(let y=53;y<67;y++)for(let x=75;x<85;x++)data[(y*160+x)*4+3]=0;
  nose=measureRegions({width:160,height:120,data},points).nose;
  assert.equal(nose.valid,false);assert.ok(nose.transparentFraction>0.1);
});

test('feasibility and calibration report measured evidence',()=>{
  const live=syntheticSamples(createLightChallenge('quality'),true);
  for(const sample of live.samples)for(const value of Object.values(sample.regions))value.meanRgb=[100,90,80];
  const summary=summarizePhotometry(live.samples,live.challenge);
  assert.equal(summary.feasibility.status,'feasible');
  assert.deepEqual(summary.regions.nose.baselineRgb,[100,90,80]);
  assert.deepEqual(summary.regions.nose.rgbMad,[0,0,0]);
  assert.equal(summary.regions.nose.validFrames,live.samples.length);
  assert.equal(summary.regions.nose.baselineBrightness,90);
  assert.equal(summary.regions.nose.baselineNoise,0);
  assert.equal(summary.regions.nose.signalQuality,'good');
  assert.ok(summary.regions.nose.signalToNoise>1);
  assert.ok(summary.regions.nose.temporalCorrelation>0.18);
  assert.ok(Number.isFinite(summary.regions.nose.estimatedDelayMs));
  assert.ok(summary.regions.nose.stages.every(stage=>stage.delta.length===3&&Number.isFinite(stage.contrast)));
  assert.ok(summary.regions.nose.stages.every(stage=>stage.snr===stage.strength));
  assert.equal(assessPhotometryFeasibility([],live.challenge).status,'inconclusive');
  assert.equal(temporalCorrelation(live.samples,{...live.challenge,stages:[]},summary.regions).correlation,null);
  assert.equal(summarizePhotometry(live.samples.filter(s=>s.stageIndex<3),live.challenge).status,'inconclusive');
  const missing=summarizePhotometry([],live.challenge).regions.nose;
  assert.equal(missing.validFrames,0);assert.equal(missing.signalQuality,'unavailable');
  assert.equal(missing.temporalCorrelation,null);assert.equal(missing.baselineBrightness,null);assert.deepEqual(missing.stages,[]);
});

test('delayed responses select a shared global lag for every region',()=>{
  const colors=['white','red','green','blue','red','green','blue','white'];
  const stages=colors.map((color,index)=>({color,startAt:index*900,endedAt:(index+1)*900}));
  const challenge={id:'delay',colors,stages},names=['forehead','leftCheek','rightCheek','nose','chin'],samples=[];
  for(let index=0;index<colors.length;index++)for(let offset=250;offset<900;offset+=50){
    const at=index*900+offset,regions={};
    for(const name of names){
      const lag=name==='chin'?0:400,stage=stages.findLast(s=>s.startAt<=at-lag);
      const channel={red:0,green:1,blue:2}[stage?.color];
      const chromaticity=[0,1,2].map(c=>1/3+(channel===undefined?0:c===channel?0.04:-0.02));
      regions[name]={valid:true,chromaticity};
    }
    samples.push({challengeId:challenge.id,at,stageIndex:index,settled:true,faceTracked:true,quality:{ok:true},regions});
  }
  const summary=summarizePhotometry(samples,challenge);
  assert.equal(summary.temporal.estimatedDelayMs,400);
  assert.ok(summary.temporal.correlation>0.94);
  assert.equal(summary.regions.chin.estimatedDelayMs,400);
  const chinSearch=temporalCorrelation(samples,challenge,{chin:{baseline:[1/3,1/3,1/3]}},2);
  assert.notEqual(chinSearch.estimatedDelayMs,400);
  assert.equal(summary.regions.chin.temporalCorrelation,chinSearch.lagSearch.find(row=>row.lagMs===400).correlation);
});

test('wrong colour, weak signal and unstable calibration do not pass',()=>{
  const challenge={id:'numeric',colors:['white','red','green','blue','red','white']};
  const wrong=syntheticSamples(challenge,true);
  for(const sample of wrong.samples)if(sample.stageIndex>0&&sample.stageIndex<5)
    for(const region of Object.values(sample.regions))region.chromaticity=region.chromaticity.map(v=>2/3-v);
  const contrary=summarizePhotometry(wrong.samples,wrong.challenge);
  assert.equal(contrary.spatialStatus,'suspicious');
  assert.ok(contrary.regions.nose.stages.every(stage=>stage.contrast< -0.012));

  const weak=syntheticSamples(challenge,true);
  for(const sample of weak.samples){
    const baselineOffset=sample.stageIndex===0?((sample.at-1000)%900<500?-0.01:0.01):0;
    for(const region of Object.values(sample.regions))region.chromaticity=sample.stageIndex===0?[1/3+baselineOffset,1/3-baselineOffset,1/3]:region.chromaticity.map(v=>1/3+(v-1/3)*0.1);
  }
  const noisy=summarizePhotometry(weak.samples,weak.challenge);
  assert.equal(noisy.status,'inconclusive');assert.ok(noisy.regions.nose.baselineNoise>0.005);
  assert.ok(noisy.regions.nose.signalToNoise<1);
  for(const sample of weak.samples.filter(s=>s.stageIndex===0))for(const region of Object.values(sample.regions)){
    const sign=(sample.at-1000)%900<500?-1:1;region.chromaticity=[1/3+sign*0.04,1/3-sign*0.04,1/3+sign*0.04];
  }
  const unstable=summarizePhotometry(weak.samples,weak.challenge);
  assert.equal(unstable.regions.nose.status,'unavailable');assert.equal(unstable.temporal.correlation,null);
});

test('near-zero variance and missing frames do not manufacture evidence',()=>{
  const challenge={id:'precision',colors:['white','red','green','blue','red','white']};
  const flat=syntheticSamples(challenge,false);
  for(const [i,sample] of flat.samples.entries())for(const region of Object.values(sample.regions))
    region.chromaticity=[1/3+i*1e-12,1/3-i*1e-12,1/3];
  const summary=summarizePhotometry(flat.samples,flat.challenge);
  assert.equal(summary.temporal.correlation,null);assert.equal(summary.status,'inconclusive');
  assert.ok(summary.regions.nose.stages.every(stage=>Number.isFinite(stage.snr)&&Math.abs(stage.snr)<=20));
  const missing=flat.samples.filter(s=>s.stageIndex===0||s.stageIndex===1&&(s.at-1000)%900===300);
  const incomplete=summarizePhotometry(missing,flat.challenge);
  assert.equal(incomplete.status,'inconclusive');assert.equal(incomplete.temporal.estimatedDelayMs,null);
  assert.equal(incomplete.regions.nose.stages.length,0);
});

test('repeat agreement compares stages within each region and neutral drift gates a pass',()=>{
  const challenge={id:'repeat',colors:['white','red','green','blue','red','white']};
  const live=syntheticSamples(challenge,true);
  // A consistent but smaller response in one region must not be compared with other regions.
  for(const sample of live.samples)if(sample.stageIndex===1||sample.stageIndex===4){
    const r=sample.regions.nose;r.chromaticity=r.chromaticity.map(v=>1/3+(v-1/3)*0.4);
  }
  const consistent=summarizePhotometry(live.samples,live.challenge);
  assert.equal(consistent.status,'passed');
  assert.equal(consistent.regions.nose.repeatConsistency[0].range,0);
  assert.equal(consistent.repeatConsistency.length,5);
  assert.ok(consistent.repeatConsistency.every(entry=>entry.color==='red'&&entry.stageIndices.join(',')==='1,4'));
  assert.equal(consistent.regions.nose.neutralDrift.status,'consistent');
  for(const sample of live.samples.filter(s=>s.stageIndex===4))sample.regions.forehead.chromaticity=[1/3,1/3,1/3];
  const repeated=summarizePhotometry(live.samples,live.challenge);
  assert.equal(repeated.spatialStatus,'passed');assert.equal(repeated.temporal.status,'passed');
  assert.equal(repeated.status,'inconclusive');
  assert.equal(repeated.regions.forehead.repeatConsistency[0].status,'disagree');
  assert.ok(repeated.regions.forehead.repeatConsistency[0].range>0.05);

  const drift=syntheticSamples(challenge,true);
  for(const sample of drift.samples.filter(s=>s.stageIndex===5))
    sample.regions.nose.chromaticity=[1/3+0.04,1/3-0.02,1/3-0.02];
  const drifted=summarizePhotometry(drift.samples,drift.challenge);
  assert.equal(drifted.spatialStatus,'passed');assert.equal(drifted.temporal.status,'passed');
  assert.equal(drifted.status,'inconclusive');
  assert.equal(drifted.regions.nose.neutralDrift.status,'disagree');
  assert.ok(Math.abs(drifted.regions.nose.neutralDrift.delta[0]-0.04)<1e-9);
  assert.ok(drifted.neutralDrift.some(entry=>entry.region==='nose'&&entry.status==='disagree'));
  const missing=summarizePhotometry(drift.samples.filter(s=>s.stageIndex!==5),drift.challenge);
  assert.equal(missing.regions.nose.neutralDrift,null);
});

test('first colour feasibility requires stable baseline and response in multiple regions',()=>{
  const challenge={id:'first-color',colors:['white','red','green','blue','white']};
  const live=syntheticSamples(challenge,true),early=live.samples.filter(s=>s.stageIndex<=1);
  const measurable=assessIlluminationFeasibility(early,live.challenge);
  assert.equal(measurable.status,'measurable');assert.equal(measurable.responsiveRegions,5);assert.ok(measurable.reason);
  assert.equal(assessIlluminationFeasibility(syntheticSamples(challenge,false).samples,challenge).status,'inconclusive');
  assert.equal(assessIlluminationFeasibility(early.filter(s=>s.stageIndex===1),challenge).status,'inconclusive');
  assert.equal(assessIlluminationFeasibility(early.map(s=>({...s,challengeId:'other'})),challenge).status,'inconclusive');
  assert.equal(assessIlluminationFeasibility(live.samples,challenge,2).status,'measurable');
  assert.equal(assessIlluminationFeasibility(live.samples,challenge,4).status,'inconclusive');
  const oneRegion=early.map(s=>({...s,regions:{nose:s.regions.nose}}));
  assert.equal(assessIlluminationFeasibility(oneRegion,challenge).status,'inconclusive');
});

test('documented model labels are required and predictions aggregate by median',()=>{
  const p=interpretPrediction([{label:'Deepfake',score:0.8},{label:'Realism',score:0.2}]);
  assert.equal(p.manipulatedScore,0.8);
  assert.throws(()=>interpretPrediction([{label:'cat',score:0.9}]));
  assert.equal(summarizePredictions([p,p,p]).status,'suspicious');
});

test('deepfake result validates shared schema and preserves contradictory evidence',()=>{
  const registry=createRegistry();
  implementModule(registry,{id:'deepfake',name:'Photometric Deepfake Defense',description:'Measured media evidence',version:'1.0.0',
    requiredInputs:['sessionId','applicationId','consent'],dependencies:[],executionMode:'interactive_browser'});
  const context=createVerificationContext(),startedAt=new Date(Date.now()-1000).toISOString();
  const result=buildDeepfakeResult({context,executionId:'execution-1',startedAt,consented:true,challenge:createLightChallenge(context.sessionId),
    photometric:{status:'passed',spatialStatus:'passed',temporal:{status:'passed',correlation:0.6},validFrames:25,measuredRegions:4,supportingRegions:4},
    passive:{status:'suspicious',frameCount:5,medianManipulatedScore:0.9,predictions:[]}});
  assert.equal(result.verificationStatus,'suspicious');assert.equal(result.recommendedAction,'human_review');
  assert.equal(validateModuleResult(result,context,registry).valid,true);
  const unavailable=buildDeepfakeResult({context,executionId:'execution-2',startedAt,consented:false,passive:{status:'unavailable',frameCount:0,predictions:[]}});
  assert.equal(unavailable.riskScore,null);assert.equal(unavailable.signals[1].status,'not_applicable');
  assert.equal(validateModuleResult(unavailable,context,registry).valid,true);
  const live=syntheticSamples(createLightChallenge(context.sessionId),true);
  const supporting=buildDeepfakeResult({context,executionId:'execution-3',startedAt,consented:true,challenge:live.challenge,
    photometric:summarizePhotometry(live.samples,live.challenge),
    passive:{status:'passed',frameCount:5,medianManipulatedScore:0.1,predictions:[]}});
  assert.equal(supporting.verificationStatus,'passed');
  assert.equal(supporting.recommendedAction,'continue');
  assert.equal(validateModuleResult(supporting,context,registry).valid,true);
  const weak=syntheticSamples(createLightChallenge(context.sessionId),false);
  const incomplete=buildDeepfakeResult({context,executionId:'execution-4',startedAt,consented:true,challenge:weak.challenge,
    photometric:summarizePhotometry(weak.samples,weak.challenge),
    passive:{status:'passed',frameCount:5,medianManipulatedScore:0.1,predictions:[]}});
  assert.equal(incomplete.verificationStatus,'inconclusive');
  assert.equal(incomplete.riskScore,null);
});

test('orchestrator accepts one deepfake result and persists it under the active session',async()=>{
  const registry=createRegistry();
  implementModule(registry,{id:'deepfake',name:'Photometric Deepfake Defense',description:'Measured media evidence',version:'1.0.0',
    requiredInputs:['sessionId','applicationId','consent'],dependencies:[],executionMode:'interactive_browser'});
  assert.equal([...registry.keys()][1],'deepfake');
  const context=createVerificationContext(),saved=[];
  const orchestrator=new VerificationOrchestrator(context,registry,{persist:async(c,r)=>saved.push({sessionId:c.sessionId,moduleId:r.moduleId})});
  const {executionId}=orchestrator.beginInteractive('deepfake');
  const result=buildDeepfakeResult({context,executionId,startedAt:new Date().toISOString(),consented:false,
    passive:{status:'unavailable',frameCount:0,predictions:[]}});
  await orchestrator.complete('deepfake',executionId,result);
  assert.deepEqual(saved,[{sessionId:context.sessionId,moduleId:'deepfake'}]);
  assert.equal(orchestrator.snapshot().modules.deepfake.executionStatus,'completed');
  await assert.rejects(()=>orchestrator.complete('deepfake',executionId,result),/Stale or duplicate/);
});

test('progress reflects observed frames and incomplete or contradictory evidence',()=>{
  const challenge=createLightChallenge('progress-session');
  const good={challengeId:challenge.id,stageIndex:0,settled:true,faceTracked:true,quality:{ok:true},
    regions:{forehead:{valid:true},leftCheek:{valid:true}}};
  const lost={...good,faceTracked:false};
  assert.deepEqual(observedStage([good,lost,{...good}],0,challenge.id),{validFrames:2,measuredRegions:2});
  assert.equal(observedStage([{...good,challengeId:'old'}],0,challenge.id).validFrames,0);
  const progress=initialProgress();
  assert.equal(Object.keys(progress).length,CHECKS.length);
  const result={verificationStatus:'suspicious',summary:'Review needed'};
  const final=finalProgress(progress,{result,consented:true,faceSeen:true,qualitySeen:false,baselineRegions:2,measuredColorStages:3,
    photometric:{baselineFrames:2,validFrames:12,measuredRegions:3,supportingRegions:0,contradictoryRegions:2,
      spatialStatus:'suspicious',temporal:{status:'inconclusive',correlation:null},
      stageSummary:[{index:0,validFrames:2},{index:1,validFrames:3},{index:2,validFrames:3},{index:3,validFrames:3},{index:4,validFrames:0},{index:5,validFrames:0},{index:6,validFrames:2}]},
    passive:{status:'unavailable',reason:'Model unavailable'}});
  assert.equal(final.face.status,'completed');
  assert.equal(final.quality.status,'inconclusive');
  assert.equal(final.illumination.status,'completed');
  assert.equal(final.spatial.status,'suspicious');
  assert.equal(final.passive.status,'unavailable');
  assert.equal(final.assessment.status,'suspicious');
  assert.equal(progress.assessment.status,'pending');
  const alternate=finalProgress(progress,{result:{verificationStatus:'inconclusive',summary:'Incomplete'},
    consented:false,passive:{status:'unavailable'}});
  assert.equal(alternate.illumination.status,'unavailable');
  assert.equal(alternate.temporal.status,'unavailable');
});

test('cancel and retry use fresh executions; delayed persistence cannot duplicate a result',async()=>{
  const registry=createRegistry();
  implementModule(registry,{id:'deepfake',name:'Photometric Deepfake Defense',description:'Measured media evidence',version:'1.0.0',
    requiredInputs:['sessionId','applicationId','consent'],dependencies:[],executionMode:'interactive_browser'});
  const context=createVerificationContext(),saved=[];
  let release;
  const blocked=new Promise(resolve=>{release=resolve});
  const orchestrator=new VerificationOrchestrator(context,registry,{persist:async(_context,result)=>{
    saved.push(result.metadata.executionId);
    if(saved.length===1)await blocked;
  }});
  const cancelled=orchestrator.beginInteractive('deepfake').executionId;
  assert.equal(orchestrator.cancel('deepfake',cancelled),true);
  assert.equal(saved.length,0);
  const first=orchestrator.beginInteractive('deepfake').executionId;
  const makeResult=executionId=>buildDeepfakeResult({context,executionId,startedAt:new Date().toISOString(),
    consented:false,passive:{status:'unavailable',frameCount:0,predictions:[]}});
  const firstResult=makeResult(first);
  const pending=orchestrator.complete('deepfake',first,firstResult);
  assert.equal(orchestrator.snapshot().modules.deepfake.executionStatus,'completed');
  assert.deepEqual(saved,[first]);
  release();await pending;
  await assert.rejects(()=>orchestrator.complete('deepfake',first,firstResult),/Stale or duplicate/);
  const retry=orchestrator.beginInteractive('deepfake').executionId;
  assert.notEqual(retry,first);
  await orchestrator.complete('deepfake',retry,makeResult(retry));
  assert.deepEqual(saved,[first,retry]);
});
