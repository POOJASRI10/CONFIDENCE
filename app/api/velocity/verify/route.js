import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const runtime='nodejs';
const path=join(process.cwd(),'data','velocity-events.json');
let queue=Promise.resolve();
const valid=value=>typeof value==='string'&&value.length>5&&value.length<110&&/^[A-Za-z0-9_-]+$/.test(value);
const hash=(salt,value)=>createHash('sha256').update(salt).update(':').update(value).digest('hex');

async function evaluate({applicationId,sessionId,deviceId},request){
  let store;
  try{store=JSON.parse(await readFile(path,'utf8'));}catch(error){
    if(error.code!=='ENOENT')throw error;
    store={salt:randomBytes(24).toString('hex'),events:[]};
  }
  if(!store.salt||!Array.isArray(store.events))throw new Error('Velocity history is unavailable.');
  const now=Date.now();
  store.events=store.events.filter(event=>Number.isFinite(event.submittedAt)&&now-event.submittedAt<3600000&&now>=event.submittedAt);
  const trustedIp=process.env.TRUST_PROXY==='true'?request.headers.get('x-forwarded-for')?.split(',')[0]?.trim():null;
  const existing=store.events.find(event=>event.id===applicationId);
  if(existing&&existing.sessionId!==sessionId)throw new Error('Application session mismatch.');
  const current=existing||{id:applicationId,sessionId,deviceId:hash(store.salt,deviceId),ip:trustedIp?hash(store.salt,trustedIp):null,submittedAt:now};
  if(!existing)store.events.push(current);
  await mkdir(join(process.cwd(),'data'),{recursive:true});
  const temporary=`${path}.${process.pid}.tmp`;
  await writeFile(temporary,JSON.stringify(store));
  await rename(temporary,path);
  const base=new URL(process.env.VELOCITY_SERVICE_URL||'http://127.0.0.1:8001');
  if(!['localhost','127.0.0.1'].includes(base.hostname)&&(base.protocol!=='https:'||!process.env.VELOCITY_SERVICE_TOKEN))
    throw new Error('Remote velocity service requires HTTPS and a shared token.');
  const response=await fetch(new URL('/velocity',base),{
    method:'POST',headers:{'Content-Type':'application/json',...(process.env.VELOCITY_SERVICE_TOKEN?{'X-Velocity-Token':process.env.VELOCITY_SERVICE_TOKEN}:{})},
    body:JSON.stringify({applications:store.events,applicationId}),
    signal:AbortSignal.timeout(10_000),cache:'no-store'
  });
  if(!response.ok)throw new Error('Velocity comparison service is unavailable.');
  return response.json();
}

export async function POST(request){
  try{
    if(Number(request.headers.get('content-length'))>10000)return Response.json({error:'Invalid velocity request.'},{status:413});
    const input=await request.json();
    if(!valid(input.applicationId)||!valid(input.sessionId)||!valid(input.deviceId))
      return Response.json({error:'A valid session and browser identifier are required.'},{status:400});
    const job=queue.then(()=>evaluate(input,request));
    queue=job.catch(()=>{});
    return Response.json(await job,{headers:{'Cache-Control':'no-store'}});
  }catch(error){return Response.json({error:error.message||'Velocity verification unavailable.'},{status:503});}
}
