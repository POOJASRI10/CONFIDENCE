'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Verification from './Verification.jsx';
import DeepfakeVerification from './DeepfakeVerification.jsx';
import DataConsistencyVerification from './DataConsistencyVerification.jsx';
import { createVerificationContext } from '../lib/platform/context.js';
import { moduleRegistry,implementModule } from '../lib/platform/registry.js';
import { VerificationOrchestrator } from '../lib/platform/orchestrator.js';
import { adaptLivenessResult } from '../lib/platform/liveness-adapter.js';
import { saveModuleResult, persistenceMode } from '../lib/persistence.js';
import { assessOverall } from '../lib/platform/overall.js';
import { buildVelocityResult } from '../lib/velocity/result.js';

if(!moduleRegistry.get('deepfake')?.implemented) implementModule(moduleRegistry,{
  id:'deepfake',name:'Photometric Deepfake Defense',description:'Pretrained image analysis and optional screen-light response',
  version:'1.0.0',requiredInputs:['sessionId','applicationId','consent'],dependencies:[],executionMode:'interactive_browser'
});
if(!moduleRegistry.get('data_consistency')?.implemented) implementModule(moduleRegistry,{
  id:'data_consistency',name:'Data Consistency Verification',description:'Compare entered identity details with document text',
  version:'1.0.0',requiredInputs:['sessionId','applicationId','applicantDetails','evidenceReferences'],
  dependencies:[],executionMode:'interactive_browser'
});
if(!moduleRegistry.get('data_fabrication')?.implemented) implementModule(moduleRegistry,{
  id:'data_fabrication',name:'Data Fabrication Detection',description:'Checks document image editing and fabrication indicators',
  version:'1.0.0',requiredInputs:['sessionId','applicationId','evidenceReferences'],dependencies:[],executionMode:'interactive_browser'
});
if(!moduleRegistry.get('velocity_analysis')?.implemented) implementModule(moduleRegistry,{
  id:'velocity_analysis',name:'Velocity Intelligence',description:'Checks repeat applications from the same browser and available network source',
  version:'1.0.0',requiredInputs:['sessionId','applicationId','deviceContext'],dependencies:[],executionMode:'backend_api'
},async(input,{executionId})=>{
  const startedAt=new Date().toISOString();
  const response=await fetch('/api/velocity/verify',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({sessionId:input.sessionId,applicationId:input.applicationId,deviceId:input.deviceContext.id}),cache:'no-store'});
  const report=await response.json();
  if(!response.ok)throw new Error(report.error||'Velocity check could not run.');
  return buildVelocityResult({context:input,executionId,startedAt,report});
});

