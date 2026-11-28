import test from 'node:test';
import assert from 'node:assert/strict';
import { NeutralCalibrator, ChallengeObserver, estimateHeadPose, handTarget } from '../lib/gestures.js';
import { FACIAL, PHYSICAL } from '../lib/challenges.js';

const baseline={eye:0.30,mouth:0.04,jaw:0.02,yaw:0,pitch:0.40,roll:0,size:0.60,
  smileLeft:0.05,smileRight:0.05,smileGeometry:0,brow:0.05,browHeight:0.14};
const face=(changes={})=>({eyeOpen:baseline.eye,mouthOpen:baseline.mouth,jawOpen:baseline.jaw,
  yaw:baseline.yaw,pitch:baseline.pitch,roll:baseline.roll,blink:0.03,box:{width:baseline.size},
  smileLeft:baseline.smileLeft,smileRight:baseline.smileRight,smileGeometry:baseline.smileGeometry,
  brow:baseline.brow,browHeight:baseline.browHeight,points:targetPoints(),...changes});
function targetPoints(){const points=Array.from({length:455},()=>({x:0.5,y:0.5}));
  points[454]={x:0.8,y:0.5};points[234]={x:0.2,y:0.5};points[1]={x:0.5,y:0.5};points[152]={x:0.5,y:0.76};
  points[33]={x:0.3,y:0.3};points[263]={x:0.7,y:0.3};return points;}
const frame=(f=face(),hand=null)=>({face:f,faceCount:1,hands:hand?[Object.assign(Array(21).fill({x:0,y:0}),{8:hand})]:[],quality:{ok:true,trackable:true}});

