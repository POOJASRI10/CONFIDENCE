import { bestSpeechMatch } from './speech.js';

export function assessChallengeProgress(challenge, observed, spoken, quality) {
  const needsAction=challenge.type==='facial'||challenge.type==='physical'||challenge.type==='compound';
  const needsSpeech=!!challenge.phrase;
  const match=needsSpeech ? bestSpeechMatch(challenge,spoken.candidates||[]) : null;
  const finalMatch=!!match?.matched && !!match?.final;
  const visual=spoken.visualStatus||'unavailable';
  const overlapVerified=spoken.visualOverlap===true;
  const trackable=quality?.trackable??quality?.ok;
  const ready=!!trackable && observed.trackedFrames>=4 &&
    (!needsAction||observed.actionPassed) &&
    (!needsSpeech||(finalMatch && visual==='verified')) &&
    (challenge.type!=='compound'||overlapVerified);
  let state='Waiting for action',detail='Follow the instruction when ready.';
  if(!trackable) {state='Additional evidence required';detail=quality?.issues?.[0]||'Improve capture quality.';}
  else if(ready) {state='Action verified';detail='Action verified successfully.';}
  else if(needsSpeech && spoken.status==='permission_denied') {state='Microphone permission denied';detail='Allow microphone access or use the non-speech alternative.';}
  else if(needsSpeech && (spoken.status==='unavailable'||spoken.status==='recognition_unavailable')) {state='Speech unavailable';detail='Use the non-speech alternative.';}
  else if(needsSpeech && match && match.final && !match.matched) {state='Additional evidence required';detail='Almost there. Please repeat the highlighted words.';}
  else if(needsSpeech && finalMatch && visual==='contradictory') {state='Additional evidence required';detail='Please speak while looking at the camera.';}
  else if(needsSpeech && finalMatch && visual==='unavailable') {state='Validating action';detail='Keep your face in view while speaking.';}
  else if(needsSpeech && finalMatch) {state='Validating action';detail=challenge.type==='compound'?'Complete the physical action while speaking.':'Speech recognized. Checking visible movement.';}
  else if(needsSpeech && spoken.status==='speech_detected') {state='Action detected';detail='Speech detected.';}
  else if(needsSpeech && spoken.status==='recognizing') {state='Validating action';detail='Recognizing your words...';}
  else if(needsSpeech && spoken.status==='processing') {state='Validating action';detail='Processing speech...';}
  else if(needsSpeech && spoken.status==='listening') {state='Waiting for action';detail='Listening to you...';}
  else if(observed.gestureState) {
    state=({WAITING_FOR_ACTION:'Waiting for action',ACTION_STARTED:'Action detected',ACTION_DETECTED:'Action detected',VALIDATING:'Validating action',VERIFIED:'Action verified'})[observed.gestureState]||state;
    detail=observed.detail||detail;
  }
  return {state,detail,ready,phraseScore:match?.similarity??null,match,
    components:{
      physical:needsAction?(observed.actionPassed?'Verified':observed.targetRegionDetected?'Validating':observed.handDetected?'Hand detected':'Waiting'):null,
      speech:needsSpeech?(finalMatch?'Verified':match?.final?'Needs retry':'Listening'):null,
      audioVisual:needsSpeech?(visual==='verified'?'Verified':visual==='contradictory'?'Needs retry':'Evaluating'):null,
      overlap:challenge.type==='compound'?(overlapVerified?'Verified':'Waiting'):null
    }};
}
