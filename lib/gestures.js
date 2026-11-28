const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]??0;};
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const TARGETS={left_cheek:454,right_cheek:234,nose:1,chin:152};
const LABELS={left_cheek:'left cheek',right_cheek:'right cheek',nose:'nose',chin:'chin'};

export function estimateHeadPose(points,faceHeight) {
  const eyeMid={x:(points[33].x+points[263].x)/2,y:(points[33].y+points[263].y)/2};
  const eyeSpan=Math.max(distance(points[33],points[263]),0.001);
  const roll=Math.atan2(points[263].y-points[33].y,points[263].x-points[33].x);
  const dx=points[1].x-eyeMid.x,dy=points[1].y-eyeMid.y;
  return {yaw:(dx*Math.cos(roll)+dy*Math.sin(roll))/eyeSpan,
    pitch:(-dx*Math.sin(roll)+dy*Math.cos(roll))/Math.max(faceHeight,0.001),roll};
}

export class NeutralCalibrator {
  constructor(){this.samples=[];this.baseline=null;}
  update(frame,at=Date.now()) {
    if(!frame.quality?.ok||!frame.face) {this.samples=[];return {ready:false,detail:frame.quality?.issues?.[0]||'Look naturally at the camera.'};}
    const f=frame.face;
    this.samples.push({at,eye:f.eyeOpen,mouth:f.mouthOpen,jaw:f.jawOpen,yaw:f.yaw,pitch:f.pitch,roll:f.roll,
      size:f.box.width,smileLeft:f.smileLeft,smileRight:f.smileRight,smileGeometry:f.smileGeometry,brow:f.brow,browHeight:f.browHeight});
    this.samples=this.samples.filter(s=>at-s.at<=1900);
    if(this.samples.length<8||at-this.samples[0].at<1200) return {ready:false,detail:'Look naturally at the camera for a moment.'};
    const fields=['eye','mouth','jaw','yaw','pitch','roll','size','smileLeft','smileRight','smileGeometry','brow','browHeight'];
    const baseline=Object.fromEntries(fields.map(key=>[key,median(this.samples.map(s=>s[key]))]));
    const stable=['yaw','pitch','size'].every(key=>{
      const deviation=median(this.samples.map(s=>Math.abs(s[key]-baseline[key])));
      return deviation<(key==='size'?Math.max(0.025,baseline.size*0.10):0.045);
    });
    if(!stable) return {ready:false,detail:'Hold your head steady for a moment.'};
    this.baseline=baseline;
    return {ready:true,baseline,detail:'Neutral view calibrated.'};
  }
}

export function handTarget(frame,action) {
  const f=frame.face, index=TARGETS[action];
  if(!f||index===undefined) return {handDetected:!!frame.hands?.length,targetVisible:false,distance:null,correctRegion:false};
  const targets=Object.fromEntries(Object.entries(TARGETS).map(([key,id])=>{
    const edge=f.points[id],nose=f.points[1];
    return [key,key.endsWith('cheek')?{x:nose.x+(edge.x-nose.x)*0.6,y:nose.y+(edge.y-nose.y)*0.6}:edge];
  }));
  if(!frame.hands?.length) return {handDetected:false,targetVisible:true,distance:null,correctRegion:false,target:targets[action]};
  const hand=frame.hands.reduce((best,current)=>{
    const point=current[8];
    if(!point) return best;
    const d=distance(point,targets[action])/f.box.width;
    return !best||d<best.distance?{point,distance:d}:best;
  },null);
  if(!hand) return {handDetected:false,targetVisible:true,distance:null,correctRegion:false};
  const others=Object.entries(targets).filter(([key])=>key!==action).map(([,point])=>distance(hand.point,point)/f.box.width);
  const nearestOther=Math.min(...others);
  return {handDetected:true,targetVisible:true,distance:hand.distance,nearestOther,
    correctRegion:hand.distance<(action.endsWith('cheek')?0.21:0.17) && hand.distance+0.035<nearestOther,
    target:targets[action],fingertip:hand.point};
}

