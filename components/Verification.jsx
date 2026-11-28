'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { loadTrackers, inspectFrame, ChallengeObserver, NeutralCalibrator, handTarget } from '../lib/vision.js';
import { selectNext, buildAssessment, MAX_SESSION_MS } from '../lib/policy.js';
import { FACIAL, PHYSICAL, makeChallenge, randomUnused } from '../lib/challenges.js';
import { assessChallengeProgress } from '../lib/challenge-progress.js';
import { assessSpeechVisual,bestSpeechMatch } from '../lib/speech.js';
import { SpeechChallengeRecognition } from '../lib/speech-recognition.js';
import { persistenceMode } from '../lib/persistence.js';
import { LIVENESS_FEATURES } from '../lib/features.js';

const speechCtor = () => typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
const timestamp = () => new Date().toISOString();
const action = (state, reason) => ({ id:crypto.randomUUID(), state, reason, at:timestamp() });
const metric = value => Number.isFinite(value)?value.toFixed(3):'—';

export default function Verification({verificationContext,onBegin,onCompleted,onCancel,onFailure}) {
  const videoRef=useRef(null), canvasRef=useRef(null), overlayRef=useRef(null);
  const trackersRef=useRef(null), streamRef=useRef(null), timerRef=useRef(null), recognitionRef=useRef(null), audioRef=useRef(null);
  const observerRef=useRef(null), activeRef=useRef(null), sessionRef=useRef(null), processingRef=useRef(false), lastVideoTimeRef=useRef(-1);
  const calibratorRef=useRef(null), baselineRef=useRef(null), transitionRef=useRef(null), uiRef=useRef({quality:0,feedback:0,diagnostics:0,state:''});
  const speechRef=useRef({ transcript:'', candidates:[], confidence:null, status:'idle', interval:null });
  const [state,setState]=useState('READY'), [message,setMessage]=useState('Your camera is used only during this check.');
  const [quality,setQuality]=useState(null), [challenge,setChallenge]=useState(null), [feedback,setFeedback]=useState(null);
  const [result,setResult]=useState(null), [history,setHistory]=useState([]), [actions,setActions]=useState([]);
  const [showIntel,setShowIntel]=useState(false), [showLandmarks,setShowLandmarks]=useState(false);
  const [noSpeech,setNoSpeech]=useState(false), [speechAvailable,setSpeechAvailable]=useState(false);
  const [speechLocale,setSpeechLocale]=useState('en-IN'), [micStatus,setMicStatus]=useState('idle'), [micLevel,setMicLevel]=useState(0);
  const [challengeState,setChallengeState]=useState('Waiting for action');
  const [storageStatus,setStorageStatus]=useState(persistenceMode);
  const [diagnostics,setDiagnostics]=useState(null);

  const stopMedia=useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current=null;
    if(transitionRef.current) clearTimeout(transitionRef.current);
    transitionRef.current=null;
    recognitionRef.current?.stop();
    recognitionRef.current=null;
    if(audioRef.current) {clearInterval(audioRef.current.timer);audioRef.current.source?.disconnect();audioRef.current.analyser?.disconnect();audioRef.current.ctx?.close().catch(()=>{});audioRef.current=null;}
    setMicLevel(0); setMicStatus('idle');
    trackersRef.current?.close(); trackersRef.current=null;
    streamRef.current?.getTracks().forEach(track=>track.stop()); streamRef.current=null;
    if (videoRef.current) videoRef.current.srcObject=null;
    activeRef.current=null; observerRef.current=null;calibratorRef.current=null;baselineRef.current=null;
  }, []);
  useEffect(()=>()=>stopMedia(),[stopMedia]);

  const logAction=useCallback((next,reason)=>{
    const entry=action(next,reason);
    if (sessionRef.current) sessionRef.current.actions.push(entry);
    setActions(prev=>[...prev,entry]); setState(next);
  },[]);

  const finish=useCallback(async (decision,reason)=>{
    if (!sessionRef.current || processingRef.current) return;
    processingRef.current=true;
    const s=sessionRef.current;
    logAction(decision==='HUMAN_REVIEW_REQUIRED'?'REVIEW_REQUIRED':'COMPLETED',reason);
    const output=buildAssessment(s,decision,reason,persistenceMode);
    setResult(output); setChallenge(null); setMessage(reason); stopMedia();
    try { await onCompleted(output); setStorageStatus(persistenceMode); }
    catch (error) { setStorageStatus('result error: '+error.message); onFailure(error.message); }
    processingRef.current=false;
  },[logAction,onCompleted,onFailure,stopMedia]);

  const startSpeech=useCallback((current)=>{
    if(!LIVENESS_FEATURES.audioVerification) return;
    const Ctor=speechCtor();
    if (!Ctor || !streamRef.current?.getAudioTracks().some(t=>t.readyState==='live')) {
      speechRef.current={ transcript:'',candidates:[],confidence:null,status:'unavailable',interval:null }; setMicStatus('unavailable'); return;
    }
    recognitionRef.current?.stop();
    speechRef.current={transcript:'',candidates:[],confidence:null,status:'listening',interval:null};
    const controller=new SpeechChallengeRecognition({Ctor,challengeId:current.id,locale:speechLocale,
      isCurrent:id=>activeRef.current?.id===id,
      onStatus:status=>{
        if(activeRef.current?.id!==current.id) return;
        speechRef.current={...speechRef.current,status};setMicStatus(status);
      },
      onUpdate:payload=>{
        if(activeRef.current?.id!==current.id) return;
        const fallback=audioRef.current?.activityStart ? {start:Math.max(audioRef.current.activityStart,Date.now()-6000),end:audioRef.current.lastActive||Date.now()} : null;
        speechRef.current={...speechRef.current,...payload,interval:payload.interval||fallback,
          candidates:payload.candidates.map(candidate=>({...candidate,interval:candidate.interval||fallback}))};
        setFeedback(prev=>({...prev,heard:payload.transcript}));
      }});
    recognitionRef.current=controller;controller.start();
  },[speechLocale]);

  const issueChallenge=useCallback((next)=>{
    activeRef.current=next; observerRef.current=new ChallengeObserver(next,baselineRef.current);
    if(audioRef.current) {audioRef.current.activityStart=null;audioRef.current.lastActive=null;}
    speechRef.current={transcript:'',candidates:[],confidence:null,status:'idle',interval:null};
    setChallenge(next); setFeedback(null); setChallengeState('Waiting for action');
    logAction('CHALLENGE_ACTIVE',next.reason);
    if (LIVENESS_FEATURES.audioVerification && next.phrase) startSpeech(next);
  },[logAction,startSpeech]);

  const selectChallenge=useCallback(()=>{
    const s=sessionRef.current;
    if (!s || activeRef.current || processingRef.current || !baselineRef.current) return;
    if (Date.now()-Date.parse(s.startedAt)>MAX_SESSION_MS) { finish('REVERIFICATION_REQUIRED','Session ended after extended inactivity; please start again'); return; }
    if (!s.quality?.ok) { logAction('QUALITY_CHECK','Waiting for adequate capture quality'); return; }
    const next=selectNext(s.challenges,{speechAvailable:s.speechAvailable,noSpeech:s.noSpeech,passiveSuspicious:s.passiveSuspicious});
    if (next.decision) { finish(next.decision,next.reason); return; }
    issueChallenge(next);
  },[finish,issueChallenge,logAction]);

  const completeChallenge=useCallback(()=>{
    const current=activeRef.current, observer=observerRef.current, s=sessionRef.current;
    if (!current || !observer || !s || processingRef.current) return;
    processingRef.current=true;
    recognitionRef.current?.stop();
    recognitionRef.current=null;
    const observed=observer.snapshot(observer.lastAction);
    const spoken=speechRef.current;
    const progress=assessChallengeProgress(current,observed,spoken,s.quality);
    if (!progress.ready) { processingRef.current=false; return; }
    const record={...current, status:'passed', completedAt:timestamp(),
      observedEvidence:{...observed,transcript:progress.match?.transcript || spoken.transcript || null,speechRecognitionConfidence:progress.match?.confidence??null,speechStatus:spoken.status,visualSpeechStatus:spoken.visualStatus},
      componentScores:{action:current.type==='speech'?null:observed.actionPassed?100:0,
        phrase:progress.phraseScore,mouth:current.phrase?spoken.visualStatus==='verified'?100:0:null,
        temporalOverlap:current.type==='compound'?spoken.visualOverlap?100:0:null,
        overall:Math.round(((s.quality?.score??0)+100)/2)},
      trackingQuality:'adequate'};
    s.challenges.push(record); setHistory([...s.challenges]);
    activeRef.current=null; observerRef.current=null;
    setChallengeState('Action verified');
    if(LIVENESS_FEATURES.audioVerification && current.phrase) setMicStatus('verified');
    setFeedback({...progress,ready:true,heard:progress.match?.transcript||spoken.transcript});
    logAction('REASSESSING',`Challenge passed: ${current.type}`);
    transitionRef.current=setTimeout(()=>{
      transitionRef.current=null;
      if(sessionRef.current!==s) return;
      setChallenge(null);setFeedback(null);processingRef.current=false;selectChallenge();
    },650);
  },[logAction,selectChallenge]);

  const drawOverlay=useCallback((frame)=>{
    const canvas=overlayRef.current, video=videoRef.current;
    if (!canvas || !video) return;
    if(canvas.width!==video.videoWidth||canvas.height!==video.videoHeight){canvas.width=video.videoWidth;canvas.height=video.videoHeight;}
    const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,canvas.width,canvas.height);
    if (!showLandmarks) return;
    ctx.fillStyle='#7cf0d2';
    for (const points of [...frame.landmarks.faces,...frame.landmarks.hands]) {
      for (const p of points) { ctx.beginPath(); ctx.arc(p.x*canvas.width,p.y*canvas.height,1.2,0,Math.PI*2); ctx.fill(); }
    }
    if(activeRef.current?.type==='physical'&&frame.face){
      const target=handTarget(frame,activeRef.current.action).target;
      if(target){ctx.strokeStyle='#ffca70';ctx.lineWidth=3;ctx.beginPath();ctx.arc(target.x*canvas.width,target.y*canvas.height,18,0,Math.PI*2);ctx.stroke();}
    }
  },[showLandmarks]);

  const tick=useCallback(()=>{
    const video=videoRef.current, trackers=trackersRef.current, s=sessionRef.current;
    if (!video || !trackers || !s || video.readyState<2 || video.currentTime===lastVideoTimeRef.current) return;
    if (Date.now()-Date.parse(s.startedAt)>MAX_SESSION_MS) { finish('REVERIFICATION_REQUIRED','Session ended after extended inactivity; please start again'); return; }
    lastVideoTimeRef.current=video.currentTime;
    try {
      const frame=inspectFrame(trackers,video,canvasRef.current,performance.now());
      const now=Date.now();
      if(now-uiRef.current.quality>250){setQuality(frame.quality);uiRef.current.quality=now;}
      s.quality=frame.quality; drawOverlay(frame);
      const current=activeRef.current;
      if (!current) {
        if(processingRef.current) return;
        if(!baselineRef.current){
          const calibration=calibratorRef.current?.update(frame,now);
          if(calibration?.detail) setMessage(calibration.detail);
          if(calibration?.ready){baselineRef.current=calibration.baseline;logAction('QUALITY_CHECK','Neutral face calibrated');}
          if(showIntel && process.env.NODE_ENV!=='production' && now-uiRef.current.diagnostics>250){
            setDiagnostics({face:!!frame.face,hands:frame.hands.length,faceCount:frame.faceCount,landmarks:frame.face?.points?.length,
              eye:frame.face?.eyeOpen,mouth:frame.face?.mouthOpen,yaw:frame.face?.yaw,pitch:frame.face?.pitch,roll:frame.face?.roll,
              baseline:baselineRef.current,gestureState:'CALIBRATING',detail:calibration?.detail,fps:s.lastFrameAt?Math.round(1000/Math.max(1,now-s.lastFrameAt)):null});
            uiRef.current.diagnostics=now;
          }
          s.lastFrameAt=now;
          return;
        }
        if(frame.quality.ok && frame.face && Math.abs(frame.face.box.width-baselineRef.current.size)>baselineRef.current.size*0.35) s.repositionFrames=(s.repositionFrames||0)+1;
        else s.repositionFrames=0;
        if(s.repositionFrames>=8){baselineRef.current=null;calibratorRef.current=new NeutralCalibrator();s.repositionFrames=0;s.goodFrames=0;setMessage('Camera position changed. Look naturally at the camera again.');return;}
        if (frame.quality.ok) {
          s.goodFrames=(s.goodFrames||0)+1;
          if (s.goodFrames>=8 && !processingRef.current) { s.goodFrames=0; selectChallenge(); }
        } else { s.goodFrames=0; setMessage(frame.quality.issues[0]); }
      } else {
        const observed=observerRef.current.update(frame,now);
        if(LIVENESS_FEATURES.audioVerification && current.phrase) {
          const match=bestSpeechMatch(current,speechRef.current.candidates);
          const visual=assessSpeechVisual(observerRef.current.speechSamples,match?.interval||speechRef.current.interval,current.type==='compound');
          speechRef.current={...speechRef.current,visualStatus:visual.status,visualOverlap:visual.overlap};
        }
        const progress=assessChallengeProgress(current,observed,speechRef.current,frame.quality);
        if(now-uiRef.current.feedback>220 || progress.state!==uiRef.current.state || progress.ready){
          setFeedback({...observed,...progress,heard:progress.match?.transcript||speechRef.current.transcript});
          setChallengeState(progress.state);uiRef.current.feedback=now;uiRef.current.state=progress.state;
        }
        if (progress.ready) completeChallenge();
      }
      if(showIntel && process.env.NODE_ENV!=='production' && now-uiRef.current.diagnostics>250){
        const observer=observerRef.current;
        setDiagnostics({face:!!frame.face,hands:frame.hands.length,faceCount:frame.faceCount,landmarks:frame.face?.points?.length,
          eye:frame.face?.eyeOpen,mouth:frame.face?.mouthOpen,yaw:frame.face?.yaw,pitch:frame.face?.pitch,roll:frame.face?.roll,
          smileLeft:frame.face?.smileLeft,smileRight:frame.face?.smileRight,smileGeometry:frame.face?.smileGeometry,
          brow:frame.face?.brow,browHeight:frame.face?.browHeight,jaw:frame.face?.jawOpen,
          targetDistance:observer?.bestDistance,baseline:baselineRef.current,gestureState:observer?.state||'CALIBRATING',
          detail:observer?.detail||message,temporalMs:observer?.snapshot().temporalMs,
          fps:s.lastFrameAt?Math.round(1000/Math.max(1,now-s.lastFrameAt)):null});
        uiRef.current.diagnostics=now;
      }
      s.lastFrameAt=now;
    } catch (error) { setMessage(`Tracking interrupted: ${error.message}`); logAction('ERROR',error.message); stopMedia(); processingRef.current=false; onFailure(error.message); }
  },[completeChallenge,drawOverlay,finish,logAction,selectChallenge,stopMedia,showIntel,message]);
  const tickRef=useRef(tick); useEffect(()=>{tickRef.current=tick},[tick]);

  const start=async()=>{
    if (processingRef.current || streamRef.current) return;
    processingRef.current=true;
    setResult(null); setHistory([]); setActions([]); setQuality(null); setMessage(LIVENESS_FEATURES.audioVerification?'Requesting camera and microphone access…':'Requesting camera access…');
    try { onBegin(); }
    catch(error) { processingRef.current=false; setMessage(error.message); return; }
    const s={ id:verificationContext.sessionId, startedAt:timestamp(), challenges:[], actions:[], speechAvailable:false,speechExpected:false,noSpeech:!LIVENESS_FEATURES.audioVerification||noSpeech,quality:null };
    calibratorRef.current=new NeutralCalibrator();baselineRef.current=null;uiRef.current={quality:0,feedback:0,diagnostics:0,state:''};
    sessionRef.current=s; logAction('WAITING_FOR_PERMISSIONS','Applicant started verification');
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access requires a supported browser on HTTPS or localhost');
      let stream;
      try { stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:960},height:{ideal:720}},audio:!LIVENESS_FEATURES.audioVerification||noSpeech?false:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}}); }
      catch (error) {
        if (!LIVENESS_FEATURES.audioVerification||noSpeech) throw error;
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:960}},audio:false});
        setMicStatus(error.name==='NotAllowedError'?'permission_denied':'unavailable');
        setMessage(error.name==='NotAllowedError'?'Microphone permission denied. Continuing with non-speech challenges.':'Microphone unavailable. Continuing with non-speech challenges.');
      }
      if (sessionRef.current!==s) { stream.getTracks().forEach(track=>track.stop()); return; }
      streamRef.current=stream;
      s.speechAvailable=LIVENESS_FEATURES.audioVerification && !!speechCtor() && stream.getAudioTracks().some(t=>t.readyState==='live');
      s.speechExpected=LIVENESS_FEATURES.audioVerification && s.speechAvailable && !noSpeech;
      setSpeechAvailable(s.speechAvailable);
      const AudioContextCtor=window.AudioContext||window.webkitAudioContext;
      if(LIVENESS_FEATURES.audioVerification && stream.getAudioTracks().length && AudioContextCtor) {
        try {
          const ctx=new AudioContextCtor(),source=ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
          ctx.resume().catch(()=>{});
          const analyser=ctx.createAnalyser();analyser.fftSize=1024;source.connect(analyser);
          const audio={ctx,source,analyser,activityStart:null,lastActive:null,timer:null};audioRef.current=audio;
          const bytes=new Uint8Array(analyser.fftSize);
          audio.timer=setInterval(()=>{
            if(audioRef.current!==audio) return;
            analyser.getByteTimeDomainData(bytes);
            let sum=0;for(const sample of bytes) sum+=((sample-128)/128)**2;
            const rms=Math.sqrt(sum/bytes.length);
            setMicLevel(Math.min(100,Math.round(rms*500)));
            if(rms>0.035) {
              if(!audio.activityStart || Date.now()-(audio.lastActive||0)>900) audio.activityStart=Date.now();
              audio.lastActive=Date.now();
              if(activeRef.current?.phrase && speechRef.current.status==='listening' && Date.now()-audio.activityStart>1500) setMicStatus('background_noise');
            } else if(Date.now()-(audio.lastActive||0)>900 && speechRef.current.status==='listening') setMicStatus('listening');
          },100);
        } catch {setMicLevel(0);}
      }
      if(!s.speechAvailable && !noSpeech && stream.getAudioTracks().length) setMicStatus('recognition_unavailable');
      else if(s.speechAvailable) setMicStatus('ready');
      videoRef.current.srcObject=stream;
      await videoRef.current.play();
      if (sessionRef.current!==s) { stopMedia(); return; }
      logAction('INITIALIZING','Loading face and hand landmark models');
      const loadedTrackers=await loadTrackers();
      if (sessionRef.current!==s) { loadedTrackers.close(); return; }
      trackersRef.current=loadedTrackers;
      logAction('QUALITY_CHECK','Models ready; assessing capture quality');
      setMessage('Look naturally at the camera while we calibrate your neutral view.');
      processingRef.current=false;
      timerRef.current=setInterval(()=>tickRef.current(),120);
      stream.getVideoTracks().forEach(track=>track.onended=()=>{ if (sessionRef.current===s) { logAction('ERROR','Camera disconnected'); stopMedia(); setMessage('Camera disconnected. Restart verification.'); onFailure('Camera disconnected'); }});
      stream.getAudioTracks().forEach(track=>track.onended=()=>{if(sessionRef.current===s) {recognitionRef.current?.stop();s.speechAvailable=false;s.speechExpected=false;s.noSpeech=true;setSpeechAvailable(false);setMicStatus('unavailable');if(activeRef.current?.phrase) chooseNoSpeech();}});
    } catch(error) {
      if (sessionRef.current===s) { stopMedia(); processingRef.current=false; logAction('ERROR',error.message); setMessage(error.message); onFailure(error.message); }
    }
  };

  const cancel=()=>{ stopMedia(); sessionRef.current=null; processingRef.current=false; setChallenge(null); setResult(null); logAction('CANCELLED','Applicant cancelled the session'); onCancel(); };
  const chooseNoSpeech=()=>{
    setNoSpeech(true);
    if (sessionRef.current) { sessionRef.current.noSpeech=true; sessionRef.current.speechAvailable=false; sessionRef.current.speechExpected=false; }
    if (activeRef.current?.phrase) {
      recognitionRef.current?.stop();
      recognitionRef.current=null;
      activeRef.current=null; observerRef.current=null; setChallenge(null);
      logAction('REASSESSING','Applicant selected a non-speech alternative');
      setTimeout(()=>selectChallenge(),200);
    }
  };
  const retry=()=>{
    const current=activeRef.current;
    if (!current || processingRef.current) return;
    recognitionRef.current?.stop();
    recognitionRef.current=null;
    activeRef.current=null; observerRef.current=null;
    logAction('RETRY_REQUIRED',`Applicant requested another attempt: ${current.type}`);
    issueChallenge(makeChallenge(current.type,current.action,'Applicant requested another attempt',current.retryCount+1));
  };
  const alternative=()=>{
    const current=activeRef.current;
    if (!current || processingRef.current) return;
    if (current.type==='speech') { chooseNoSpeech(); return; }
    recognitionRef.current?.stop();
    recognitionRef.current=null;
    activeRef.current=null; observerRef.current=null;
    const pool=current.type==='facial'?FACIAL:PHYSICAL;
    const actionName=randomUnused(pool,[...history,current]);
    logAction('ALTERNATIVE_REQUESTED',`Applicant requested a different ${current.type} action`);
    issueChallenge(makeChallenge(current.type,actionName,'Accessible alternative requested',current.retryCount+1));
  };
  const completedCount=history.filter(x=>x.status==='passed').length;
  const running=!!streamRef.current;

  return <>
      <section className="intro"><div className="eyebrow">IDENTITY ASSURANCE / PRESENCE CHECK</div><h1>Let’s confirm it’s <em>really you.</em></h1><p>Live, adaptive actions help confirm your presence as one stage of digital identity verification. Your camera footage is not stored.</p></section>
      <div className="workspace">
        <section className="main-panel">
          <div className="panel-head"><div><span className="step-label">01 / LIVE VERIFICATION</span><h2>Presence check</h2></div><span className={`state-badge ${running?'live':''}`}>{running?'● LIVE':state.replaceAll('_',' ')}</span></div>
          <div className="evidence-progress" role="status"><span>{completedCount} challenge{completedCount===1?'':'s'} completed</span><span>{challenge?'Current: '+challenge.type.replaceAll('_',' '):running?'Checking your view':'Awaiting start'}</span><span>{state.replaceAll('_',' ')}</span></div>
          <div className="camera-wrap">
            <video ref={videoRef} playsInline muted autoPlay aria-label="Live camera preview" />
            <canvas ref={overlayRef} className="landmark-layer" />
            <div className="face-guide" aria-hidden="true"><span className="corner tl"/><span className="corner tr"/><span className="corner bl"/><span className="corner br"/></div>
            {!running && <div className="camera-placeholder"><div className="camera-icon">◎</div><strong>Camera preview</strong><span>Your live feed appears here after you begin</span></div>}
            {running && <div className="camera-meta"><span>● &nbsp; CAMERA ACTIVE</span><span>{quality?.faceCount===1?'FACE IN FRAME':quality?.faceCount>1?'MULTIPLE FACES':'NO FACE'}</span></div>}
          </div>
          <div className={`instruction-card ${challengeState==='Action verified'?'verified':''}`}><div className="instruction-icon">{challengeState==='Action verified'?'✓':challenge?'↗':'◎'}</div><div><span className="instruction-kicker">{challenge?challengeState.toUpperCase():running?'GET READY':'BEFORE YOU BEGIN'}</span><strong>{challenge?.instruction || message}</strong>{LIVENESS_FEATURES.audioVerification && challenge?.phrase && <span className="phrase-note">Speak clearly while looking at the camera.</span>}</div></div>
          {running && <div className={`quality-bar ${(challenge?quality?.trackable:quality?.ok)?'good':'warn'}`}><span>{(challenge?quality?.trackable:quality?.ok)?'✓':'!'}</span><span>{(challenge?quality?.trackable:quality?.ok)?'Face tracking is ready':quality?.issues?.join(' · ') || 'Checking capture quality'}</span></div>}
          {LIVENESS_FEATURES.audioVerification && running && ['permission_denied','unavailable','recognition_unavailable'].includes(micStatus) && <div className="mic-warning" role="status">{micStatus==='permission_denied'?'Microphone permission denied. Continuing with non-speech checks.':micStatus==='recognition_unavailable'?'Speech recognition is unavailable in this browser. Continuing with non-speech checks.':'Microphone unavailable. Continuing with non-speech checks.'}</div>}
          {challenge && <div className={`challenge-feedback ${feedback?.ready?'verified':''}`} role="status"><strong>{challengeState==='Action verified'?'✓ Action successfully verified!':challengeState}</strong><span>{feedback?.detail || 'Follow the instruction when ready.'}</span>{LIVENESS_FEATURES.audioVerification && challenge.phrase && <div className="speech-panel"><div className="speech-prompt"><small>Please say:</small><p>{challenge.phrase.split(' ').map((word,index)=><span key={`${challenge.id}-${index}`} className={`speech-word ${feedback?.match?.wordStates?.[index]||'neutral'}`}>{word} </span>)}</p></div><div className="speech-heard"><small>We heard:</small><p aria-live="polite">{feedback?.heard || 'Listening to you...'}</p></div><div className="mic-row"><span className="mic-dot"/><span>{({permission_denied:'Microphone permission denied',unavailable:'Microphone unavailable',recognition_unavailable:'Speech recognition unavailable',listening:'Listening to you...',speech_detected:'Speech detected',background_noise:'Background noise detected',processing:'Processing speech...',recognizing:'Recognizing your words...',recognized:'Speech recognized',verified:'Speech verified'})[micStatus]||'Microphone ready'}</span><span className="mic-meter" aria-hidden="true"><i style={{width:`${micLevel}%`}}/></span></div></div>}{LIVENESS_FEATURES.audioVerification && challenge.type==='compound' && <div className="component-checks"><span>Physical interaction: {feedback?.components?.physical || 'Waiting'}</span><span>Speech phrase: {feedback?.components?.speech || 'Waiting'}</span><span>Audio-visual consistency: {feedback?.components?.audioVisual || 'Evaluating'}</span><span>Action overlap: {feedback?.components?.overlap || 'Waiting'}</span></div>}</div>}
          <div className="controls">{!running && !result && <button className="primary" onClick={start} disabled={processingRef.current}>Begin verification <span>→</span></button>}{running && <><button className="secondary" onClick={cancel}>Cancel session</button>{challenge && !feedback?.ready && <><button className="text-btn" onClick={retry}>Try again</button><button className="text-btn" onClick={alternative}>Different action</button></>}{LIVENESS_FEATURES.audioVerification && !noSpeech && <button className="text-btn" onClick={chooseNoSpeech}>Use non-speech alternative</button>}</>}{result && <button className="primary" onClick={start}>Start new verification <span>→</span></button>}</div>
          {LIVENESS_FEATURES.audioVerification && !running && !result && <><label className="access-choice"><input type="checkbox" checked={noSpeech} onChange={e=>setNoSpeech(e.target.checked)}/> I need a non-speech alternative</label><label className="speech-locale">Speech language <select value={speechLocale} onChange={e=>setSpeechLocale(e.target.value)} disabled={noSpeech}><option value="en-IN">English (India)</option><option value="en-GB">English (UK)</option><option value="en-US">English (US)</option><option value="en-AU">English (Australia)</option><option value="en-SG">English (Singapore)</option></select></label></>}
        </section>
        <aside className="side-panel"><div className="side-head"><span className="step-label">SESSION OVERVIEW</span><span className="tiny-circle">✦</span></div><h3>Evidence as you go.</h3><p>The next action depends on what has already been verified. There is no fixed challenge count.</p><div className="stage-list"><div className="stage"><span>◌</span><div><strong>Capture quality</strong><small>{quality?.ok?'Ready for verification':quality?.issues?.[0] || 'Waiting for camera'}</small></div><b className={quality?.ok?'done':''}>{quality?.ok?'✓':'○'}</b></div><div className="stage"><span>✓</span><div><strong>Completed challenges</strong><small>{completedCount} verified so far</small></div><b className={completedCount?'done':''}>{completedCount || '○'}</b></div><div className="stage"><span>→</span><div><strong>Current verification</strong><small>{challenge?.type.replaceAll('_',' ') || (running?'Assessing evidence':'Not started')}</small></div><b>{challenge?'●':'○'}</b></div></div><div className="privacy-card"><span>◇</span><div><strong>Built with privacy in mind</strong><p>Only derived challenge results are saved. No raw camera video or landmark history is retained.</p></div></div><button className="intel-toggle" onClick={()=>setShowIntel(x=>!x)}>{showIntel?'Hide':'View'} verification intelligence <span>↗</span></button></aside>
      </div>
      {result && <section className="result-panel"><div><span className="step-label">ASSESSMENT COMPLETE</span><h2>{result.decision==='LIVENESS_PASSED'?'Presence supported by live evidence':'Further verification needed'}</h2><p>{result.decisionReasons[0]}</p></div><div className="score-box"><strong>{result.livenessScore}</strong><span>heuristic liveness score</span></div><button className="secondary" onClick={()=>{const blob=new Blob([JSON.stringify(result,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`liveness-${result.sessionId}.json`;a.click();URL.revokeObjectURL(a.href)}}>Download JSON result</button></section>}
      {showIntel && <section className="intel-panel"><div className="intel-heading"><div><span className="step-label">REVIEWER VIEW / DEVELOPMENT</span><h2>Verification intelligence</h2></div><label><input type="checkbox" checked={showLandmarks} onChange={e=>setShowLandmarks(e.target.checked)}/> Show landmarks</label></div><div className="intel-grid"><div className="metric"><small>AGENT STATE</small><strong>{state}</strong></div><div className="metric"><small>CHALLENGES</small><strong>{history.length}</strong></div><div className="metric"><small>PASSIVE MODEL</small><strong>UNAVAILABLE</strong></div><div className="metric"><small>PERSISTENCE</small><strong>{storageStatus}</strong></div></div><div className="intel-columns"><div><h4>Signals</h4><p>Capture: {quality?.ok?'adequate':quality?.issues?.[0]||'not assessed'} · Brightness: {quality?.brightness??'—'} · Sharpness: {quality?.sharpness??'—'}</p><p>{LIVENESS_FEATURES.audioVerification ? (speechAvailable ? "Speech API: available" : "Speech API: unavailable / not requested") : "Audio verification: disabled"} · Passive anti-spoofing: unavailable</p>{result && <p>Score: {result.livenessScore}/100 · Confidence: {result.confidenceScore}/100 · Decision: {result.decision}</p>}<h4>Challenge history</h4>{history.length?history.map(c=><div className="audit-row" key={c.id}><b>{c.status}</b><span>{c.instruction}</span><small>{c.reason}</small></div>):<p>No challenge completed yet.</p>}</div><div><h4>Agent decisions</h4>{actions.length?actions.map(a=><div className="audit-row" key={a.id}><b>{a.state}</b><span>{a.reason}</span><small>{new Date(a.at).toLocaleTimeString()}</small></div>):<p>Start a session to see decisions.</p>}</div></div><p className="disclaimer">Prototype only. Browser capture can be injected or replayed. 2D proximity is interaction evidence, not proof of contact. Scores are heuristic, not calibrated probabilities.</p></section>}
      {showIntel && process.env.NODE_ENV!=='production' && <section className="intel-panel gesture-diagnostics"><div className="intel-heading"><div><span className="step-label">DEVELOPMENT DIAGNOSTICS</span><h2>Gesture tracking</h2></div></div><div className="diagnostic-grid">
        <span>Face: <b>{diagnostics?.face?'tracked':'unavailable'}</b></span><span>Faces in frame: <b>{diagnostics?.faceCount??'—'}</b></span><span>Face landmarks: <b>{diagnostics?.landmarks??'—'}</b></span><span>Hands: <b>{diagnostics?.hands??'—'}</b></span>
        <span>Eye aspect: <b>{metric(diagnostics?.eye)}</b></span><span>Mouth aspect: <b>{metric(diagnostics?.mouth)}</b></span><span>Yaw proxy: <b>{metric(diagnostics?.yaw)}</b></span><span>Pitch proxy: <b>{metric(diagnostics?.pitch)}</b></span><span>Roll (radians): <b>{metric(diagnostics?.roll)}</b></span>
        <span>Smile L/R: <b>{metric(diagnostics?.smileLeft)} / {metric(diagnostics?.smileRight)}</b></span><span>Smile geometry: <b>{metric(diagnostics?.smileGeometry)}</b></span><span>Jaw open: <b>{metric(diagnostics?.jaw)}</b></span><span>Brow / height: <b>{metric(diagnostics?.brow)} / {metric(diagnostics?.browHeight)}</b></span>
        <span>Hand target distance: <b>{metric(diagnostics?.targetDistance)}</b></span><span>State: <b>{diagnostics?.gestureState||'—'}</b></span><span>Validation time: <b>{diagnostics?.temporalMs??0} ms</b></span><span>Inference rate: <b>{diagnostics?.fps??'—'} fps</b></span>
      </div><p>Neutral baseline: {diagnostics?.baseline?`eye ${metric(diagnostics.baseline.eye)} · mouth ${metric(diagnostics.baseline.mouth)} · yaw ${metric(diagnostics.baseline.yaw)} · pitch ${metric(diagnostics.baseline.pitch)} · size ${metric(diagnostics.baseline.size)}`:'Collecting stable observations'}</p><p>Blocking reason: {diagnostics?.detail||'Waiting for camera data.'}</p></section>}
    <canvas ref={canvasRef} hidden />
  </>;
}
