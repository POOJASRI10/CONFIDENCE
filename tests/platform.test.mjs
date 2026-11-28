import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerificationContext } from '../lib/platform/context.js';
import { createRegistry, registerModule, implementModule } from '../lib/platform/registry.js';
import { VerificationOrchestrator } from '../lib/platform/orchestrator.js';
import { adaptLivenessResult } from '../lib/platform/liveness-adapter.js';
import { validateModuleResult } from '../lib/platform/contract.js';
import { buildAssessment } from '../lib/policy.js';
import { makeChallenge } from '../lib/challenges.js';
import { assessChallengeProgress } from '../lib/challenge-progress.js';

function legacyResult(context) {
  const facial={...makeChallenge('facial','blink','test'),status:'passed',componentScores:{overall:92}};
  const physical={...makeChallenge('physical','nose','test'),status:'passed',componentScores:{overall:90}};
  return buildAssessment({id:context.sessionId,startedAt:new Date().toISOString(),challenges:[facial,physical],actions:[],quality:{ok:true,score:95},speechExpected:false},'LIVENESS_PASSED','Live actions verified','browser-local-development');
}

test('registry keeps unimplemented modules unavailable and accepts independent modules',()=>{
  const registry=createRegistry();
  assert.equal(registry.get('deepfake').implemented,false);
  registerModule(registry,{id:'teammate_example',name:'Example',description:'Independent module',version:'1.0.0',requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'backend_api',enabled:true,implemented:true},async()=>{});
  assert.equal(registry.get('teammate_example').executionMode,'backend_api');
  implementModule(registry,{id:'data_consistency',name:'Data Consistency',description:'Independent comparison',version:'1.0.0',requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'backend_api'},async()=>{});
  assert.equal(registry.get('data_consistency').implemented,true);
});

test('orchestrator validates result, persists it and rejects stale or duplicate submissions',async()=>{
  const context=createVerificationContext();
  const saved=[];
  const orchestrator=new VerificationOrchestrator(context,createRegistry(),{persist:async(_,result)=>saved.push(result)});
  const {executionId}=orchestrator.beginInteractive('liveness');
  const result=adaptLivenessResult(context,legacyResult(context),executionId);
  assert.equal(validateModuleResult(result,context,createRegistry()).valid,true);
  await orchestrator.complete('liveness',executionId,result);
  assert.equal(orchestrator.snapshot().modules.liveness.executionStatus,'completed');
  assert.equal(saved.length,1);
  await assert.rejects(orchestrator.complete('liveness',executionId,result),/Stale or duplicate/);
  assert.equal(orchestrator.snapshot().modules.deepfake.executionStatus,'unavailable');
});

test('contract rejects mismatched IDs, unsupported statuses and missing-risk inflation',()=>{
  const context=createVerificationContext();
  const registry=createRegistry();
  const valid=adaptLivenessResult(context,legacyResult(context),'attempt-1');
  assert.equal(validateModuleResult({...valid,sessionId:'another'},context,registry).valid,false);
  assert.equal(validateModuleResult({...valid,verificationStatus:'invented'},context,registry).valid,false);
  assert.equal(validateModuleResult({...valid,verificationStatus:'inconclusive',riskScore:85},context,registry).valid,false);
});

test('event-driven challenge completion requires all compound components',()=>{
  const challenge={type:'compound',action:'nose',phrase:'three green apples are here',criticalTokens:['three','green','apples','here']};
  const observed={actionPassed:true,action:true,trackedFrames:8,handDetected:true,targetRegionDetected:true};
  const spoken={candidates:[{text:challenge.phrase,final:true}],status:'recognized',visualStatus:'verified',visualOverlap:false};
  assert.equal(assessChallengeProgress(challenge,observed,spoken,{ok:true}).ready,false);
  assert.equal(assessChallengeProgress(challenge,observed,{...spoken,visualOverlap:true},{ok:true}).ready,true);
  assert.equal(assessChallengeProgress(challenge,observed,{...spoken,visualOverlap:true,candidates:[{text:'different words',final:true}]},{ok:true}).ready,false);
});

test('sequential orchestration waits for interactive applicant completion',async()=>{
  const context=createVerificationContext();
  const orchestrator=new VerificationOrchestrator(context,createRegistry());
  const pending=orchestrator.runSequential(['liveness']);
  const token=orchestrator.snapshot().modules.liveness.executionId;
  assert.equal(orchestrator.snapshot().modules.liveness.executionStatus,'running');
  await orchestrator.complete('liveness',token,adaptLivenessResult(context,legacyResult(context),token));
  const [result]=await pending;
  assert.equal(result.verificationStatus,'passed');
});

test('parallel module failure does not erase another module result',async()=>{
  const context=createVerificationContext();
  const registry=createRegistry();
  const descriptor=id=>({id,name:id,description:'Test runner',version:'1.0.0',requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'backend_api',enabled:true,implemented:true});
  registerModule(registry,descriptor('good_module'),async(input,{executionId})=>{
    const now=new Date().toISOString();
    return {schemaVersion:'1.0',moduleId:'good_module',moduleVersion:'1.0.0',sessionId:input.sessionId,applicationId:input.applicationId,
      executionStatus:'completed',verificationStatus:'inconclusive',riskScore:null,confidenceScore:null,summary:'Input evidence unavailable',signals:[],riskFlags:[],recommendedAction:'additional_verification',evidenceReferences:[],limitations:[],errors:[],
      metadata:{executionId,startedAt:now,completedAt:now,durationMs:0,modelVersion:null,policyVersion:null},moduleSpecificData:{}};
  });
  registerModule(registry,descriptor('broken_module'),async()=>{throw new Error('Service unavailable')});
  const orchestrator=new VerificationOrchestrator(context,registry);
  const outcomes=await orchestrator.runParallel(['good_module','broken_module']);
  assert.equal(outcomes[0].moduleId,'good_module');
  assert.equal(outcomes[1],null);
  assert.equal(orchestrator.snapshot().modules.good_module.executionStatus,'completed');
  assert.equal(orchestrator.snapshot().modules.broken_module.executionStatus,'error');
});
