const evidenceModules = [
  ['liveness','Liveness Detection','Live facial and hand-to-face challenge evidence','interactive_browser',true,['sessionId','applicationId','consent']],
  ['deepfake','Deepfake and Replay Detection','Future presentation and replay analysis','automated_browser'],
  ['face_matching','Face Matching','Future identity image comparison','backend_api'],
  ['document_forensics','Document Forensics','Future document authenticity analysis','backend_api'],
  ['data_consistency','Applicant Data Consistency','Future cross-source field comparison','backend_api'],
  ['data_fabrication','Data Fabrication Detection','Document image editing and fabrication indicators','backend_api'],
  ['device_intelligence','Device Intelligence','Future device context checks','automated_browser'],
  ['network_intelligence','Network Intelligence','Future network context checks','backend_api'],
  ['velocity_analysis','Application Velocity Analysis','Future application pattern checks','backend_api'],
  ['behavioral_analysis','Behavioral Analysis','Future interaction pattern checks','automated_browser'],
  ['synthetic_identity_links','Synthetic Identity Link Analysis','Future entity relationship checks','backend_api']
];

export function createRegistry() {
  const entries=new Map();
  for (const [id,name,description,executionMode,implemented=false,requiredInputs=['sessionId','applicationId']] of evidenceModules) {
    registerModule(entries,{id,name,description,version:'1.0.0',requiredInputs,dependencies:[],executionMode,enabled:implemented,implemented});
  }
  return entries;
}

export function registerModule(registry, descriptor, runner = null) {
  const {id,name,description,version,requiredInputs,dependencies,executionMode,enabled,implemented}=descriptor;
  if (!/^[a-z][a-z0-9_]*$/.test(id) || registry.has(id)) throw new Error(`Invalid or duplicate module ID: ${id}`);
  if (!['interactive_browser','automated_browser','backend_api'].includes(executionMode)) throw new Error(`Unsupported execution mode: ${executionMode}`);
  if (!name || !description || !version || !Array.isArray(requiredInputs) || !Array.isArray(dependencies)) throw new Error('Incomplete module descriptor');
  if (implemented && executionMode !== 'interactive_browser' && typeof runner !== 'function') throw new Error(`Module ${id} requires a runner`);
  registry.set(id,{id,name,description,version,requiredInputs,dependencies,executionMode,enabled:!!enabled,implemented:!!implemented,runner});
  return registry;
}

export function implementModule(registry, descriptor, runner = null) {
  const previous=registry.get(descriptor.id);
  if (!previous || previous.implemented) throw new Error(`Module ${descriptor.id} has no replaceable placeholder`);
  const replacement=new Map();
  registerModule(replacement,{...descriptor,implemented:true,enabled:true},runner);
  const entries=[...registry].map(([id,entry])=>[id,id===descriptor.id?replacement.get(id):entry]);
  registry.clear();
  for(const [id,entry] of entries)registry.set(id,entry);
  return registry;
}

export const moduleRegistry=createRegistry();
