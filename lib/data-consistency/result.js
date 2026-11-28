const LABELS={name:'Full name',dob:'Date of birth',id_number:'Document number',address:'Address',pin_code:'Postal code',gender:'Gender'};
const CRITICAL=new Set(['name','dob','id_number']);
const mask=(field,value)=>{
  if(!value)return 'Unavailable';
  const s=String(value);
  if(field==='id_number')return `••••${s.replace(/\W/g,'').slice(-4)}`;
  if(field==='dob')return s.replace(/\d/g,(digit,index)=>index>=s.length-4?digit:'•');
  if(field==='name')return s.split(/\s+/).map(part=>part.length>1?`${part[0]}•••`:part).join(' ');
  if(field==='address')return 'Address supplied';
  return s;
};
const statusFor=(row,extracted)=>{
  if(!row||!extracted)return 'insufficient_evidence';
  if(extracted.confidence===null||extracted.confidence<0.6||row.verdict==='unreadable')return 'extraction_uncertain';
  if(row.field==='dob'&&/^\d{4}$/.test(extracted.value))return 'possible_match';
  if(row.field==='dob'&&/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(extracted.value)){
    const [first,second]=extracted.value.split(/[/-]/).map(Number);
    if(first<=12&&second<=12&&first!==second)return 'possible_match';
  }
  if(row.field==='name'&&/initial/i.test(`${row.pattern} ${row.explanation}`)&&row.verdict==='match')return 'possible_match';
  if(row.field==='id_number'&&row.verdict!=='match')return 'mismatch';
  if(row.verdict==='match')return row.entered.trim()===row.document.trim()?'exact_match':'normalized_match';
  if(row.verdict==='mismatch')return 'mismatch';
  return 'possible_match';
};

export function buildDataConsistencyResult({context,executionId,report,extraction,startedAt}){
  if(!Array.isArray(report?.fields)||!extraction?.fields||!extraction.documentHash)throw new Error('Invalid document comparison evidence');
  const docType=extraction.docType;
  const required=['name','dob','id_number'];
  if(docType==='aadhaar'&&extraction.fields.address)required.push('address');
  const fields=required.map(field=>{
    const row=report.fields.find(item=>item.field===field);
    const extracted=extraction.fields[field];
    const status=statusFor(row,extracted);
    return {field,label:LABELS[field],status,applicantValue:mask(field,row?.entered||context.applicantDetails?.[{
      name:'fullName',dob:'dateOfBirth',id_number:'documentNumber',address:'address'
    }[field]]),documentValue:mask(field,row?.document||extracted?.value),
      similarityScore:Number.isFinite(row?.match_score)?row.match_score:null,
      extractionConfidence:extracted?.confidence??null,extractionMethod:extracted?.method||null,
      boundingBox:extracted?.bbox||null,comparisonMethod:row?.pattern||null,
      explanation:status==='insufficient_evidence'?'Required document field could not be read.':
        status==='extraction_uncertain'?'Document text could not be read reliably.':
        status==='mismatch'?`${LABELS[field]} differs from the document.`:
        status==='possible_match'?`${LABELS[field]} needs clarification.`:
        status==='normalized_match'?`${LABELS[field]} matches after normalization.`:`${LABELS[field]} matches exactly.`,
      action:status==='mismatch'?'human_review':status==='extraction_uncertain'||status==='insufficient_evidence'?'recapture':status==='possible_match'?'clarify':'continue'};
  });
  const material=fields.some(f=>f.status==='mismatch'&&CRITICAL.has(f.field));
  const unclear=fields.some(f=>['possible_match','extraction_uncertain','insufficient_evidence'].includes(f.status));
  const status=material?'suspicious':unclear?'inconclusive':'passed';
  const completedAt=new Date().toISOString();
  const signals=fields.map(field=>({signalId:`${field.field}_consistency`,name:`${field.label} consistency`,
    status:field.status==='mismatch'?'suspicious':field.status==='insufficient_evidence'||field.status==='extraction_uncertain'||field.status==='possible_match'?'inconclusive':'passed',
    riskScore:null,confidenceScore:null,reason:field.explanation,
    evidence:{field:field.field,status:field.status,similarityScore:field.similarityScore,extractionConfidence:field.extractionConfidence,
      applicantValue:field.applicantValue,documentValue:field.documentValue}}));
  return {schemaVersion:'1.0',moduleId:'data_consistency',moduleVersion:'1.0.0',sessionId:context.sessionId,applicationId:context.applicationId,
    executionStatus:'completed',verificationStatus:status,riskScore:status==='inconclusive'?null:status==='passed'?0:Number.isFinite(report.score)?Math.max(0,Math.min(100,Math.round(report.score))):null,
    confidenceScore:null,summary:status==='suspicious'?'A material difference requires additional verification.':status==='inconclusive'?'Some document fields need clearer evidence or clarification.':'Available document fields match the entered details.',
    signals,riskFlags:fields.filter(f=>f.status==='mismatch').map(f=>`${f.field.toUpperCase()}_MISMATCH`),
    recommendedAction:status==='suspicious'?'human_review':status==='inconclusive'?'recapture':'continue',
    evidenceReferences:[`sha256:${extraction.documentHash}`],
    limitations:[...(extraction.limitations||[]),'OCR and comparison are prototype evidence; document authenticity is not established.'],errors:[],
    metadata:{executionId,startedAt,completedAt,durationMs:Math.max(0,Date.parse(completedAt)-Date.parse(startedAt)),modelVersion:null,policyVersion:'1.0.0'},
    moduleSpecificData:{documentType:docType,fieldComparisons:fields,extractionAssessment:{method:extraction.ocrMethod,overallConfidence:extraction.overallConfidence},
      comparisonAssessment:{source:'confidence Python comparison',sourceScore:Number.isFinite(report.score)?report.score:null},sourceImplementation:'confidence'}};
}
