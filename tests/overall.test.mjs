import test from 'node:test';
import assert from 'node:assert/strict';
import {assessOverall,REQUIRED_MODULES} from '../lib/platform/overall.js';

const registry=new Map(REQUIRED_MODULES.map(id=>[id,{name:id}]));
const result=(verificationStatus='passed',riskScore=12,confidenceScore=70)=>({executionStatus:'completed',verificationStatus,
  recommendedAction:verificationStatus==='suspicious'?'human_review':'continue',summary:`${verificationStatus} evidence`,riskScore,confidenceScore});
const all=()=>Object.fromEntries(REQUIRED_MODULES.map(id=>[id,{executionStatus:'completed',result:result()}]));

test('overall recommendation requires all five actual results',()=>{
  const modules=all();delete modules.velocity_analysis;
  const assessment=assessOverall(modules,registry);
  assert.equal(assessment.decision,'reverification_required');
  assert.equal(assessment.completedCount,4);
  assert.match(assessment.reasons.join(' '),/velocity_analysis/);
});

test('contradictory evidence forces review and missing scores are not zero',()=>{
  const modules=all();modules.data_consistency.result=result('suspicious',null,null);
  modules.data_fabrication.result=result('suspicious',47,70);
  const assessment=assessOverall(modules,registry);
  assert.equal(assessment.decision,'human_review');
  assert.equal(assessment.riskCoverage,4);
  assert.equal(assessment.confidenceCoverage,4);
  assert.equal(assessment.riskScore,47);
});

test('all five passing results can recommend approval',()=>{
  const assessment=assessOverall(all(),registry);
  assert.equal(assessment.decision,'approve');
  assert.equal(assessment.completedCount,5);
});
