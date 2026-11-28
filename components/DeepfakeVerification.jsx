'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {loadTrackers,inspectFrame} from '../lib/vision.js';
import {createLightChallenge,LIGHTS,PHOTO_POLICY,faceRegions,measureRegions,summarizePhotometry,assessIlluminationFeasibility} from '../lib/deepfake/photometry.js';
import {classifyFace,loadPassiveModel,MODEL_VERSION,summarizePredictions} from '../lib/deepfake/model.js';
import {buildDeepfakeResult} from '../lib/deepfake/result.js';
import {CHECKS,REGIONS,initialProgress,observedStage,finalProgress} from '../lib/deepfake/progress.js';

const timestamp=()=>new Date().toISOString();
const event=(name,reason)=>({id:crypto.randomUUID(),name,reason,at:timestamp()});
const safeNumber=n=>Number.isFinite(n)?n.toFixed(3):'—';

export default function DeepfakeVerification({verificationContext,onBegin,onCompleted,onCancel,onFailure,onAcknowledge}){
  const videoRef=useRef(null),lightRef=useRef(null),overlayRef=useRef(null),measureRef=useRef(null);
  const runtime=useRef(null),runId=useRef(0),frameClock=useRef(-1),abortRef=useRef(null);
  const showRegionsRef=useRef(false),progressRef=useRef(initialProgress());
  const [consent,setConsent]=useState(false),[status,setStatus]=useState('Ready to begin'),[detail,setDetail]=useState('Look toward the camera during this check.');
  const [running,setRunning]=useState(false),[light,setLight]=useState('white'),[quality,setQuality]=useState(null);
  const [showIntel,setShowIntel]=useState(false),[showRegions,setShowRegions]=useState(false),[report,setReport]=useState(null);
  const [modelState,setModelState]=useState('Not loaded'),[samplesSeen,setSamplesSeen]=useState(0);
  const [uploadState,setUploadState]=useState(null);
  const [progress,setProgress]=useState(initialProgress),[stageView,setStageView]=useState([]),[regionView,setRegionView]=useState({}),[liveEvidence,setLiveEvidence]=useState([]);
  const [saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false),[captureMode,setCaptureMode]=useState('none'),[faceTracked,setFaceTracked]=useState(null);
  const [cameraReady,setCameraReady]=useState(false),[preparing,setPreparing]=useState(false),[fullscreenActive,setFullscreenActive]=useState(false),[captureError,setCaptureError]=useState('');
  showRegionsRef.current=showRegions;
  const mark=useCallback((key,status,detail='')=>{
    const previous=progressRef.current[key];
    if(previous?.status===status&&previous?.detail===detail)return;
    progressRef.current={...progressRef.current,[key]:{status,detail}};
    setProgress(progressRef.current);
  },[]);

  const analyzeUpload=async file=>{
    if(!file)return;
    if(!file.type.startsWith('image/')&&!file.type.startsWith('video/')){setUploadState({error:'Choose an image or video file.'});return;}
    if(file.size>100*1024*1024){setUploadState({error:'Choose a file below 100 MB.'});return;}
    setUploadState({status:'Loading pretrained model and facial tracker'});
    let url,trackers;
    try{
      await loadPassiveModel();trackers=await loadTrackers();
      url=URL.createObjectURL(file);
      const source=file.type.startsWith('image/')?new Image():document.createElement('video');
      source.src=url;source.muted=true;source.playsInline=true;
      await new Promise((resolve,reject)=>{source.onload=resolve;source.onloadedmetadata=resolve;source.onerror=()=>reject(new Error('Media could not be decoded'));});
      const video=file.type.startsWith('video/');
      const positions=video?[0.12,0.3,0.5,0.7,0.88]:[0];
      const predictions=[];
      for(let i=0;i<positions.length;i++){
        if(video){source.currentTime=Math.max(0,Math.min(source.duration-0.05,source.duration*positions[i]));
          await new Promise((resolve,reject)=>{source.onseeked=resolve;source.onerror=()=>reject(new Error('Video seek failed'));});}
        const w=source.videoWidth||source.naturalWidth,h=source.videoHeight||source.naturalHeight;
        const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;canvas.getContext('2d').drawImage(source,0,0,w,h);
        const found=trackers.face.detectForVideo(canvas,performance.now()+i*100);
        if(found.faceLandmarks.length!==1)continue;
        const points=found.faceLandmarks[0],xs=points.map(p=>p.x),ys=points.map(p=>p.y);
        const left=Math.max(0,Math.min(...xs)-0.08),top=Math.max(0,Math.min(...ys)-0.08);
        const right=Math.min(1,Math.max(...xs)+0.08),bottom=Math.min(1,Math.max(...ys)+0.08);
        const crop=document.createElement('canvas');crop.width=224;crop.height=224;
        crop.getContext('2d').drawImage(canvas,left*w,top*h,(right-left)*w,(bottom-top)*h,0,0,224,224);
        const started=performance.now(),prediction=await classifyFace(crop);
        predictions.push({...prediction,inferenceMs:Math.round(performance.now()-started),position:positions[i]});
        setUploadState({status:`Analyzed ${predictions.length} valid face frame${predictions.length===1?'':'s'}`});
      }
      const result=summarizePredictions(predictions);
      setUploadState({status:'Analysis complete',result,photometricStatus:'not_applicable'});
    }catch(error){setUploadState({error:error.message});}
    finally{trackers?.close();if(url)URL.revokeObjectURL(url);}
  };

  const leaveFullscreen=useCallback(r=>{
    const surface=lightRef.current;
    if(r)r.exitingFullscreen=true;
    if(surface){surface.style.backgroundColor='';surface.classList.remove('active');}
    if(typeof document!=='undefined'&&document.fullscreenElement===surface)document.exitFullscreen?.().catch(()=>{});
    setFullscreenActive(false);setLight('white');
  },[]);
  const cleanup=useCallback(()=>{
    runId.current++;
    const r=runtime.current;runtime.current=null;
    if(r){if(r.timer)clearTimeout(r.timer);if(r.watchdog)clearInterval(r.watchdog);if(r.raf)cancelAnimationFrame(r.raf);if(r.frameRequest&&videoRef.current?.cancelVideoFrameCallback)videoRef.current.cancelVideoFrameCallback(r.frameRequest);
      r.trackers?.close();r.stream?.getTracks().forEach(t=>t.stop());r.crops=[];}
    if(videoRef.current)videoRef.current.srcObject=null;
    leaveFullscreen(r);setCameraReady(false);setPreparing(false);setRunning(false);setFaceTracked(null);setQuality(null);
  },[leaveFullscreen]);
  useEffect(()=>()=>cleanup(),[cleanup]);

  const drawOverlay=useCallback((frame)=>{
    const canvas=overlayRef.current,video=videoRef.current;
    if(!canvas||!video)return;
    canvas.width=video.videoWidth;canvas.height=video.videoHeight;
    const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);
    if(!showRegionsRef.current||!frame.face)return;
    for(const [name,roi] of Object.entries(faceRegions(frame.face.points))){
      ctx.strokeStyle='#ffd78b';ctx.lineWidth=2;ctx.beginPath();
      roi.polygon?.forEach((point,index)=>index?ctx.lineTo(point.x*canvas.width,point.y*canvas.height):ctx.moveTo(point.x*canvas.width,point.y*canvas.height));
      if(roi.polygon?.length){ctx.closePath();ctx.stroke();}
      ctx.fillStyle='#fff';ctx.font='12px sans-serif';ctx.fillText(name,roi.center.x*canvas.width+5,roi.center.y*canvas.height-5);
    }
  },[]);

  const collect=useCallback((r,now)=>{
    const video=videoRef.current;
    if(runtime.current!==r||!video||video.readyState<2||video.currentTime===frameClock.current)return;
    frameClock.current=video.currentTime;r.lastUniqueFrameAt=now;
    try{
      const frame=inspectFrame(r.trackers,video,measureRef.current,now);
      const photoQuality=!!frame.face&&frame.quality.faceCount===1&&frame.quality.brightness>=35&&frame.quality.brightness<=230&&
        Math.abs((frame.face.box.left+frame.face.box.right)/2-0.5)<0.23&&frame.face.box.width>0.16&&frame.face.box.width<0.8;
      r.lastQuality={...frame.quality,photometricOk:photoQuality};
      if(r.trackingErrors){setStatus('Facial tracking resumed');setDetail('Camera observations are being collected again.');}
      r.trackingErrors=0;
      r.frameCount++;
      if(r.frameCount%3===0)setQuality({...frame.quality,photometricOk:photoQuality});
      if(r.lastFace!==!!frame.face){
        r.lastFace=!!frame.face;
        setFaceTracked(r.lastFace);
        if(!frame.face){setStatus('Face not visible');setDetail('Position your face inside the guide so measurements can continue.');}
        else if(r.stage?.index===0&&r.consented){setStatus('Calibrating facial illumination');setDetail('Face detected successfully. Please remain still for neutral calibration.');}
        else{setStatus(r.consented?'Collecting illumination response':'Analyzing facial authenticity');setDetail('Face detected successfully. Keep looking toward the camera.');}
      }
      if(frame.face){r.lastFaceAt=now;
        if(!r.faceSeen){r.faceSeen=true;mark('face','completed','Face tracked in camera frames');}
      }else if(!r.faceSeen&&r.frameCount%6===0)mark('face','in_progress','Position your face inside the guide');
      if(photoQuality){r.qualityFrames=(r.qualityFrames||0)+1;
        if(r.qualityFrames>=3){r.qualitySeen=true;mark('quality','completed',r.qualityFrames+' suitable facial frames observed');}
      }
      else if(!r.qualitySeen&&r.frameCount%6===0)mark('quality','in_progress',frame.quality.issues?.[0]||'Improve face visibility and lighting');
      drawOverlay(frame);
      const active=r.stage;
      if(!active||active.endedAt!==null)return;
      const settled=now>=(active.transitionCompleteAt??active.startAt)+PHOTO_POLICY.settleMs;
      let regions={};
      if(photoQuality&&settled){
        const canvas=measureRef.current,ctx=canvas.getContext('2d',{willReadFrequently:true});
        canvas.width=160;canvas.height=120;ctx.drawImage(video,0,0,160,120);
        regions=measureRegions(ctx.getImageData(0,0,160,120),frame.face.points);
        if(frame.quality.ok&&(!r.challenge||active.color==='white')&&r.crops.length<5&&r.frameCount%5===0){
          const box=frame.face.box,pad=0.12;
          const x=Math.max(0,box.left-pad*box.width)*video.videoWidth,y=Math.max(0,box.top-pad*box.height)*video.videoHeight;
          const w=Math.min(video.videoWidth-x,box.width*(1+2*pad)*video.videoWidth),h=Math.min(video.videoHeight-y,box.height*(1+2*pad)*video.videoHeight);
          const crop=document.createElement('canvas');crop.width=224;crop.height=224;
          crop.getContext('2d').drawImage(video,x,y,w,h,0,0,224,224);
          r.crops.push(crop);
        }
      }
      r.samples.push({challengeId:r.challenge?.id||r.sessionId,at:now,stageIndex:active.index,color:active.color,settled,
        faceTracked:!!frame.face,quality:{ok:photoQuality,score:frame.quality.score,livenessOk:frame.quality.ok},pose:frame.face?{yaw:frame.face.yaw,pitch:frame.face.pitch,roll:frame.face.roll}:null,regions});
      if(r.samples.length%4===0){
        setSamplesSeen(r.samples.length);
        if(r.challenge){
          setStageView(r.stages.map(stage=>({...stage,...observedStage(r.samples,stage.index,r.challenge.id)})));
          const current=Object.fromEntries(REGIONS.map(([key])=>{
            const count=r.samples.filter(sample=>sample.stageIndex===active.index&&sample.regions?.[key]?.valid).length;
            return [key,!photoQuality?'insufficient visibility':count>=2?'response measured':regions[key]?.valid?'collecting response':'tracking'];
          }));
          setRegionView(current);
          const measured=REGIONS.map(([key])=>({key,rgb:regions[key]?.valid?regions[key].meanRgb:null,chroma:regions[key]?.valid?regions[key].chromaticity:null})).filter(item=>item.rgb);
          const primary=measured.find(item=>item.key==='forehead')||measured[0];
          setLiveEvidence(previous=>[...previous.slice(-79),{at:now,color:active.color,index:active.index,expected:['red','green','blue'].map(color=>color===active.color?1:0),observed:primary?.rgb||null,chromaticity:primary?.chroma||null}]);
        }
      }
    }catch(error){
      r.trackingErrors=(r.trackingErrors||0)+1;
      setStatus('Tracking interrupted');setDetail('Facial tracking is temporarily unavailable. The assessment will use only valid observations.');
      if(r.trackingErrors>=3){r.frameLoopStopped=true;mark('face','failed','Facial tracker stopped after repeated frame errors');r.actions.push(event('TRACKING_INTERRUPTED',error.message));abortRef.current?.('Facial tracking stopped. Please prepare the camera and retry.');}
    }
  },[drawOverlay,mark]);

  const beginFrameLoop=useCallback(r=>{
    const video=videoRef.current;
    if(video.requestVideoFrameCallback){
      const next=()=>{if(runtime.current!==r||r.frameLoopStopped)return;
        const at=Math.max(performance.now(),(r.lastFrameAt??-1)+0.01);r.lastFrameAt=at;collect(r,at);
        if(!r.frameLoopStopped)r.frameRequest=video.requestVideoFrameCallback(next);};
      r.frameRequest=video.requestVideoFrameCallback(next);
    }else{
      const next=()=>{if(runtime.current!==r||r.frameLoopStopped)return;
        const at=Math.max(performance.now(),(r.lastFrameAt??-1)+0.01);r.lastFrameAt=at;collect(r,at);
        if(!r.frameLoopStopped)r.raf=requestAnimationFrame(next);};r.raf=requestAnimationFrame(next);
    }
  },[collect]);

  const finish=useCallback(async r=>{
    if(runtime.current!==r||r.finishing)return;
    r.finishing=true;r.captureActive=false;
    leaveFullscreen(r);
    setStatus('Evaluating verification evidence');setDetail('Analyzing collected facial images and light response.');
    const challenge=r.challenge?{...r.challenge,stages:r.stages}:null;
    let photometric=null;
    if(challenge){
      mark('regions','in_progress','Comparing measured facial regions');
      mark('temporal','in_progress','Checking colour response timing');
      mark('spatial','in_progress','Checking consistency across regions');
      try{photometric=summarizePhotometry(r.samples,challenge);}
      catch(error){setDetail('Illumination analysis was unavailable; continuing with available evidence.');}
    }
    let passive={status:'unavailable',frameCount:0,medianManipulatedScore:null,predictions:[],reason:'No suitable facial frames or model available.'};
    try{
      if(r.crops.length){mark('passive','in_progress','Loading and evaluating the pretrained model');setModelState('Running pretrained model');setStatus('Analyzing facial frames');setDetail('Analyzing facial frames for possible digital manipulation.');await loadPassiveModel();
        const predictions=[];
        for(const crop of r.crops){if(runtime.current!==r)return;const started=performance.now();const result=await classifyFace(crop);
          predictions.push({...result,inferenceMs:Math.round(performance.now()-started)});
        }
        passive={...summarizePredictions(predictions),reason:'Median of actual per-frame pretrained model outputs.'};
        setModelState(`${predictions.length} frames analyzed`);
      }
    }catch(error){passive.reason=`Pretrained model unavailable: ${error.message}`;setModelState('Unavailable');}
    if(runtime.current!==r)return;
    mark('assessment','in_progress','Evaluating collected verification evidence');
    setStatus('Evaluating collected verification evidence');setDetail('Combining independent checks.');
    const measuredAt=r.samples.map(sample=>sample.at),span=measuredAt.length>1?(measuredAt.at(-1)-measuredAt[0])/1000:0;
    const captureEvidence={captureMode:r.consented?r.captureMode:'alternative',camera:r.cameraInfo||null,lastQuality:r.lastQuality||null,
      capturedFrames:r.frameCount,validAnalyzedFrames:r.samples.filter(sample=>sample.quality.ok&&Object.values(sample.regions||{}).some(region=>region.valid)).length,
      effectiveFps:span>0?+(r.samples.length/span).toFixed(2):null,feasibility:r.feasibility||null,
      interruption:r.interruption||null};
    const result=buildDeepfakeResult({context:verificationContext,executionId:r.executionId,startedAt:r.startedAt,
      challenge,photometric,passive,consented:r.consented,
      captureEvidence,
      actions:[...r.actions,event('ASSESSMENT',`Passive: ${passive.status}; photometric: ${photometric?.status||'not applicable'}`)]});
    setSamplesSeen(r.samples.length);
    progressRef.current=finalProgress(progressRef.current,{photometric,passive,consented:r.consented,result,faceSeen:r.faceSeen,qualitySeen:r.qualitySeen,
      baselineRegions:challenge?observedStage(r.samples,0,challenge.id).measuredRegions:0,
      measuredColorStages:challenge?challenge.colors.slice(1,-1).filter((_,index)=>observedStage(r.samples,index+1,challenge.id).measuredRegions>=1).length:0});
    setProgress(progressRef.current);
    setRegionView(Object.fromEntries(REGIONS.map(([key])=>[key,photometric?.regions?.[key]?.status==='responsive'?'analysis completed':photometric?.regions?.[key]?.status==='contradictory'?'inconsistent response':photometric?.regions?.[key]?.status==='weak'?'response measured':photometric?.regions?.[key]?.reason||'insufficient measurement coverage'])));
    setReport(result);setStatus('Verification assessment completed');setDetail(result.summary);
    cleanup();setSaving(true);
    try{
      const completed=await onCompleted(result);
      if(completed?.persistenceError)setSaveError(`Assessment completed, but saving failed: ${completed.persistenceError}`);
    }catch(error){setSaveError(`Assessment could not be accepted: ${error.message}`);}
    finally{setSaving(false);}
  },[cleanup,leaveFullscreen,onCompleted,verificationContext,mark]);

  const nextStage=useCallback((r,index)=>{
    if(runtime.current!==r||r.finishing)return;
    if(r.stage){
      r.stage.endedAt=performance.now();
      const observation=observedStage(r.samples,r.stage.index,r.challenge.id);
      setStageView(r.stages.map(stage=>({...stage,...observedStage(r.samples,stage.index,r.challenge.id)})));
      if(r.stage.index===0){
        mark('calibration',observation.measuredRegions>=2?'completed':'inconclusive',observation.measuredRegions+' facial regions measured in neutral light');
        if(observation.measuredRegions<2||observation.validFrames<PHOTO_POLICY.minBaselineFrames){r.interruption='Neutral calibration did not collect enough facial measurements.';finish(r);return;}
      }
      if(r.stage.index===1){
        r.feasibility=assessIlluminationFeasibility(r.samples,{...r.challenge,stages:r.stages});
        if(observation.validFrames<PHOTO_POLICY.minColorFrames||r.feasibility.status!=='measurable'){
          r.interruption='The screen light did not produce a measurable facial response. Try less direct ambient light or use the alternative check.';
          finish(r);return;
        }
      }
    }
    if(!r.challenge||index>=r.challenge.colors.length){
      mark('illumination',r.samples.some(s=>s.stageIndex>0&&s.quality.ok&&Object.values(s.regions).some(region=>region.valid))?'completed':'inconclusive','Illumination collection ended; validating measured responses');
      finish(r);return;
    }
    const color=r.challenge.colors[index];
    const requestedAt=performance.now();
    requestAnimationFrame(()=>{
      if(runtime.current!==r)return;
      lightRef.current.style.backgroundColor=LIGHTS[color];setLight(color);
      requestAnimationFrame(()=>{
        if(runtime.current!==r)return;
        const at=performance.now();r.stage={challengeId:r.challenge.id,index,color,requestedAt,
          estimatedRenderedAt:at,startAt:at,transitionCompleteAt:at+(PHOTO_POLICY.transitionMs??360),endedAt:null};
        r.stages.push(r.stage);
        r.actions.push(event('ILLUMINATION_STAGE',`Stage ${index}: ${color}`));
        if(index===0)mark('calibration','in_progress','Collecting neutral facial measurements');
        else mark('illumination','in_progress','Collecting response to the current colour');
        setStatus(index===0?'Calibrating facial illumination':'Collecting illumination response');
        setDetail(index===0?'Keep your face steady in the guide.':'Keep looking toward the camera while the screen colour changes gently.');
        const minimum=index===0?PHOTO_POLICY.baselineMs:PHOTO_POLICY.stageMs;
        const maximum=index===0?(PHOTO_POLICY.maxBaselineMs??3000):(PHOTO_POLICY.maxStageMs??1900);
        const advance=()=>{
          if(runtime.current!==r||r.finishing)return;
          const observation=observedStage(r.samples,index,r.challenge.id);
          const elapsed=performance.now()-r.stage.startAt;
          const minimumFrames=index===0?PHOTO_POLICY.minBaselineFrames:PHOTO_POLICY.minColorFrames;
          if((observation.measuredRegions<2||observation.validFrames<minimumFrames)&&elapsed<maximum){r.timer=setTimeout(advance,Math.min(250,maximum-elapsed));return;}
          nextStage(r,index+1);
        };
        r.timer=setTimeout(advance,minimum);
      });
    });
  },[finish,mark]);

  const prepareCamera=async()=>{
    if(runtime.current)return runtime.current.ready?runtime.current:null;
    const r={id:++runId.current,sessionId:verificationContext.sessionId,stage:null,stages:[],samples:[],crops:[],
      frameCount:0,qualityFrames:0,actions:[],ready:false};
    runtime.current=r;setPreparing(true);setCaptureError('');setStatus('Preparing camera');setDetail('Allow camera access, then position your face in the guide.');
    mark('camera','in_progress','Requesting camera access');
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:{ideal:960},height:{ideal:720}},audio:false});
      if(runtime.current!==r){stream.getTracks().forEach(track=>track.stop());return null;}
      r.stream=stream;videoRef.current.srcObject=stream;await videoRef.current.play();
      const track=stream.getVideoTracks()[0];let settings={},capabilities={};
      try{settings=track?.getSettings?.()||{};}catch{}
      try{capabilities=track?.getCapabilities?.()||{};}catch{}
      r.cameraInfo={resolution:{width:settings.width||videoRef.current.videoWidth,height:settings.height||videoRef.current.videoHeight},
        frameRate:settings.frameRate??null,exposureMode:settings.exposureMode??null,whiteBalanceMode:settings.whiteBalanceMode??null,
        exposureControlAvailable:!!capabilities.exposureMode,whiteBalanceControlAvailable:!!capabilities.whiteBalanceMode};
      mark('camera','completed','Camera stream started');mark('face','in_progress','Loading facial tracker');mark('quality','in_progress','Waiting for suitable frames');
      const trackers=await loadTrackers();if(runtime.current!==r){trackers.close();return null;}
      r.trackers=trackers;r.ready=true;frameClock.current=-1;beginFrameLoop(r);setCameraReady(true);setPreparing(false);
      setStatus('Camera ready');setDetail('Face the screen directly and keep your face visible in steady light.');
      track.onended=()=>{if(runtime.current===r)abortRef.current?.('Camera disconnected. Please prepare the camera and retry.');};
      r.watchdog=setInterval(()=>{
        if(runtime.current===r&&r.captureActive&&r.lastUniqueFrameAt&&performance.now()-r.lastUniqueFrameAt>2500)
          abortRef.current?.('Camera frames stopped during illumination. Please retry.');
        else if(runtime.current===r&&r.captureActive&&r.lastFaceAt&&performance.now()-r.lastFaceAt>4000)
          abortRef.current?.('Your face was lost during capture. Please return to the camera guide and retry.');
      },500);
      return r;
    }catch(error){if(runtime.current===r){mark(r.stream?'face':'camera','failed',error.message);
      cleanup();setStatus('Camera unavailable');setDetail(error.message);setCaptureError(error.message);}return null;}
  };

  const start=async withIllumination=>{
    if(running||preparing)return;
    if(withIllumination&&!consent){setDetail('Please consent to the gentle colour changes, or choose the alternative.');return;}
    const surface=lightRef.current;
    let fullscreenRequest=null;
    if(withIllumination){
      surface.classList.add('active');surface.style.backgroundColor=LIGHTS.white;setFullscreenActive(true);
      // Browser user activation is still available here, before camera or model awaits.
      if(surface.requestFullscreen)try{fullscreenRequest=surface.requestFullscreen();}catch{fullscreenRequest=Promise.resolve(false);}
    }
    let r=runtime.current?.ready?runtime.current:null;
    if(!r)r=await prepareCamera();
    if(!r){leaveFullscreen(null);return;}
    if(runtime.current!==r){leaveFullscreen(null);return;}
    try{r.executionId=onBegin();}catch(error){leaveFullscreen(r);setCaptureError(error.message);return;}
    r.startedAt=timestamp();r.consented=withIllumination;r.challenge=withIllumination?createLightChallenge(verificationContext.sessionId):null;
    r.stage=null;r.stages=[];r.samples=[];r.crops=[];r.actions=[event('START',withIllumination?'Applicant consented to illumination':'Applicant chose non-illumination alternative')];
    r.captureActive=true;r.finishing=false;r.interruption=null;r.feasibility=null;
    progressRef.current=initialProgress();setProgress(progressRef.current);
    mark('camera','completed','Camera stream continues during verification');
    if(r.faceSeen)mark('face','completed','Face tracked in camera frames');
    setRunning(true);setReport(null);setSaveError('');setCaptureError('');setModelState('Not loaded');setQuality(null);
    setRegionView({});setStageView([]);setLiveEvidence([]);setSamplesSeen(0);
    if(withIllumination){
      let trueFullscreen=false;
      try{await fullscreenRequest;trueFullscreen=document.fullscreenElement===surface;}catch{}
      if(runtime.current!==r)return;
      r.captureMode=trueFullscreen?'true_fullscreen':'viewport_fallback';r.enteredTrueFullscreen=trueFullscreen;
      setCaptureMode(r.captureMode);
      r.actions.push(event('CAPTURE_MODE',r.captureMode));
      setStatus('Calibrating facial illumination');setDetail('Keep your face steady while the screen changes gently.');
      nextStage(r,0);
    }else{
      setCaptureMode('alternative');r.stage={index:0,color:'white',startAt:performance.now(),endedAt:null};
      setStatus('Analyzing facial authenticity');setDetail('Collecting a few suitable neutral-light face frames.');
      r.timer=setTimeout(()=>finish(r),2800);
    }
  };

  const abortCapture=reason=>{
    const r=runtime.current,hadExecution=!!r?.executionId;
    if(!r)return;
    progressRef.current=Object.fromEntries(Object.entries(progressRef.current).map(([key,value])=>[key,value.status==='in_progress'?{status:'inconclusive',detail:reason}:value]));
    setProgress(progressRef.current);cleanup();setCaptureError(reason);setStatus('Verification interrupted');setDetail(reason);
    if(hadExecution)onFailure(reason);
  };
  abortRef.current=abortCapture;
  useEffect(()=>{
    const changed=()=>{const r=runtime.current;if(r?.captureActive&&r.enteredTrueFullscreen&&!r.exitingFullscreen&&document.fullscreenElement!==lightRef.current)
      abortRef.current?.('Fullscreen was exited before capture finished. Please retry.');};
    const hidden=()=>{if(document.hidden&&runtime.current?.captureActive)abortRef.current?.('Capture stopped because the tab was hidden. Please retry.');};
    const escape=event=>{if(event.key==='Escape'&&runtime.current?.captureActive)abortRef.current?.('Verification cancelled. You can retry when ready.');};
    document.addEventListener('fullscreenchange',changed);document.addEventListener('visibilitychange',hidden);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('fullscreenchange',changed);document.removeEventListener('visibilitychange',hidden);document.removeEventListener('keydown',escape);};
  },[]);
  const cancel=()=>abortCapture('Verification cancelled. You can retry when ready.');
  const analysis=report?.moduleSpecificData?.photometricAnalysis;
  const applicantReasons=[];
  if(report?.verificationStatus==='inconclusive'){
    if(progress.face.status!=='completed')applicantReasons.push('Your face was not consistently visible to the camera.');
    else if(progress.quality.status!=='completed')applicantReasons.push('The captured facial frames were not clear enough.');
    if(captureMode!=='alternative'&&captureMode!=='none'&&progress.calibration.status!=='completed')applicantReasons.push('The neutral lighting reference was incomplete.');
    else if(captureMode!=='alternative'&&captureMode!=='none'&&['illumination','temporal','spatial'].some(key=>progress[key].status==='inconclusive'))applicantReasons.push('The measured colour response was too weak or incomplete.');
    if(progress.passive.status==='unavailable')applicantReasons.push('The AI image check had no suitable frames or was unavailable.');
  }
  return <>
    <section className="intro"><div className="eyebrow">IDENTITY ASSURANCE / MEDIA AUTHENTICITY</div><h1>Check the <em>live picture.</em></h1><p>This independent check examines sampled facial images and, with your consent, how gentle screen colours reflect from your face. It does not approve your full identity.</p></section>
    {report&&<section className={`result-panel deepfake-result ${report.verificationStatus}`} aria-labelledby="deepfake-result-title"><div><span className="step-label">MODULE ASSESSMENT · {report.verificationStatus.toUpperCase()}</span><h2 id="deepfake-result-title">{report.verificationStatus==='passed'?'Deepfake verification completed successfully.':report.verificationStatus==='suspicious'?'Your verification requires additional review.':'We need additional verification to complete this assessment.'}</h2><p>{report.verificationStatus==='passed'?'Available evidence supports media authenticity. The completed checks did not identify significant manipulation indicators.':report.verificationStatus==='suspicious'?'Some evidence needs review by an authorized specialist. Your application is not being rejected here.':'The available camera, lighting, or model evidence was incomplete or unclear. Please try again in steady light with your face visible.'}</p>{applicantReasons.length>0&&<ul className="applicant-reasons">{applicantReasons.map(reason=><li key={reason}>{reason}</li>)}</ul>}<p>{report.summary}</p>{saveError&&<p className="save-error" role="alert">{saveError}</p>}
      {report.moduleSpecificData.captureEvidence?.interruption&&<p role="status">{report.moduleSpecificData.captureEvidence.interruption}</p>}
      <p>Screen capture: {report.moduleSpecificData.captureEvidence?.captureMode?.replaceAll('_',' ')||'not available'} · Camera frames: {report.moduleSpecificData.captureEvidence?.capturedFrames??0} · Neutral calibration: {progress.calibration.status.replaceAll('_',' ')} · Light response: {analysis?.status||'not applicable'} · Passive AI: {progress.passive.status.replaceAll('_',' ')}.</p>
      <h3>Check summary</h3><div className="result-checks">{CHECKS.map(([key,label])=><div key={key}><span>{label}</span><strong className={`check-state ${progress[key].status}`}>{progress[key].status.replaceAll('_',' ')}</strong></div>)}</div>
      {saving&&<p role="status">Saving the assessment...</p>}<div className="result-actions">{report.verificationStatus==='inconclusive'&&<><button className="primary" onClick={()=>{setReport(null);setCaptureMode('none');setStatus('Ready to retry');setDetail('Prepare your camera and try again.');}} disabled={saving}>Retry Verification</button><button className="secondary" onClick={()=>{setReport(null);setCaptureMode('none');setStatus('Alternative verification');setDetail('Prepare your camera for image analysis.');}} disabled={saving}>Alternative Verification</button></>}<button className={report.verificationStatus==='inconclusive'?'secondary':'primary'} onClick={onAcknowledge} disabled={saving}>{report.verificationStatus==='suspicious'?'Continue to Review':report.verificationStatus==='passed'?'Continue':'Return to onboarding'}</button></div>
      <button className="intel-toggle" onClick={()=>setShowIntel(x=>!x)}>{showIntel?'Hide':'View'} measured evidence ↗</button>
    </div></section>}
    <div className="workspace" style={{display:report?'none':undefined}}><section className="main-panel">
      <div className="panel-head"><div><span className="step-label">02 / DEEPFAKE DEFENSE</span><h2>Photometric check</h2></div><span className={`state-badge ${running?'live':''}`}>{running?'● LIVE':report?'ASSESSMENT READY':'READY'}</span></div>
      <div className="photometric-layout"><div className="camera-wrap photo-camera"><video ref={videoRef} playsInline muted autoPlay aria-label="Live camera preview"/><canvas ref={overlayRef} className="landmark-layer"/><div className="face-guide" aria-hidden="true"><span className="corner tl"/><span className="corner tr"/><span className="corner bl"/><span className="corner br"/></div>{!cameraReady&&<div className="camera-placeholder"><strong>Camera preview</strong><span>Prepare your camera to see the live guide</span></div>}</div></div>
      <div className="instruction-card"><div className="instruction-icon">{report?report.verificationStatus==='passed'?'✓':report.verificationStatus==='suspicious'?'!':'?':running?'◉':'◎'}</div><div><span className="instruction-kicker">{status.toUpperCase()}</span><strong>{detail}</strong></div></div>
      {(running||cameraReady)&&<div className={`quality-bar ${quality?.photometricOk?'good':'warn'}`}><span>{quality?.photometricOk?'✓':'!'}</span><span>{quality?.photometricOk?'Face and light measurement ready':quality?.issues?.[0]||'Checking camera quality'}</span></div>}
      {(running||report)&&captureMode!=='alternative'&&captureMode!=='none'&&<section className="illumination-progress" aria-label="Illumination progress">
        <div className="progress-head"><strong>Screen-light response</strong><span>{stageView.length} of {runtime.current?.challenge?.colors.length||report?.moduleSpecificData?.photometricChallenge?.colors.length||0} stages issued</span></div>
        <p>{running?(faceTracked===false?'Face temporarily lost. Return to the guide so measurements can continue.':'Keep looking toward the camera. We measure colour changes across your face.'):'Light collection finished. Response validation is shown in the assessment.'}</p>
        <p>Facial tracking: {faceTracked===null?'Awaiting camera frames':faceTracked?'Face visible':'Face not visible'} · Evidence: {samplesSeen} frame observations</p>
        <div className="light-stage-list">{stageView.map((stage)=><div key={stage.index} className={`light-stage ${stage.endedAt?'ended':'active'}`}><strong>{stage.index+1}. {stage.color==='white'?'Neutral':stage.color}</strong><span>{!stage.endedAt?'Collecting response':stage.measuredRegions>=1?'Response collected':'Insufficient evidence'}</span><small>{stage.validFrames} valid frames · {stage.measuredRegions} regions measured</small></div>)}
          {Array.from({length:Math.max(0,(runtime.current?.challenge?.colors.length||report?.moduleSpecificData?.photometricChallenge?.colors.length||0)-stageView.length)},(_,index)=><div className="light-stage pending" key={`pending-${index}`}><strong>{stageView.length+index+1}. Upcoming colour hidden</strong><span>Pending</span></div>)}</div>
        <small>Collecting a response does not mean the response passed validation.</small>
      </section>}
      {!running&&!report&&<><p className="photo-explain">The screen changes softly through several colours. Face the screen directly at a comfortable distance, keep your face visible, and avoid strong direct light. Use a comfortable screen brightness. You may choose image analysis without changing screen colours.</p><p className="photo-explain">Camera: {cameraReady?'ready':preparing?'preparing':'not prepared'} · Face: {faceTracked===null?'awaiting frames':faceTracked?'visible':'not visible'} · Lighting: {quality?.photometricOk?'suitable':quality?.issues?.[0]||'not yet assessed'}</p><label className="access-choice"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> I consent to gentle screen colour changes.</label>{captureError&&<p role="alert" className="save-error">{captureError}</p>}</>}
      <div className="controls">{!running&&!report&&<><button className="secondary" onClick={prepareCamera} disabled={preparing||cameraReady}>{preparing?'Preparing camera...':cameraReady?'Camera ready':'Prepare camera'}</button><button className="primary" onClick={()=>start(true)} disabled={!consent||!cameraReady}>Start Fullscreen Verification</button><button className="secondary" onClick={()=>start(false)} disabled={!cameraReady}>Use non-illumination alternative</button></>}{running&&<button className="secondary" onClick={cancel}>Cancel verification</button>}</div>
    </section><aside className="side-panel"><div className="side-head"><span className="step-label">EVIDENCE AS COLLECTED</span></div><h3>Verification progress</h3><p>Each check updates when camera observations or analysis results are available.</p><ol className="verification-progress">{CHECKS.map(([key,label])=><li key={key}><span className={`check-state ${progress[key].status}`}>{progress[key].status.replaceAll('_',' ')}</span><div><strong>{label}</strong><small>{progress[key].detail||'Waiting to start'}</small></div></li>)}</ol><button className="intel-toggle" onClick={()=>setShowIntel(x=>!x)}>{showIntel?'Hide':'View'} evidence details ↗</button></aside></div>
    {showIntel&&<section className="intel-panel"><div className="intel-heading"><div><span className="step-label">DEVELOPER / REVIEWER VIEW</span><h2>Measured evidence</h2></div><label><input type="checkbox" checked={showRegions} onChange={e=>setShowRegions(e.target.checked)}/> Show facial regions</label></div>
      <p>Model: {MODEL_VERSION} · State: {modelState}. Issued illumination: {stageView.map(stage=>stage.color).join(' → ')||'None yet'}{report?' · Complete sequence: '+(report.moduleSpecificData.photometricChallenge?.colors?.join(' → ')||'Not selected'):''}.</p>
      <p>Capture quality: {(report?.moduleSpecificData.captureEvidence?.lastQuality||quality)?.photometricOk?'Suitable latest frame':(report?.moduleSpecificData.captureEvidence?.lastQuality||quality)?.issues?.join(', ')||'Awaiting frame'} · Frame observations: {samplesSeen} · Face tracking: {progress.face.detail||'Pending'}</p>
      <div className="photo-evidence-grid">{REGIONS.map(([key,label])=><div className="metric" key={key}><small>{label}</small><strong>{regionView[key]||'Tracking pending'}</strong><span>{report?.moduleSpecificData.photometricAnalysis?.regions?.[key]?.reason||'Measured from suitable tracked frames'}</span></div>)}</div>
      {liveEvidence.length>0&&<div className="live-response"><h4>Expected illumination and measured facial chromaticity</h4><p>Dots show normalized camera RGB from the forehead, or the first valid region. Dashed lines show the requested screen channels; vertical lines mark stage changes.</p><svg viewBox="0 0 600 150" role="img" aria-label="Expected illumination and measured normalized facial colour response"><line x1="0" y1="148" x2="600" y2="148" stroke="#9cb3a6"/>{liveEvidence.map((entry,index)=>index>0&&entry.index!==liveEvidence[index-1].index&&<line key={`stage-${index}`} x1={index*600/Math.max(1,liveEvidence.length-1)} x2={index*600/Math.max(1,liveEvidence.length-1)} y1="0" y2="148" stroke="#779186" strokeDasharray="2 3"/>)}{[0,1,2].map(channel=><g key={channel}><polyline fill="none" stroke={['#c74c46','#368457','#3b70b8'][channel]} strokeWidth="2" strokeDasharray="5 3" points={liveEvidence.map((entry,index)=>(index*600/Math.max(1,liveEvidence.length-1))+','+(145-entry.expected[channel]*130)).join(' ')}/>{liveEvidence.map((entry,index)=>entry.chromaticity&&<circle key={index} cx={index*600/Math.max(1,liveEvidence.length-1)} cy={145-entry.chromaticity[channel]*130} r="2.5" fill={['#c74c46','#368457','#3b70b8'][channel]}/>)}</g>)}</svg><small>Dashed: requested red / green / blue channel · Dots: facial r / g / b chromaticity</small>{!liveEvidence.some(entry=>entry.chromaticity)&&<p>No valid facial RGB measurement was available in these sampled frames.</p>}</div>}
      {report&&<><p>Assessment: {report.verificationStatus} · Risk: {report.riskScore??'not assessed'} · Confidence: {report.confidenceScore??'not assessed'} · Action: {report.recommendedAction.replaceAll('_',' ')}</p><p>Valid frames: {analysis?.validFrames??0} · Tracked regions: {analysis?.measuredRegions??0} · Responsive regions: {analysis?.supportingRegions??0} · Correlation: {safeNumber(analysis?.temporal?.correlation)} · Estimated delay: {analysis?.temporal?.estimatedDelayMs??'—'} ms</p>
        <p>Capture: {report.moduleSpecificData.captureEvidence?.captureMode?.replaceAll('_',' ')||'unknown'} · Captured frames: {report.moduleSpecificData.captureEvidence?.capturedFrames??0} · Analyzed frames: {report.moduleSpecificData.captureEvidence?.validAnalyzedFrames??0} · Processing FPS: {report.moduleSpecificData.captureEvidence?.effectiveFps??'unavailable'} · Camera: {report.moduleSpecificData.captureEvidence?.camera?.resolution?.width??'—'} × {report.moduleSpecificData.captureEvidence?.camera?.resolution?.height??'—'}</p>
        <p>Camera controls: exposure {report.moduleSpecificData.captureEvidence?.camera?.exposureControlAvailable?'reported available':'unavailable or unreported'}; white balance {report.moduleSpecificData.captureEvidence?.camera?.whiteBalanceControlAvailable?'reported available':'unavailable or unreported'}. Feasibility: {report.moduleSpecificData.captureEvidence?.feasibility?.status||'not assessed'}.</p>
        <div className="region-table-wrap"><table className="region-table"><thead><tr><th>Region</th><th>Frames</th><th>Baseline RGB</th><th>Noise</th><th>SNR</th><th>Correlation</th><th>Delay</th><th>Signal quality</th><th>Assessment</th></tr></thead><tbody>{Object.entries(analysis?.regions||{}).map(([name,region])=><tr key={name}><th>{name}</th><td>{region.validFrames??0}</td><td>{region.baselineRgb?.map(v=>Math.round(v)).join(' / ')||'—'}</td><td>{Array.isArray(region.baselineNoise)?region.baselineNoise.map(v=>safeNumber(v)).join(' / '):safeNumber(region.baselineNoise)}</td><td>{safeNumber(region.signalToNoise)}</td><td>{safeNumber(region.temporalCorrelation)}</td><td>{region.estimatedDelayMs??'—'} ms</td><td>{region.signalQuality||'unavailable'}</td><td>{region.status}</td></tr>)}</tbody></table></div>
        <div className="photo-evidence-grid">{Object.entries(analysis?.regions||{}).map(([name,region])=><div className="metric" key={name}><small>{name}</small><strong>{region.status}</strong><span>Median colour contrast: {safeNumber(region.medianContrast)}</span></div>)}</div>
        <div className="photo-bars">{(analysis?.stageSummary||[]).map(s=><div key={s.index}><small>{s.color}</small><div style={{width:`${Math.min(100,s.validFrames*12)}%`}}/><span>{s.validFrames} valid frames</span></div>)}</div>
        <h4>Expected colour vs measured forehead response</h4><div className="photo-response-chart">{(analysis?.regions?.forehead?.stages||[]).map(stage=><div key={stage.index}><small>{stage.color}</small>{stage.delta.map((value,c)=><span key={c} title={`${['Red','Green','Blue'][c]} chromaticity change: ${value}`} style={{height:`${Math.max(2,Math.min(44,Math.abs(value)*900))}px`,background:['#bd514b','#4b966c','#557fbd'][c],opacity:value<0?0.4:1}}/>)}<em>{safeNumber(stage.contrast)}</em></div>)}</div>
        <p>Passive frames: {report.moduleSpecificData.passiveModelAssessment.frameCount||0} · Median manipulation output: {safeNumber(report.moduleSpecificData.passiveModelAssessment.medianManipulatedScore)}</p>
        <div className="photo-evidence-grid">{(report.moduleSpecificData.passiveModelAssessment.predictions||[]).map((prediction,i)=><div className="metric" key={i}><small>MODEL FRAME {i+1}</small><strong>Deepfake output {safeNumber(prediction.manipulatedScore)}</strong><span>Inference {prediction.inferenceMs??'—'} ms</span></div>)}</div>
        <p>Stage timing (monotonic ms; render and transition are browser estimates): {(report.moduleSpecificData.photometricChallenge?.stages||[]).map(s=>`${s.index} ${s.color}: requested ${Math.round(s.requestedAt??s.startAt)}, rendered ~${Math.round(s.estimatedRenderedAt??s.startAt)}, settled ~${Math.round(s.transitionCompleteAt??s.startAt)}, ended ${Math.round(s.endedAt)}, duration ${Math.round(s.endedAt-s.startAt)}`).join(' · ')||'not applicable'}</p>
        <p>Repeated colour agreement: {(analysis?.repeatConsistency||[]).map(entry=>`${entry.region} ${entry.color}: ${entry.status} (${safeNumber(entry.range)})`).join(' · ')||'unavailable'} · Final neutral drift: {(analysis?.neutralDrift||[]).map(entry=>`${entry.region}: ${entry.status} (${safeNumber(entry.magnitude)})`).join(' · ')||'unavailable'}</p>
        <p>{report.limitations.join(' · ')}</p></>}
      <p>Browser capture and screen timing can be manipulated. These measurements are supporting evidence, not proof of physical authenticity.</p>
      {!running&&<div className="upload-lab"><h4>Independent uploaded-media test</h4><p>Authorized image or video only. Analyzed locally with the pretrained classifier; active illumination is not applicable and this result is not submitted to onboarding.</p><input type="file" accept="image/*,video/*" onChange={e=>analyzeUpload(e.target.files?.[0])}/>{uploadState&&<p>{uploadState.error||uploadState.status} {uploadState.result&&`· ${uploadState.result.frameCount} valid frames · median manipulated output ${safeNumber(uploadState.result.medianManipulatedScore)} · ${uploadState.result.status}`}</p>}</div>}
    </section>}
    <div ref={lightRef} className="photometric-fullscreen" role="group" aria-label={`Gentle ${light} screen illumination`} aria-hidden={!fullscreenActive}>
      <p className="fullscreen-instruction">Keep your face toward the screen</p><button className="fullscreen-cancel" type="button" onClick={cancel} tabIndex={fullscreenActive?0:-1} aria-label="Cancel illumination verification">Cancel</button>
    </div>
    <canvas ref={measureRef} hidden/>
  </>;
}