test('neutral calibration waits for a stable personal baseline',()=>{
  const calibrator=new NeutralCalibrator();let result;
  for(let i=0;i<10;i++) result=calibrator.update(frame(face({eyeOpen:0.18,mouthOpen:0.07})),1000+i*150);
  assert.equal(result.ready,true);
  assert.equal(result.baseline.eye,0.18);
  assert.equal(result.baseline.mouth,0.07);
  const moving=new NeutralCalibrator();
  for(let i=0;i<10;i++) result=moving.update(frame(face({yaw:i%2?0.18:-0.18})),1000+i*150);
  assert.equal(result.ready,false);
});
test('head pose proxy is translation invariant and uses raw camera direction',()=>{
  const points=targetPoints();points[1]={x:0.56,y:0.50};
  const pose=estimateHeadPose(points,0.6);
  const shifted=points.map(p=>({x:p.x+0.1,y:p.y+0.1}));
  assert.ok(pose.yaw>0);
  assert.ok(Math.abs(estimateHeadPose(shifted,0.6).yaw-pose.yaw)<1e-9);
});
test('a blink requires open, closed, and reopened eyes; double blink needs two cycles',()=>{
  const one=new ChallengeObserver({type:'facial',action:'blink'},baseline);
  one.update(frame(),1000);one.update(frame(face({eyeOpen:0.08,blink:0.9})),1120);
  assert.equal(one.snapshot().actionPassed,false);
  one.update(frame(),1240);assert.equal(one.snapshot().actionPassed,true);
  const two=new ChallengeObserver({type:'facial',action:'blink_twice'},baseline);
  two.update(frame(),1000);two.update(frame(face({eyeOpen:0.08,blink:0.9})),1120);two.update(frame(),1240);
  assert.equal(two.snapshot().actionPassed,false);
  two.update(frame(face({eyeOpen:0.08,blink:0.9})),1380);two.update(frame(),1500);
  assert.equal(two.snapshot().actionPassed,true);
  const held=new ChallengeObserver({type:'facial',action:'blink'},baseline);
  held.update(frame(),1000);held.update(frame(face({eyeOpen:0.08,blink:0.9})),1120);
  held.update(frame(face({eyeOpen:0.08,blink:0.9})),1900);held.update(frame(),2020);
  assert.equal(held.snapshot().actionPassed,false);
});
test('head movement must begin neutral, follow the requested direction, and persist',()=>{
  const turn=new ChallengeObserver({type:'facial',action:'turn_left'},baseline);
  for(const at of [1000,1120,1240,1360,1480]) turn.update(frame(face({yaw:-0.22})),at);
  assert.equal(turn.snapshot().actionPassed,false);
  turn.update(frame(),1600);turn.update(frame(),1760);
  for(const at of [1880,2000,2120,2240,2360,2480]) turn.update(frame(face({yaw:0.22})),at);
  assert.equal(turn.snapshot().actionPassed,true);
});
test('expression changes are relative to the calibrated face',()=>{
  const smile=new ChallengeObserver({type:'facial',action:'smile'},baseline);
  smile.update(frame(),1000);smile.update(frame(),1160);
  for(const at of [1300,1440,1580,1720,1860]) smile.update(frame(face({smileLeft:0.38,smileRight:0.39})),at);
  assert.equal(smile.snapshot().actionPassed,true);
  const brow=new ChallengeObserver({type:'facial',action:'raise_eyebrows'},baseline);
  brow.update(frame(),1000);brow.update(frame(),1160);
  for(const at of [1300,1440,1580,1720,1860]) brow.update(frame(face({brow:0.40,browHeight:0.19})),at);
  assert.equal(brow.snapshot().actionPassed,true);
  const mouth=new ChallengeObserver({type:'facial',action:'open_mouth'},baseline);
  mouth.update(frame(),1000);mouth.update(frame(),1160);
  for(const at of [1300,1440,1580,1720,1860]) mouth.update(frame(face({mouthOpen:0.24,jawOpen:0.42})),at);
  assert.equal(mouth.snapshot().actionPassed,true);
});
test('vertical head movement is directional and a neutral face never completes a gesture',()=>{
  const up=new ChallengeObserver({type:'facial',action:'look_up'},baseline);
  for(const at of [1000,1160,1300,1440,1580,1720,1860]) up.update(frame(),at);
  assert.equal(up.snapshot().actionPassed,false);
  for(const at of [2000,2140,2280,2420,2560]) up.update(frame(face({pitch:0.26})),at);
  assert.equal(up.snapshot().actionPassed,false);
  for(const at of [2700,2840,2980,3120,3260]) up.update(frame(face({pitch:0.54})),at);
  assert.equal(up.snapshot().actionPassed,true);
});
test('hand contact needs approach, correct anatomical target, and a sustained hold',()=>{
  const target=new ChallengeObserver({type:'physical',action:'left_cheek'},baseline);
  target.update(frame(face(),{x:0.2,y:0.5}),1000);
  for(const at of [1200,1350,1500]) target.update(frame(face(),{x:0.2,y:0.5}),at);
  assert.equal(target.snapshot().actionPassed,false);
  for(const at of [1700,1850,2020,2180]) target.update(frame(face(),{x:0.68,y:0.5}),at);
  assert.equal(target.snapshot().actionPassed,true);
  const wrong=handTarget(frame(face(),{x:0.2,y:0.5}),'left_cheek');
  assert.equal(wrong.correctRegion,false);
  assert.equal(handTarget(frame(face(),{x:0.5,y:0.76}),'chin').correctRegion,true);
});
test('brief tracking loss preserves a physical hold but prolonged loss resets it',()=>{
  const brief=new ChallengeObserver({type:'physical',action:'chin'},baseline);
  brief.update(frame(face(),{x:0.1,y:0.1}),1000);
  brief.update(frame(face(),{x:0.5,y:0.76}),1200);
  brief.update(frame(face(),{x:0.5,y:0.76}),1360);
  brief.update({...frame(),face:null,faceCount:0},1450);
  assert.equal(brief.snapshot().actionPassed,false);
  brief.update(frame(face(),{x:0.5,y:0.76}),1540);
  assert.equal(brief.snapshot().actionPassed,true);
  const long=new ChallengeObserver({type:'physical',action:'chin'},baseline);
  long.update(frame(face(),{x:0.1,y:0.1}),1000);
  long.update(frame(face(),{x:0.5,y:0.76}),1200);
  long.update({...frame(),face:null,faceCount:0},1700);
  long.update(frame(face(),{x:0.5,y:0.76}),1900);
  assert.equal(long.snapshot().actionPassed,false);
});
test('only implemented, evidence-backed challenges enter the pools',()=>{
  assert.ok(FACIAL.includes('blink_twice')&&FACIAL.includes('look_down'));
  assert.ok(PHYSICAL.includes('chin'));
  assert.ok(!PHYSICAL.includes('cover_eye')&&!PHYSICAL.includes('adjust_hair'));
  assert.ok(!FACIAL.includes('move_closer'));
});
