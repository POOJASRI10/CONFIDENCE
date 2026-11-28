import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFabricationResult} from '../lib/data-fabrication/result.js';
import {createRegistry,implementModule} from '../lib/platform/registry.js';
import {createVerificationContext} from '../lib/platform/context.js';
import {validateModuleResult} from '../lib/platform/contract.js';

const context=createVerificationContext({sessionId:'session-f',applicationId:'application-f'});
const registry=createRegistry();
implementModule(registry,{id:'data_fabrication',name:'Data Fabrication Detection',description:'Document image analysis',version:'1.0.0',
  requiredInputs:['sessionId','applicationId'],dependencies:[],executionMode:'interactive_browser'});
const build=report=>buildFabricationResult({context,executionId:'attempt-f',startedAt:new Date().toISOString(),
  report,documentHash:'a'.repeat(64)});

test('measured clean field can pass without asserting document authenticity',()=>{
  const result=build({findings:[{field:'name',verdict:'clean',indicators:[]}],signals:[],score:0});
  assert.equal(result.verificationStatus,'passed');
  assert.equal(validateModuleResult(result,context,registry).valid,true);
  assert.match(result.limitations.join(' '),/do not establish document authenticity/);
});

test('editing indicator escalates and glare alone stays inconclusive',()=>{
  const suspicious=build({findings:[{field:'name',verdict:'edited',indicators:['painted_background']}],
    signals:[{id:'forensic_name',field:'name',points:22,strength:'medium',description:'Image analysis found editing indicators.'}],score:22});
  assert.equal(suspicious.verificationStatus,'suspicious');
  assert.equal(suspicious.recommendedAction,'human_review');
  assert.equal(validateModuleResult(suspicious,context,registry).valid,true);
  const glare=build({findings:[{field:'name',verdict:'no verdict (glare)',indicators:[]}],signals:[],score:0});
  assert.equal(glare.verificationStatus,'inconclusive');
  assert.equal(glare.riskScore,null);
});
