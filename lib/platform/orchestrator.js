import { projectContext } from './context.js';
import { validateModuleResult } from './contract.js';

export class VerificationOrchestrator {
  constructor(context, registry, {persist = async()=>{}, onChange = ()=>{}} = {}) {
    this.context=context; this.registry=registry; this.persist=persist; this.onChange=onChange;
    this.modules=new Map(); this.audit=[]; this.waiters=new Map();
    for (const [id,entry] of registry) this.modules.set(id,{
      executionStatus: entry.implemented ? entry.enabled ? 'pending' : 'skipped' : 'unavailable',
      verificationStatus:'not_evaluated', result:null, executionId:null, persistenceError:null
    });
  }

  snapshot() {
    return { context:this.context, modules:Object.fromEntries([...this.modules].map(([id,state])=>[id,{...state}])), audit:[...this.audit] };
  }

  emit(type,moduleId,detail='') {
    this.audit.push({id:crypto.randomUUID(),type,moduleId,detail,at:new Date().toISOString()});
    this.onChange(this.snapshot());
  }

  beginInteractive(moduleId) {
    const entry=this.registry.get(moduleId), state=this.modules.get(moduleId);
    if (!entry || !entry.enabled || !entry.implemented) throw new Error(`Module ${moduleId} is unavailable`);
    if (state.executionStatus==='running') throw new Error(`Module ${moduleId} is already running`);
    if (entry.dependencies.some(id=>this.modules.get(id)?.executionStatus!=='completed')) throw new Error(`Dependencies for ${moduleId} are not complete`);
    const input=projectContext(this.context,entry.requiredInputs);
    const executionId=crypto.randomUUID();
    this.modules.set(moduleId,{executionStatus:'running',verificationStatus:'not_evaluated',result:null,executionId,persistenceError:null});
    this.emit('module_started',moduleId,executionId);
    return {executionId,input};
  }

  async complete(moduleId,executionId,result) {
    const state=this.modules.get(moduleId);
    if (!state || state.executionStatus!=='running' || state.executionId!==executionId) throw new Error('Stale or duplicate module result');
    const check=validateModuleResult(result,this.context,this.registry);
    if (!check.valid) throw new Error(`Invalid module result: ${check.errors.join('; ')}`);
    if (result.moduleId!==moduleId || result.executionStatus!=='completed' || result.metadata.executionId!==executionId) throw new Error('Module execution identity mismatch');
    if (Date.parse(result.metadata.startedAt)<Date.parse(this.audit.findLast(a=>a.type==='module_started'&&a.moduleId===moduleId)?.at || 0)-1000) throw new Error('Stale result timestamp');
    if (Date.parse(result.metadata.completedAt)<Date.parse(result.metadata.startedAt)) throw new Error('Result completion predates its start');
    state.executionStatus='completed'; state.verificationStatus=result.verificationStatus; state.result=result;
    this.emit('module_completed',moduleId,result.verificationStatus);
    try { await this.persist(this.context,result); }
    catch(error) { state.persistenceError=error.message; this.emit('persistence_error',moduleId,error.message); }
    const resolve=this.waiters.get(executionId); if (resolve) { resolve(result); this.waiters.delete(executionId); }
    return {result,persistenceError:state.persistenceError};
  }

  fail(moduleId,executionId,error) {
    const state=this.modules.get(moduleId);
    if (!state || state.executionStatus!=='running' || state.executionId!==executionId) return false;
    state.executionStatus='error'; state.verificationStatus='not_evaluated';
    this.emit('module_error',moduleId,String(error));
    const resolve=this.waiters.get(executionId); if (resolve) { resolve(null); this.waiters.delete(executionId); }
    return true;
  }

  cancel(moduleId,executionId) {
    const state=this.modules.get(moduleId);
    if (!state || state.executionStatus!=='running' || state.executionId!==executionId) return false;
    state.executionStatus='skipped'; state.verificationStatus='not_evaluated';
    this.emit('module_cancelled',moduleId,'Applicant cancelled');
    const resolve=this.waiters.get(executionId); if (resolve) { resolve(null); this.waiters.delete(executionId); }
    return true;
  }

  async runModule(moduleId) {
    const entry=this.registry.get(moduleId);
    const {executionId,input}=this.beginInteractive(moduleId);
    if (entry.executionMode==='interactive_browser') return new Promise(resolve=>this.waiters.set(executionId,resolve));
    try {
      const result=await entry.runner(input,{executionId});
      await this.complete(moduleId,executionId,result);
      return result;
    } catch(error) { this.fail(moduleId,executionId,error); return null; }
  }

  async runSequential(moduleIds) {
    const results=[];
    for (const id of moduleIds) results.push(await this.runModule(id));
    return results;
  }

  runParallel(moduleIds) { return Promise.all(moduleIds.map(id=>this.runModule(id))); }
}