export default function Onboarding() {
  const orchestratorRef=useRef(null), executionRef=useRef(null),fabricationRef=useRef(null);
  const [snapshot,setSnapshot]=useState(null), [stage,setStage]=useState('overview'), [notice,setNotice]=useState('');

  const newSession=useCallback(()=>{
    let deviceId=localStorage.getItem('presence-device-id');
    if(!deviceId){deviceId=crypto.randomUUID();localStorage.setItem('presence-device-id',deviceId);}
    const context=createVerificationContext({deviceContext:{id:deviceId}});
    orchestratorRef.current=new VerificationOrchestrator(context,moduleRegistry,{
      persist:saveModuleResult,onChange:setSnapshot
    });
    executionRef.current=null;fabricationRef.current=null;
    setSnapshot(orchestratorRef.current.snapshot()); setStage('overview'); setNotice('');
  },[]);
  useEffect(()=>{newSession()},[newSession]);

  const beginLiveness=useCallback(()=>{
    const started=orchestratorRef.current.beginInteractive('liveness');
    executionRef.current=started.executionId;
    return started.executionId;
  },[]);
  const completeLiveness=useCallback(async(legacy)=>{
    const token=executionRef.current;
    if (!token) throw new Error('No active liveness execution');
    const result=adaptLivenessResult(orchestratorRef.current.context,legacy,token);
    try {
      const completed=await orchestratorRef.current.complete('liveness',token,result);
      setNotice(completed.persistenceError ? `Liveness completed, but saving failed: ${completed.persistenceError}` : 'Liveness assessment saved as one module result.');
    } catch(error) {
      orchestratorRef.current.fail('liveness',token,error);
      setNotice(`Liveness result could not be accepted: ${error.message}`);
    }
    executionRef.current=null; setStage('overview');
  },[]);
  const cancelLiveness=useCallback(()=>{
    if (executionRef.current) orchestratorRef.current.cancel('liveness',executionRef.current);
    executionRef.current=null; setStage('overview'); setNotice('Presence check cancelled.');
  },[]);
  const failLiveness=useCallback(error=>{
    if (executionRef.current) orchestratorRef.current.fail('liveness',executionRef.current,error);
    executionRef.current=null; setNotice(`Presence check interrupted: ${error}`);
  },[]);
  const beginDeepfake=useCallback(()=>{
    const started=orchestratorRef.current.beginInteractive('deepfake');
    executionRef.current=started.executionId;
    return started.executionId;
  },[]);
  const completeDeepfake=useCallback(async(result)=>{
    const token=executionRef.current;
    if(!token)throw new Error('No active deepfake execution');
    try{
      const completed=await orchestratorRef.current.complete('deepfake',token,result);
      setNotice(completed.persistenceError?`Deepfake assessment completed, but saving failed: ${completed.persistenceError}`:'Deepfake assessment saved as an independent module result.');
      executionRef.current=null;
      return completed;
    }catch(error){
      orchestratorRef.current.fail('deepfake',token,error);
      executionRef.current=null;
      setNotice(`Deepfake result could not be accepted: ${error.message}`);
      throw error;
    }
  },[]);
  const acknowledgeDeepfake=useCallback(()=>setStage('overview'),[]);
  const cancelDeepfake=useCallback(()=>{
    if(executionRef.current)orchestratorRef.current.cancel('deepfake',executionRef.current);
    executionRef.current=null;setStage('overview');setNotice('Deepfake check cancelled.');
  },[]);
  const failDeepfake=useCallback(error=>{
    if(executionRef.current)orchestratorRef.current.fail('deepfake',executionRef.current,error);
    executionRef.current=null;setNotice(`Deepfake check interrupted: ${error}`);
  },[]);
  const beginDataConsistency=useCallback(details=>{
    const orchestrator=orchestratorRef.current;
    orchestrator.context={...orchestrator.context,applicantDetails:details};
    setSnapshot(orchestrator.snapshot());
    const started=orchestrator.beginInteractive('data_consistency');
    const fabrication=orchestrator.beginInteractive('data_fabrication');
    executionRef.current=started.executionId;
    fabricationRef.current=fabrication.executionId;
    return {consistencyId:started.executionId,fabricationId:fabrication.executionId};
  },[]);
  const completeDataFabrication=useCallback(async(token,result)=>{
    const completed=await orchestratorRef.current.complete('data_fabrication',token,result);
    fabricationRef.current=null;
    return completed;
  },[]);
  const failDataFabrication=useCallback((token,error)=>{
    orchestratorRef.current.fail('data_fabrication',token,error);
    fabricationRef.current=null;
  },[]);
  const completeDataConsistency=useCallback(async(token,result)=>{
    const completed=await orchestratorRef.current.complete('data_consistency',token,result);
    executionRef.current=null;
    setNotice(completed.persistenceError?`Data consistency completed, but saving failed: ${completed.persistenceError}`:'Data consistency result saved.');
    if(orchestratorRef.current.modules.get('velocity_analysis')?.executionStatus!=='completed')
      await orchestratorRef.current.runModule('velocity_analysis');
    return completed;
  },[]);
  const cancelDataConsistency=useCallback(()=>{
    if(executionRef.current)orchestratorRef.current.cancel('data_consistency',executionRef.current);
    if(fabricationRef.current)orchestratorRef.current.cancel('data_fabrication',fabricationRef.current);
    fabricationRef.current=null;
    executionRef.current=null;setStage('overview');setNotice('Data consistency check cancelled.');
  },[]);
  const failDataConsistency=useCallback((token,error)=>{
    orchestratorRef.current.fail('data_consistency',token,error);
    if(fabricationRef.current)orchestratorRef.current.fail('data_fabrication',fabricationRef.current,error);
    fabricationRef.current=null;
    executionRef.current=null;
  },[]);
  const runAutomated=useCallback(async(moduleId)=>{
    try {
      const result=await orchestratorRef.current.runModule(moduleId);
      setNotice(result?`${moduleId.replaceAll('_',' ')} completed as a separate module result.`:`${moduleId.replaceAll('_',' ')} could not complete; see its execution status.`);
    } catch(error) { setNotice(`Module could not start: ${error.message}`); }
  },[]);

  const context=snapshot?.context;
  const liveness=snapshot?.modules?.liveness;
  const result=liveness?.result;
  const deepfakeResult=snapshot?.modules?.deepfake?.result;
  const entries=[...moduleRegistry.values()].filter(entry=>entry.implemented);
  const implementedCount=entries.length;
  const overall=assessOverall(snapshot?.modules,moduleRegistry);
  const completedCount=overall.completedCount;
  return <main className="app-shell">
    <header className="topbar"><div className="brand"><span className="brand-mark">◈</span><span>PRESENCE<span className="brand-light"> / IDENTITY</span></span></div><div className="top-right"><span className="secure-pill">● &nbsp; PRIVATE SESSION</span><span className="module-label">DIGITAL ONBOARDING · PROTOTYPE</span></div></header>
    <div className="content">
      {stage==='overview' ? <>
        <section className="intro platform-intro"><div className="eyebrow">IDENTITY ASSURANCE / ONBOARDING</div><h1>Verify with <em>confidence.</em></h1><p>Independent checks contribute evidence to one onboarding session. Completing a presence check does not verify the entire identity.</p></section>
        <section className="platform-summary"><div><span className="step-label">APPLICATION WORKFLOW</span><h2>{completedCount?'Evidence collected':'Verification stages'}</h2><p>{completedCount} of {overall.requiredCount} required module results collected.</p></div><span className="state-badge">{overall.decision.replaceAll('_',' ').toUpperCase()}</span></section>
        <section className="overall-assessment" aria-label="Overall verification assessment"><span className="step-label">UNIFIED RISK ASSESSMENT</span><h2>{overall.decision==='approve'?'Approve':overall.decision==='human_review'?'Human Review':'Re-verification Required'}</h2><p>Highest observed module risk: {overall.riskScore===null?'not assessed':`${overall.riskScore}/100`} ({overall.riskCoverage}/{overall.requiredCount} scored) · Available evidence confidence: {overall.confidenceScore===null?'not assessed':`${overall.confidenceScore}/100`} ({overall.confidenceCoverage}/{overall.requiredCount} scored).</p><ul>{overall.reasons.map((reason,index)=><li key={index}>{reason}</li>)}</ul></section>
        {notice && <div className="platform-notice" role="status">{notice}</div>}
        <div className="module-heading"><div><span className="step-label">EVIDENCE MODULES</span><h2>Verification capabilities</h2></div><span className="module-count">{implementedCount} IMPLEMENTED</span></div>
        <div className="module-grid">{entries.map((entry,index)=>{
          const status=snapshot?.modules?.[entry.id];
          return <article className={`module-card ${entry.implemented?'available':''}`} key={entry.id}>
            <div className="module-card-top"><span className="module-number">{String(index+1).padStart(2,'0')}</span><span className={`implementation-pill ${entry.implemented?'implemented':''}`}>{entry.implemented?'IMPLEMENTED':'COMING SOON'}</span></div>
            <h3>{entry.name}</h3><p>{status?.result?.summary || entry.description}</p>
            <div className="module-card-bottom"><span>Execution: <b>{status?.executionStatus || (entry.implemented?'pending':'unavailable')}</b></span>{entry.id==='liveness' && status?.executionStatus!=='completed' && <button onClick={()=>{setStage('liveness');setNotice('')}}>Open check →</button>}{entry.id==='deepfake' && status?.executionStatus!=='completed' && <button onClick={()=>{setStage('deepfake');setNotice('')}}>Open check →</button>}{['data_consistency','data_fabrication'].includes(entry.id) && <button onClick={()=>{setStage('data_consistency');setNotice('')}}>Open check →</button>}{entry.id!=='liveness' && entry.id!=='deepfake' && entry.id!=='data_consistency' && entry.id!=='data_fabrication' && entry.implemented && entry.enabled && entry.executionMode!=='interactive_browser' && status?.executionStatus!=='completed' && status?.executionStatus!=='running' && <button onClick={()=>runAutomated(entry.id)}>Run module →</button>}</div>
          </article>;
        })}</div>
        {result && <section className="module-result-summary"><div><span className="step-label">LIVENESS MODULE RESULT</span><h2>{result.verificationStatus==='passed'?'Presence evidence collected':'Additional presence verification needed'}</h2><p>{result.summary}</p><small>Module risk score: {result.riskScore===null?'not assessed':`${result.riskScore}/100`} · Confidence: {result.confidenceScore===null?'not assessed':`${result.confidenceScore}/100`} · Recommended action: {result.recommendedAction.replaceAll('_',' ')}</small></div><button className="secondary" onClick={()=>{const blob=new Blob([JSON.stringify(result,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`module-liveness-${context.sessionId}.json`;a.click();URL.revokeObjectURL(a.href)}}>Download module JSON</button></section>}
        {deepfakeResult && <section className="module-result-summary"><div><span className="step-label">DEEPFAKE MODULE RESULT</span><h2>{deepfakeResult.verificationStatus==='passed'?'Supporting media evidence collected':'Additional media review needed'}</h2><p>{deepfakeResult.summary}</p><small>Module risk score: {deepfakeResult.riskScore===null?'not assessed':`${deepfakeResult.riskScore}/100`} · Confidence: {deepfakeResult.confidenceScore===null?'not assessed':`${deepfakeResult.confidenceScore}/100`} · Recommended action: {deepfakeResult.recommendedAction.replaceAll('_',' ')}</small></div><button className="secondary" onClick={()=>{const blob=new Blob([JSON.stringify(deepfakeResult,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`module-deepfake-${context.sessionId}.json`;a.click();URL.revokeObjectURL(a.href)}}>Download module JSON</button></section>}
        {snapshot?.modules?.data_consistency?.result && <section className="module-result-summary"><div><span className="step-label">DATA CONSISTENCY MODULE RESULT</span><h2>{snapshot.modules.data_consistency.result.summary}</h2><p>Document field comparison saved under this onboarding session.</p></div><button className="secondary" onClick={()=>setStage('data_consistency')}>View comparison</button></section>}
        {['data_fabrication','velocity_analysis'].map(id=>snapshot?.modules?.[id]?.result&&<section className="module-result-summary" key={id}><div><span className="step-label">{moduleRegistry.get(id).name.toUpperCase()} RESULT</span><h2>{snapshot.modules[id].result.summary}</h2><small>Risk: {snapshot.modules[id].result.riskScore===null?'not assessed':`${snapshot.modules[id].result.riskScore}/100`} · Confidence: {snapshot.modules[id].result.confidenceScore===null?'not assessed':`${snapshot.modules[id].result.confidenceScore}/100`} · Action: {snapshot.modules[id].result.recommendedAction.replaceAll('_',' ')}</small></div></section>)}
        <div className="session-footer"><span>Session: {context?.sessionId || 'initializing'} · Storage: {persistenceMode}</span><button className="text-btn" onClick={newSession}>Start a new onboarding session</button></div>
      </> : context && <><div className="stage-nav"><button onClick={stage==='liveness'?cancelLiveness:stage==='deepfake'?cancelDeepfake:cancelDataConsistency}>← Back to onboarding</button><span>{stage==='liveness'?'ONBOARDING / 01 LIVENESS DETECTION':stage==='deepfake'?'ONBOARDING / 02 PHOTOMETRIC DEEPFAKE DEFENSE':'ONBOARDING / 03–04 DOCUMENT VERIFICATION'}</span></div>{stage==='liveness'?<Verification verificationContext={context} onBegin={beginLiveness} onCompleted={completeLiveness} onCancel={cancelLiveness} onFailure={failLiveness}/>:stage==='deepfake'?<DeepfakeVerification verificationContext={context} onBegin={beginDeepfake} onCompleted={completeDeepfake} onCancel={cancelDeepfake} onFailure={failDeepfake} onAcknowledge={acknowledgeDeepfake}/>:<DataConsistencyVerification verificationContext={context} existingResult={snapshot?.modules?.data_consistency?.result} onBegin={beginDataConsistency} onCompleted={completeDataConsistency} onFailure={failDataConsistency} onFabricationCompleted={completeDataFabrication} onFabricationFailure={failDataFabrication} onAcknowledge={()=>setStage('overview')}/>}</>}
      <footer><span>◈ &nbsp; PRESENCE / IDENTITY</span><span>AI DEEPFAKE & SYNTHETIC IDENTITY DEFENSE · PROTOTYPE</span></footer>
    </div>
  </main>;
}
