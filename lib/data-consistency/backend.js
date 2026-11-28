async function postToService(path,input){
  const backend=process.env.DATA_CONSISTENCY_SERVICE_URL||'http://127.0.0.1:8000';
  const base=new URL(backend);
  if(base.protocol!=='https:'&&!['127.0.0.1','localhost'].includes(base.hostname))throw new Error('Comparison service requires HTTPS.');
  if(!['127.0.0.1','localhost'].includes(base.hostname)&&!process.env.DATA_CONSISTENCY_SERVICE_TOKEN)
    throw new Error('Comparison service is not configured securely.');
  const response=await fetch(new URL(path,base),{
    method:'POST',headers:{'Content-Type':'application/json',...(process.env.DATA_CONSISTENCY_SERVICE_TOKEN?{'X-Consistency-Token':process.env.DATA_CONSISTENCY_SERVICE_TOKEN}:{})},
    body:JSON.stringify(input),signal:AbortSignal.timeout(20_000),cache:'no-store'
  });
  if(!response.ok)throw new Error(response.status===422?'Document evidence could not be compared.':'Comparison service is unavailable.');
  return response.json();
}

export async function compareWithService(input){
  const result=await postToService('/api/platform/compare',input);
  if(!Array.isArray(result.fields)||!Array.isArray(result.signals))throw new Error('Invalid comparison service response.');
  return result;
}

export async function analyzeWithService(input){
  const result=await postToService('/api/platform/forensics',input);
  if(!Array.isArray(result.signals))throw new Error('Invalid fabrication service response.');
  return result;
}
