import test from 'node:test';
import assert from 'node:assert/strict';
import { makeChallenge, normalizeSpeech, speechSimilarity } from '../lib/challenges.js';
import { selectNext, buildAssessment } from '../lib/policy.js';
import { LIVENESS_FEATURES } from '../lib/features.js';

const passed = (type, action='blink') => ({...makeChallenge(type,action,'test'),status:'passed',componentScores:{overall:92}});

test('agent selects based on missing evidence and adapts to non-speech mode',()=>{
  const first=selectNext([],{speechAvailable:true});
  assert.equal(first.type,'facial');
  const facial=passed('facial');
  assert.equal(selectNext([facial],{speechAvailable:true}).type,'physical');
  const physical=passed('physical','nose');
  assert.equal(selectNext([facial,physical],{speechAvailable:true}).decision,'LIVENESS_PASSED');
  assert.equal(selectNext([facial,physical],{speechAvailable:false}).decision,'LIVENESS_PASSED');
  assert.equal(LIVENESS_FEATURES.audioVerification,false);
  assert.throws(()=>makeChallenge('speech',null,'test'),/disabled/);
  assert.throws(()=>makeChallenge('compound','nose','test'),/disabled/);
});

test('repeated failures escalate',()=>{
  const history=['blink','turn_left','turn_right'].map(action=>({...makeChallenge('facial',action,'test'),status:'failed'}));
  assert.equal(selectNext(history,{speechAvailable:false}).decision,'HUMAN_REVIEW_REQUIRED');
});

test('speech comparison normalizes number forms and penalizes wrong words',()=>{
  assert.equal(normalizeSpeech('  3 Green APPLES!  '),'three green apples');
  assert.equal(speechSimilarity('three green apples are near the table','3 green apples are near the table'),100);
  assert.ok(speechSimilarity('three green apples are near the table','six red books are near the window')<80);
});

test('assessment discloses unavailable passive model',()=>{
  const session={id:'test',startedAt:new Date().toISOString(),challenges:[passed('facial'),passed('physical','nose')],actions:[],quality:{ok:true,score:100},speechExpected:false};
  const result=buildAssessment(session,'LIVENESS_PASSED','Required evidence collected','browser-local-development');
  assert.equal(result.signals.passiveLiveness.status,'unavailable');
  assert.equal(result.signals.speechVerification.status,'not_applicable');
  assert.equal(result.signals.audioVisualConsistency.score,null);
  assert.equal(result.evidenceCoverage.requiredSignals,3);
  assert.equal(result.decision,'LIVENESS_PASSED');
  assert.equal(result.evidenceCoverage.evaluatedSignals,3);
});