export class ChallengeObserver {
  constructor(challenge,baseline) {
    this.challenge=challenge;this.baseline=baseline;this.frames=0;this.passed=false;
    this.state='WAITING_FOR_ACTION';this.detail='Return to a natural position, then follow the prompt.';
    this.armedAt=null;this.activeAt=null;this.evidenceFrames=0;this.smooth=null;
    this.blinkPhase='open';this.closedAt=null;this.blinks=0;this.lastBlinkAt=null;
    this.sawFar=false;this.farDistance=null;this.bestDistance=null;
    this.handDetected=false;this.targetRegionDetected=false;this.lastAction=false;
    this.speechSamples=[];this.mouthFrames=0;this.overlapFrames=0;
  }
  update(frame,at=Date.now()) {
    this.lastAt=at;
    if(this.passed) return this.snapshot();
    if(!frame.face||frame.faceCount!==1||!frame.quality?.trackable) {
      this.lastAction=false;
      if(this.challenge.phrase) this.speechSamples.push({at,tracked:false,mouthActive:false,action:false});
      if((this.challenge.type==='physical'||this.challenge.type==='compound') && this.lastTrackedAt && at-this.lastTrackedAt<350){
        this.detail='Hand or face tracking briefly interrupted. Keep the target in view.';
        return this.snapshot();
      }
      this.activeAt=null;this.evidenceFrames=0;
      this.state='WAITING_FOR_ACTION';this.detail='Keep one face clearly in view.';
      return this.snapshot();
    }
    this.frames++;
    this.lastTrackedAt=at;
    if(this.challenge.type==='physical'||this.challenge.type==='compound') this.updatePhysical(frame,at);
    else if(this.challenge.type==='facial') this.updateFacial(frame.face,at);
    if(this.challenge.phrase) {
      const f=frame.face,mouthActive=f.jawOpen>0.15||f.mouthOpen>0.10;
      this.speechSamples.push({at,tracked:true,mouthActive,openness:Math.max(f.jawOpen,f.mouthOpen),action:this.lastAction});
      if(mouthActive) this.mouthFrames++;
      if(mouthActive&&this.lastAction) this.overlapFrames++;
      if(this.speechSamples.length>180) this.speechSamples.shift();
    }
    return this.snapshot();
  }
  arm(at){if(this.armedAt===null) this.armedAt=at;}
  hold(active,at,duration,detail) {
    if(!active) {this.activeAt=null;this.evidenceFrames=0;return;}
    if(this.activeAt===null) {this.activeAt=at;this.evidenceFrames=1;this.state='ACTION_DETECTED';this.detail=detail;return;}
    this.evidenceFrames++;
    this.state='VALIDATING';this.detail=detail;
    if(this.evidenceFrames>=3 && at-this.activeAt>=duration) this.verify();
  }
  verify(){this.passed=true;this.state='VERIFIED';this.detail='Action verified successfully.';this.lastAction=true;}
  updateFacial(face,at) {
    const c=this.challenge.action,b=this.baseline;
    if(!b) {this.detail='Neutral calibration is needed.';return;}
    if(c==='blink'||c==='blink_twice') {this.updateBlink(face,at,c==='blink_twice'?2:1);return;}
    const raw={yaw:face.yaw-b.yaw,pitch:face.pitch-b.pitch,smileLeft:face.smileLeft-b.smileLeft,
      smileRight:face.smileRight-b.smileRight,mouth:face.mouthOpen-b.mouth,jaw:face.jawOpen-b.jaw,
      brow:face.brow-b.brow,browHeight:face.browHeight-b.browHeight,smileGeometry:face.smileGeometry-b.smileGeometry};
    this.smooth=this.smooth?Object.fromEntries(Object.keys(raw).map(k=>[k,this.smooth[k]*0.55+raw[k]*0.45])):raw;
    const v=this.smooth;
    const neutral={turn_left:Math.abs(raw.yaw)<0.055,turn_right:Math.abs(raw.yaw)<0.055,
      look_up:Math.abs(raw.pitch)<0.04,look_down:Math.abs(raw.pitch)<0.04,
      smile:raw.smileLeft<0.12&&raw.smileRight<0.12,
      open_mouth:raw.mouth<0.045&&raw.jaw<0.13,raise_eyebrows:raw.brow<0.12}[c];
    if(this.armedAt===null) {
      if(neutral){
        if(this.neutralStartAt===undefined) this.neutralStartAt=at;
        if(at-this.neutralStartAt>=120) this.arm(at);
      } else {this.neutralStartAt=undefined;this.detail='Return to a natural position, then try the gesture.';}
      return;
    }
    if(at-this.armedAt<140) return;
    const wrong={turn_left:v.yaw< -0.10,turn_right:v.yaw>0.10,look_up:v.pitch< -0.075,look_down:v.pitch>0.075}[c];
    if(wrong) {this.hold(false,at);this.state='ACTION_STARTED';this.detail='Move in the requested direction.';return;}
    const active={turn_left:v.yaw>0.11,turn_right:v.yaw< -0.11,look_up:v.pitch>0.075,look_down:v.pitch< -0.075,
      smile:(v.smileLeft>0.22&&v.smileRight>0.22)||(v.smileLeft>0.13&&v.smileRight>0.13&&v.smileGeometry>0.025),
      open_mouth:v.mouth>0.10||v.jaw>0.28,
      raise_eyebrows:v.brow>0.24||(v.brow>0.12&&v.browHeight>0.025)}[c];
    this.lastAction=!!active;
    if(active) this.hold(true,at,260,c.startsWith('turn')?'Head movement detected. Hold briefly.':c.startsWith('look')?'Head angle detected. Hold briefly.':'Gesture detected. Hold briefly.');
    else {this.hold(false,at);this.state='ACTION_STARTED';this.detail=c.startsWith('turn')?'Turn a little further in the requested direction.':c.startsWith('look')?'Move your head a little further.':'Make the requested expression a little clearer.';}
  }
  updateBlink(face,at,required) {
    const ratio=face.eyeOpen/Math.max(this.baseline.eye,0.01);
    const open=ratio>0.78 && face.blink<0.42;
    const closed=(ratio<0.57 && face.blink>0.38)||ratio<0.42;
    if(this.armedAt===null) {if(open) this.arm(at);else this.detail='Open your eyes naturally, then blink.';return;}
    if(this.blinkPhase==='open' && closed && at-this.armedAt>=100) {
      this.blinkPhase='closed';this.closedAt=at;this.state='ACTION_DETECTED';this.detail='Blink detected. Reopen your eyes.';return;
    }
    if(this.blinkPhase==='closed') {
      if(at-this.closedAt>650) {this.blinkPhase='open';this.armedAt=null;this.detail='Open your eyes and blink naturally.';return;}
      if(open && at-this.closedAt>=45) {
        this.blinks++;this.lastBlinkAt=at;this.blinkPhase='open';this.armedAt=at;
        if(this.blinks>=required) this.verify();
        else {this.state='VALIDATING';this.detail='First blink recognized. Blink once more.';}
      }
    }
  }
  updatePhysical(frame,at) {
    const result=handTarget(frame,this.challenge.action);
    this.lastAction=false;
    this.handDetected=result.handDetected;
    if(!result.handDetected) {this.hold(false,at);this.detail='Show your hand, then move your index finger toward your '+LABELS[this.challenge.action]+'.';return;}
    if(result.distance!==null) this.bestDistance=Math.min(this.bestDistance??Infinity,result.distance);
    if(result.distance>0.28) {this.sawFar=true;this.farDistance=Math.max(this.farDistance??0,result.distance);this.arm(at);}
    if(!this.sawFar) {this.detail='Move your hand away first, then approach your '+LABELS[this.challenge.action]+'.';return;}
    if(!result.correctRegion) {
      this.hold(false,at);this.state='ACTION_STARTED';
      this.detail=result.distance<0.22?'Move to the requested '+LABELS[this.challenge.action]+'.':'Hand detected. Move toward your '+LABELS[this.challenge.action]+'.';
      return;
    }
    if(this.farDistance-result.distance<0.11) {this.detail='Move your finger closer to the target.';return;}
    this.targetRegionDetected=true;this.lastAction=true;
    this.hold(true,at,300,'Correct region recognized. Hold briefly.');
  }
  snapshot() {
    return {action:this.lastAction,actionPassed:this.passed,trackedFrames:this.frames,
      handDetected:this.handDetected,targetRegionDetected:this.targetRegionDetected,bestNormalizedDistance:this.bestDistance,
      mouthMovement:this.mouthFrames>=3,overlap:this.overlapFrames>=3,
      gestureState:this.state,detail:this.detail,temporalMs:this.activeAt===null?0:Math.max(0,(this.lastAt??Date.now())-this.activeAt),
      blinkCount:this.blinks,neutralArmed:this.armedAt!==null};
  }
}
