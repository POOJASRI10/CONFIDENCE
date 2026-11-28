import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVelocityResult} from '../lib/velocity/result.js';
import {createRegistry,implementModule} from '../lib/platform/registry.js';
import {createVerificationContext} from '../lib/platform/context.js';
import {validateModuleResult} from '../lib/platform/contract.js';

const context=createVerificationContext({sessionId:'session-v',applicationId:'application-v'});
const registry=createRegistry();
implementModule(registry,{id:'velocity_analysis',name:'Velocity Intelligence',description:'Real submission rate',version:'1.0.0',
  requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'backend_api'},async()=>{});
const report={applicationId:'application-v',window:{durationMs:3600000},counts:{sameDevice:{available:true,value:1},
  sameIp:{available:false,value:null}},riskPoints:{device:0,network:0,total:0},reasons:[]};

test('velocity adapter retains measured counts and unavailable network',()=>{
  const result=buildVelocityResult({context,executionId:'attempt-v',startedAt:new Date().toISOString(),report});
  assert.equal(result.verificationStatus,'passed');
  assert.equal(result.riskScore,0);
  assert.equal(result.signals[1].status,'unavailable');
  assert.equal(validateModuleResult(result,context,registry).valid,true);
});

test('device burst escalates without inventing confidence',()=>{
  const burst=structuredClone(report);burst.counts.sameDevice.value=3;burst.riskPoints.device=15;burst.riskPoints.total=15;
  burst.reasons=['3 applications from this device in the last hour'];
  const result=buildVelocityResult({context,executionId:'attempt-v',startedAt:new Date().toISOString(),report:burst});
  assert.equal(result.verificationStatus,'suspicious');
  assert.equal(result.recommendedAction,'human_review');
  assert.equal(result.confidenceScore,null);
  assert.equal(validateModuleResult(result,context,registry).valid,true);
});
