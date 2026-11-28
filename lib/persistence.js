const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID
};
const firebaseConfigured = Object.values(config).every(Boolean);
export const persistenceMode = firebaseConfigured ? 'firebase' : 'browser-local-development';
let cloud;
const sessionInitPromises=new Map();

async function getCloud() {
  if (!firebaseConfigured) return null;
  if (!cloud) cloud = (async () => {
    const [{ initializeApp }, { getAuth, signInAnonymously }, { getFirestore, doc, getDoc, setDoc }] = await Promise.all([
      import('firebase/app'), import('firebase/auth'), import('firebase/firestore')
    ]);
    const app=initializeApp(config);
    const auth=getAuth(app);
    const user=auth.currentUser || (await signInAnonymously(auth)).user;
    return { db:getFirestore(app), doc, getDoc, setDoc, uid:user.uid };
  })();
  return cloud;
}

export async function saveSession(result) {
  // Only derived evidence is persisted. No image, audio, or landmark arrays.
  if (firebaseConfigured) {
    const {db,doc,setDoc,uid}=await getCloud();
    await setDoc(doc(db,'verificationSessions',result.sessionId), { ...result, ownerUid:uid });
    await Promise.all(result.challenges.map(c=>setDoc(doc(db,'verificationChallenges',c.id), {
      ...c, sessionId:result.sessionId, ownerUid:uid
    })));
    await Promise.all(result.agentActions.map(a=>setDoc(doc(db,'verificationAuditEvents',a.id), {
      ...a, sessionId:result.sessionId, ownerUid:uid
    })));
    return 'firebase';
  }
  const key='livenessSessions';
  const prior=JSON.parse(localStorage.getItem(key) || '[]');
  localStorage.setItem(key, JSON.stringify([result,...prior].slice(0,8)));
  return 'browser-local-development';
}

export async function saveModuleResult(context, result) {
  const legacy=result.moduleSpecificData?.livenessAssessment;
  const auditActions=legacy?.agentActions||result.moduleSpecificData?.agentActions||[];
  if (firebaseConfigured) {
    const {db,doc,getDoc,setDoc,uid}=await getCloud();
    if (!sessionInitPromises.has(context.sessionId)) sessionInitPromises.set(context.sessionId,(async()=>{
      const sessionRef=doc(db,'verificationSessions',context.sessionId);
      const existing=await getDoc(sessionRef);
      if (!existing.exists()) await setDoc(sessionRef,{
        sessionId:context.sessionId,applicationId:context.applicationId,createdAt:context.createdAt,
        workflowStatus:'in_progress',ownerUid:uid
      });
      else if (existing.data().applicationId!==context.applicationId || existing.data().ownerUid!==uid)
        throw new Error('Onboarding session identity mismatch');
    })());
    try { await sessionInitPromises.get(context.sessionId); }
    catch(error) { sessionInitPromises.delete(context.sessionId); throw error; }
    await setDoc(doc(db,'verificationSessions',context.sessionId,'moduleResults',result.moduleId),{
      ...result,ownerUid:uid
    });
    if (auditActions.length) await Promise.all(auditActions.map(event=>setDoc(
      doc(db,'verificationSessions',context.sessionId,'auditEvents',event.id),
      {...event,moduleId:result.moduleId,ownerUid:uid}
    )));
    return 'firebase';
  }
  const key='onboardingSessions';
  const prior=JSON.parse(localStorage.getItem(key)||'[]');
  const existing=prior.find(x=>x.context.sessionId===context.sessionId) || {
    context:{schemaVersion:context.schemaVersion,sessionId:context.sessionId,applicationId:context.applicationId,createdAt:context.createdAt},
    workflowStatus:'in_progress',moduleResults:{}
  };
  existing.moduleResults[result.moduleId]=result;
  localStorage.setItem(key,JSON.stringify([existing,...prior.filter(x=>x.context.sessionId!==context.sessionId)].slice(0,8)));
  if (legacy) {
    const old=JSON.parse(localStorage.getItem('livenessSessions')||'[]');
    localStorage.setItem('livenessSessions',JSON.stringify([legacy,...old.filter(x=>x.sessionId!==legacy.sessionId)].slice(0,8)));
  }
  return 'browser-local-development';
}
