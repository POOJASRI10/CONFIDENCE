import test from 'node:test';
import assert from 'node:assert/strict';
import {extractDocumentFields} from '../lib/data-consistency/ocr.js';
import {buildDataConsistencyResult} from '../lib/data-consistency/result.js';
import {createVerificationContext} from '../lib/platform/context.js';
import {createRegistry,implementModule} from '../lib/platform/registry.js';
import {validateModuleResult} from '../lib/platform/contract.js';
import {VerificationOrchestrator} from '../lib/platform/orchestrator.js';

const line=(text,confidence=95)=>({text,confidence,bbox:{x0:1,y0:2,x1:100,y1:20}});
const context=createVerificationContext({sessionId:'session-test',applicationId:'application-test',
  applicantDetails:{fullName:'Jane Doe',dateOfBirth:'1990-01-23',documentNumber:'ABCDE1234F'}});
const extraction={docType:'pan',documentHash:'a'.repeat(64),ocrMethod:'Tesseract.js English (local)',overallConfidence:.92,
  limitations:[],fields:{name:{value:'JANE DOE',confidence:.95,method:'tesseract labelled field'},
    dob:{value:'1990-01-23',confidence:.95,method:'tesseract labelled field'},
    id_number:{value:'ABCDE1234F',confidence:.95,method:'tesseract pattern'}}};
const rows=(overrides={})=>['name','dob','id_number'].map(field=>({field,entered:{name:'Jane Doe',dob:'1990-01-23',id_number:'ABCDE1234F'}[field],
  document:extraction.fields[field].value,match_score:1,verdict:'match',pattern:'identical',...overrides[field]}));
const registry=createRegistry();
implementModule(registry,{id:'data_consistency',name:'Data Consistency Verification',description:'Document comparison',version:'1.0.0',
  requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'interactive_browser'});
const build=(report,source=extraction)=>buildDataConsistencyResult({context,executionId:'attempt-1',report,extraction:source,startedAt:new Date().toISOString()});

test('document OCR parser keeps source confidence, location, and only recognized values',()=>{
  const found=extractDocumentFields([line('INCOME TAX DEPARTMENT'),line('Name'),line('JANE DOE',88),
    line('DOB: 23/01/1990',91),line('ABCDE1234F',97)],'pan');
  assert.equal(found.fields.name.value,'JANE DOE');
  assert.equal(found.fields.name.confidence,.88);
  assert.deepEqual(found.fields.name.bbox,{x0:1,y0:2,x1:100,y1:20});
  assert.equal(found.fields.dob.value,'23/01/1990');
  assert.equal(found.fields.id_number.value,'ABCDE1234F');
  assert.equal(found.fields.address,undefined);
});

test('matching fields produce a schema-valid result without raw document number',()=>{
  const result=build({fields:rows(),score:0});
  assert.equal(result.verificationStatus,'passed');
  assert.equal(result.riskScore,0);
  assert.equal(validateModuleResult(result,context,registry).valid,true);
  assert.equal(JSON.stringify(result).includes('ABCDE1234F'),false);
});

test('missing or uncertain OCR remains inconclusive, while ID mismatch is visible',()=>{
  const missing=structuredClone(extraction);delete missing.fields.name;
  assert.equal(build({fields:rows().filter(row=>row.field!=='name'),score:null},missing).verificationStatus,'inconclusive');
  const low=structuredClone(extraction);low.fields.name.confidence=.42;
  assert.equal(build({fields:rows(),score:null},low).moduleSpecificData.fieldComparisons[0].status,'extraction_uncertain');
  const different=build({fields:rows({id_number:{document:'ABCDE1235F',verdict:'minor',match_score:.85}}),score:10});
  assert.equal(different.verificationStatus,'suspicious');
  assert.ok(different.riskFlags.includes('ID_NUMBER_MISMATCH'));
  const dob=build({fields:rows({dob:{document:'1991-01-23',verdict:'mismatch',match_score:0}}),score:35});
  assert.equal(dob.verificationStatus,'suspicious');
  assert.ok(dob.riskFlags.includes('DOB_MISMATCH'));
  const name=build({fields:rows({name:{document:'Other Person',verdict:'mismatch',match_score:.18}}),score:30});
  assert.equal(name.verificationStatus,'suspicious');
});

test('year-only and ambiguous document dates never establish a complete match',()=>{
  for(const value of ['1990','01/02/1990']){
    const source=structuredClone(extraction);source.fields.dob.value=value;
    const result=build({fields:rows({dob:{document:value}}),score:null},source);
    assert.equal(result.verificationStatus,'inconclusive');
  }
});

test('central orchestrator persists one result for the active attempt and rejects stale repeats',async()=>{
  const saved=[];
  const orchestrator=new VerificationOrchestrator(context,registry,{persist:async(_context,result)=>saved.push(result)});
  const {executionId}=orchestrator.beginInteractive('data_consistency');
  const result=buildDataConsistencyResult({context,executionId,report:{fields:rows(),score:0},extraction,
    startedAt:new Date().toISOString()});
  await orchestrator.complete('data_consistency',executionId,result);
  assert.equal(orchestrator.snapshot().modules.data_consistency.verificationStatus,'passed');
  assert.equal(saved.length,1);
  await assert.rejects(orchestrator.complete('data_consistency',executionId,result),/Stale or duplicate/);
});
