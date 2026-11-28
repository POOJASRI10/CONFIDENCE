import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createWorker } from 'tesseract.js';
import englishData from '@tesseract.js-data/eng';

const workerPath=join(process.cwd(),'node_modules','tesseract.js','src','worker-script','node','index.js');

const datePattern=/\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{1,2}-\d{1,2})\b/;
const idPatterns={
  pan:/\b[A-Z]{5}\d{4}[A-Z]\b/i,
  aadhaar:/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/,
  passport:/\b[A-Z]\d{7,8}\b/i,
  mock_id:/\b[A-Z0-9]{8,16}\b/i
};
const heading=/^(?:GOVERNMENT|GOVT|INDIA|INCOME TAX|DEPARTMENT|AADHAAR|UNIQUE IDENTIFICATION|PERMANENT ACCOUNT|PASSPORT|REPUBLIC|SIGNATURE|MALE|FEMALE|DOB|DATE OF BIRTH|ADDRESS|NAME)\b/i;

export function extractDocumentFields(lines,docType){
  const fields={},limitations=[];
  const clean=lines.map(line=>({text:String(line.text||'').trim(),confidence:line.confidence,bbox:line.bbox})).filter(line=>line.text);
  const set=(key,value,line,method)=>{
    if(!value||fields[key])return;
    fields[key]={value:value.trim(),confidence:Number.isFinite(line.confidence)?Math.max(0,Math.min(1,line.confidence/100)):null,
      bbox:line.bbox||null,method,limitations:[]};
  };
  for(let i=0;i<clean.length;i++){
    const line=clean[i],text=line.text;
    const id=text.match(idPatterns[docType]||/a^/);
    if(id)set('id_number',id[0],line,'tesseract pattern');
    if(/\b(?:DOB|D[.O0]B|DATE OF BIRTH|BIRTH DATE)\b/i.test(text)){
      const onLine=text.match(datePattern);
      if(onLine)set('dob',onLine[0],line,'tesseract labelled field');
      else if(clean[i+1]?.text.match(datePattern))set('dob',clean[i+1].text.match(datePattern)[0],clean[i+1],'tesseract adjacent label');
      else if(docType==='aadhaar'){
        const year=text.match(/\b(?:YOB|YEAR OF BIRTH)\s*[:/-]?\s*(\d{4})\b/i);
        if(year)set('dob',year[1],line,'tesseract year-only field');
      }
    }
    if(/^\s*(?:NAME|HOLDER(?:'S)? NAME)\s*[:.-]?\s*/i.test(text)){
      const inline=text.replace(/^\s*(?:NAME|HOLDER(?:'S)? NAME)\s*[:.-]?\s*/i,'').trim();
      const candidate=inline||clean[i+1]?.text||'';
      if(/^[A-Za-z][A-Za-z .'-]{3,}$/.test(candidate)&&!heading.test(candidate))set('name',candidate,inline?line:clean[i+1],'tesseract labelled field');
    }
    if(/^\s*(?:ADDRESS|ADDR)\s*[:.-]?/i.test(text)){
      const parts=[text.replace(/^\s*(?:ADDRESS|ADDR)\s*[:.-]?\s*/i,'').trim(),clean[i+1]?.text||'',clean[i+2]?.text||''].filter(Boolean);
      if(parts.length)set('address',parts.join(' '),line,'tesseract labelled field');
    }
  }
  if(!fields.name)limitations.push('Name was not located by a reliable label; recapture or provide trusted structured extraction.');
  if(!fields.dob)limitations.push('Date of birth was not located by a reliable label.');
  if(!fields.id_number)limitations.push('Document number was not recognized.');
  if(clean.length===0)limitations.push('No readable text was detected.');
  return {fields,limitations};
}

export async function readDocumentImage(bytes,docType){
  const worker=await createWorker('eng',1,{langPath:englishData.langPath,workerPath});
  try{
    const {data}=await worker.recognize(bytes,{}, {blocks:true});
    const lines=(data.blocks||[]).flatMap(block=>(block.paragraphs||[]).flatMap(paragraph=>paragraph.lines||[]));
    const extracted=extractDocumentFields(lines,docType);
    return {...extracted,documentHash:createHash('sha256').update(bytes).digest('hex'),
      ocrMethod:'Tesseract.js English (local)',overallConfidence:Number.isFinite(data.confidence)?data.confidence/100:null};
  }finally{await worker.terminate();}
}
