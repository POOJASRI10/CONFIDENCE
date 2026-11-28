'use client';

import {useEffect,useRef,useState} from 'react';
import {buildDataConsistencyResult} from '../lib/data-consistency/result.js';
import {buildFabricationResult} from '../lib/data-fabrication/result.js';

const STEPS=['Preparing applicant information','Reading and comparing document details','Saving verification result'];
const fieldNames={name:'Full name',dob:'Date of birth',id_number:'Document number',address:'Address'};
const viewValue=(field,value)=>field==='id_number'&&value?`••••${String(value).replace(/\W/g,'').slice(-4)}`:value||'Unavailable';

export default function DataConsistencyVerification({verificationContext,existingResult,onBegin,onCompleted,onFailure,onFabricationCompleted,onFabricationFailure,onAcknowledge}){
  const existing=verificationContext.applicantDetails||{};
  const [form,setForm]=useState({fullName:existing.fullName||'',dateOfBirth:existing.dateOfBirth||'',gender:existing.gender||'',
    address:existing.address||'',postalCode:existing.postalCode||'',documentType:existing.documentType||'pan',documentNumber:existing.documentNumber||''});
  const [file,setFile]=useState(null),[step,setStep]=useState(-1),[busy,setBusy]=useState(false),[error,setError]=useState(''),[saveWarning,setSaveWarning]=useState('');
  const [extraction,setExtraction]=useState(null),[comparison,setComparison]=useState(null),[fabrication,setFabrication]=useState(null),[result,setResult]=useState(existingResult||null);
  const attempt=useRef(0),token=useRef(null);
  useEffect(()=>()=>{attempt.current++;},[]);
  const change=(key,value)=>setForm(previous=>({...previous,[key]:value}));
  const run=async event=>{
    event.preventDefault();if(busy)return;
    setError('');setSaveWarning('');setResult(null);setExtraction(null);setComparison(null);setFabrication(null);
    if(!file||!['image/png','image/jpeg'].includes(file.type)||file.size>8*1024*1024){setError('Choose a PNG or JPEG document image below 8 MB.');return;}
    if(!form.fullName.trim()||!form.dateOfBirth||!form.documentNumber.trim()){setError('Enter the applicant name, date of birth, and document number.');return;}
    const current=++attempt.current;setBusy(true);setStep(0);
    const details={...form};let executionId,fabricationId;
    try{
      const started=onBegin(details);executionId=started.consistencyId;fabricationId=started.fabricationId;token.current=executionId;
      const startedAt=new Date().toISOString();
      const upload=new FormData();upload.set('file',file);upload.set('docType',form.documentType);
      upload.set('applicationId',verificationContext.applicationId);
      for(const key of ['fullName','dateOfBirth','documentNumber','gender','address','postalCode'])upload.set(key,form[key]||'');
      setStep(1);
      const verifiedResponse=await fetch('/api/data-consistency/verify',{method:'POST',body:upload,cache:'no-store'});
      const verified=await verifiedResponse.json();
      if(!verifiedResponse.ok)throw new Error(verified.error||'Document could not be verified.');
      if(current!==attempt.current)return;
      const {extraction:extracted,comparison:compared}=verified;
      extracted.docType=form.documentType;setExtraction(extracted);setComparison(compared);setStep(2);
      if(verified.fabrication){
        try{
          const fabricationResult=buildFabricationResult({context:verificationContext,executionId:fabricationId,startedAt,
            report:verified.fabrication,documentHash:extracted.documentHash});
          await onFabricationCompleted(fabricationId,fabricationResult);
          setFabrication(fabricationResult);
        }catch(cause){onFabricationFailure(fabricationId,cause);}
      }else onFabricationFailure(fabricationId,new Error(verified.fabricationError||'Image analysis unavailable.'));
      const standardized=buildDataConsistencyResult({context:{...verificationContext,applicantDetails:details},executionId,report:compared,extraction:extracted,startedAt});
      const completed=await onCompleted(executionId,standardized);
      if(current!==attempt.current)return;
      setResult(standardized);setSaveWarning(completed?.persistenceError?`Assessment completed, but saving failed: ${completed.persistenceError}`:'');token.current=null;
    }catch(cause){
      if(current===attempt.current){setError(cause.message||'Verification could not be completed.');if(executionId)onFailure(executionId,cause);token.current=null;}
    }finally{if(current===attempt.current)setBusy(false);}
  };
  const rows=result?.moduleSpecificData.fieldComparisons||[];
  return <section className="consistency-page">
    <div className="eyebrow">SIGNALS 03–04 / DOCUMENT VERIFICATION</div>
    <h1>Compare your details with your document.</h1>
    <p className="consistency-intro">Enter the details used for this application and upload a clear image of the selected identity document. Text is read locally by this application, then compared field by field. This check does not establish document authenticity or approve the application.</p>
    {!result&&<form className="consistency-form" onSubmit={run}>
      <div className="consistency-form-grid">
        <label>Document type<select value={form.documentType} onChange={e=>change('documentType',e.target.value)} disabled={busy}><option value="pan">PAN</option><option value="aadhaar">Aadhaar</option><option value="passport">Passport</option><option value="mock_id">Mock ID (testing)</option></select></label>
        <label>Full name<input value={form.fullName} onChange={e=>change('fullName',e.target.value)} autoComplete="name" disabled={busy} required/></label>
        <label>Date of birth<input type="date" value={form.dateOfBirth} onChange={e=>change('dateOfBirth',e.target.value)} disabled={busy} required/></label>
        <label>Document number<input type="password" value={form.documentNumber} onChange={e=>change('documentNumber',e.target.value)} autoComplete="off" disabled={busy} required/></label>
        {form.documentType==='aadhaar'&&<><label>Address<input value={form.address} onChange={e=>change('address',e.target.value)} autoComplete="street-address" disabled={busy}/></label><label>Postal code<input value={form.postalCode} onChange={e=>change('postalCode',e.target.value)} inputMode="numeric" disabled={busy}/></label></>}
        <label>Document image (PNG or JPEG)<input type="file" accept="image/png,image/jpeg" onChange={e=>setFile(e.target.files?.[0]||null)} disabled={busy} required/></label>
      </div>
      <p className="consistency-note">Only fields actually read from the image are compared. Unclear text requests a recapture; no document image is saved in the verification result.</p>
      <button type="submit" disabled={busy}>{busy?'Processing document…':'Verify document details'}</button>
    </form>}
    {step>=0&&<div className="consistency-progress" role="status" aria-live="polite"><strong>{busy?STEPS[step]:result?'Verification completed':'Verification paused'}</strong><ol>{STEPS.map((label,index)=><li key={label} className={index<step?'done':index===step?'current':''}>{label}</li>)}</ol></div>}
    {error&&<p className="consistency-error" role="alert">{error}</p>}
    {saveWarning&&<p className="consistency-error" role="alert">{saveWarning}</p>}
    {extraction&&!result&&<div className="consistency-extraction"><strong>Read from document</strong><p>{Object.keys(extraction.fields).length} field(s) located. {extraction.limitations?.join(' ')}</p></div>}
    {result&&<div className="consistency-result"><span className="step-label">MODULE ASSESSMENT · {result.verificationStatus.toUpperCase()}</span><h2>{result.summary}</h2><p>The results below compare applicant information with text read from this document image. The image and complete document number are not saved.</p>
      {fabrication&&<p><strong>Image fabrication check:</strong> {fabrication.summary}</p>}
      <div className="consistency-table-wrap"><table><thead><tr><th>Field</th><th>Applicant details</th><th>Document details</th><th>Result</th></tr></thead><tbody>{rows.map(row=>{
        const source=comparison?.fields?.find(item=>item.field===row.field);
        return <tr key={row.field}><th scope="row">{fieldNames[row.field]||row.label}</th><td>{viewValue(row.field,source?.entered||row.applicantValue)}</td><td>{viewValue(row.field,source?.document||extraction?.fields?.[row.field]?.value||row.documentValue)}</td><td><span className={`consistency-status ${row.status}`}>{row.status.replaceAll('_',' ')}</span><small>{row.explanation}</small></td></tr>;
      })}</tbody></table></div>
      {result.limitations.length>0&&<p className="consistency-note">{result.limitations.join(' ')}</p>}
      <div className="consistency-actions"><button onClick={onAcknowledge}>Return to onboarding</button><button className="secondary" onClick={()=>{setResult(null);setStep(-1);setFile(null);setComparison(null);setExtraction(null);}}>Compare another image</button></div>
    </div>}
  </section>;
}
