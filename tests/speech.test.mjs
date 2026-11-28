import test from 'node:test';
import assert from 'node:assert/strict';
import { makeSpeechPhrase } from '../lib/challenges.js';
import { normalizeSpeech,matchSpeech,bestSpeechMatch,assessSpeechVisual } from '../lib/speech.js';
import { SpeechChallengeRecognition } from '../lib/speech-recognition.js';

const phrase='Three green apples are on the table.';
const critical=['three','green','apples','table'];
test('speech normalization preserves critical meaning while accepting natural variants',()=>{
  assert.equal(normalizeSpeech(' Um, 3 GREEN green apples are on the table! '),'three green apples are on the table');
  assert.equal(matchSpeech(phrase,'3 green apples are on the table',critical).matched,true);
  assert.equal(matchSpeech('Four red birds are sitting on a tree','Four red birds are sitting on the tree',['four','red','birds','tree']).matched,true);
  assert.equal(matchSpeech(phrase,'Five red apples are on the table',critical).matched,false);
  assert.equal(matchSpeech(phrase,'Three green apples are on the shelf',critical).matched,false);
  assert.equal(matchSpeech(phrase,'Three green apples',critical).matched,false);
});
test('challenge phrases are short and carry required tokens',()=>{
  for(let i=0;i<30;i++) {const challenge=makeSpeechPhrase();
    assert.ok(challenge.phrase.split(' ').length>=4 && challenge.phrase.split(' ').length<=7);
    assert.equal(challenge.criticalTokens.length,4);
    assert.equal(matchSpeech(challenge.phrase,challenge.phrase,challenge.criticalTokens).matched,true);
  }
});
test('alternatives may verify, but interim results never complete evidence',()=>{
  const challenge={phrase,criticalTokens:critical};
  assert.equal(bestSpeechMatch(challenge,[{text:'five green apples are on the table',final:true},{text:'three green apples are on the table',final:true}]).matched,true);
  assert.equal(bestSpeechMatch(challenge,[{text:phrase,final:false}]).final,false);
});
test('mouth motion must coincide with speech and missing tracking is distinct',()=>{
  const samples=[1000,1120,1240,1360].map((at,i)=>({at,tracked:true,mouthActive:i>0,action:i===2}));
  assert.deepEqual(assessSpeechVisual(samples,{start:1100,end:1300},true),{status:'verified',overlap:true});
  assert.equal(assessSpeechVisual(samples,{start:5000,end:5500}).status,'unavailable');
  assert.equal(assessSpeechVisual(samples.map(s=>({...s,mouthActive:false})),{start:1100,end:1300}).status,'contradictory');
  assert.equal(assessSpeechVisual(samples.map(s=>({...s,mouthActive:true,openness:0.2})),{start:1100,end:1300}).status,'contradictory');
});
test('a repeated response uses the accepted utterance’s visual window',async()=>{
  const instances=[];
  class FakeRecognition {constructor(){instances.push(this);}start(){this.onstart?.();}abort(){}}
  const updates=[];
  const controller=new SpeechChallengeRecognition({Ctor:FakeRecognition,challengeId:'active',isCurrent:()=>true,onStatus:()=>{},onUpdate:update=>updates.push(update)});
  controller.start();
  const result=text=>Object.assign([{transcript:text,confidence:0.7}],{isFinal:true});
  instances[0].onspeechstart();
  instances[0].onresult({results:[result('five red apples are here')]});
  const firstStart=updates.at(-1).candidates[0].interval.start;
  await new Promise(resolve=>setTimeout(resolve,5));
  instances[0].onspeechstart();
  instances[0].onresult({results:[result('five red apples are here'),result('three green apples are here')]});
  const match=bestSpeechMatch({phrase:'three green apples are here',criticalTokens:['three','green','apples','here']},updates.at(-1).candidates);
  assert.equal(match.matched,true);
  assert.ok(match.interval.start>firstStart);
  controller.stop();
});
test('recognizer combines final segments once, restarts, and discards stale events',async()=>{
  const instances=[];
  class FakeRecognition {
    constructor(){instances.push(this);}
    start(){this.onstart?.();}
    abort(){this.onend?.();}
  }
  let current='one';const updates=[];
  const controller=new SpeechChallengeRecognition({Ctor:FakeRecognition,challengeId:'one',isCurrent:id=>id===current,
    onUpdate:update=>updates.push(update),onStatus:()=>{}});
  controller.start();
  assert.equal(instances[0].lang,'en-IN');assert.equal(instances[0].continuous,true);
  assert.equal(instances[0].interimResults,true);assert.equal(instances[0].maxAlternatives,4);
  const result=(text,isFinal)=>Object.assign([{transcript:text,confidence:0.8}],{isFinal});
  instances[0].onresult({results:[result('three green',true)]});
  instances[0].onresult({results:[result('three green',true),result('apples',false)]});
  assert.equal(updates.at(-1).transcript,'three green apples');
  instances[0].onend();
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(instances.length,2);
  instances[1].onresult({results:[result('apples are here',true)]});
  assert.equal(updates.at(-1).transcript,'three green apples are here');
  const count=updates.length;current='two';
  instances[1].onresult({results:[result('stale text',true)]});
  assert.equal(updates.length,count);
  controller.stop();
});
