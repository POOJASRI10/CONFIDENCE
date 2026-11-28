const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const publicDir = path.join(__dirname, 'public');
const dataDir = path.join(__dirname, 'data');
const storePath = path.join(dataDir, 'security-demo.json');
fs.mkdirSync(dataDir, { recursive: true });
const now = () => Date.now();
const id = prefix => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const seed = () => ({ accounts: [
  {id:'AC-100201',name:'Aarav Mehta',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0001',balance:84620.50},
  {id:'AC-100202',name:'Riya Kapoor',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0002',balance:125400},
  {id:'AC-100203',name:'Kabir Shah',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0003',balance:48750.75},
  {id:'AC-100204',name:'Maya Iyer',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0004',balance:221900.20},
  {id:'AC-100205',name:'Neel Joshi',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0005',balance:69010},
  {id:'AC-100206',name:'Anaya Rao',email:'demo@example.invalid',password:'Demo@123',mockId:'TEST-AADHAAR-0006',balance:93500}
],attempts:[],cases:[],alerts:[],blockedDevices:[] });
let db=seed(); try { if(fs.existsSync(storePath)) db=JSON.parse(fs.readFileSync(storePath,'utf8')); } catch {}
const clients=new Set();
function save(){fs.writeFileSync(storePath,JSON.stringify(db,null,2));}
function broadcast(){const msg=`event: security-update\ndata: ${JSON.stringify(data())}\n\n`;for(const client of clients)client.write(msg);}
function json(res,status,value){res.writeHead(status,{'content-type':'application/json','access-control-allow-origin':'*'});res.end(JSON.stringify(value));}
function read(req){return new Promise((resolve,reject)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{try{resolve(JSON.parse(body||'{}'))}catch(e){reject(e)}})});}
function account(accountId){return db.accounts.find(a=>a.id.toLowerCase()===String(accountId||'').toLowerCase());}
function clientIp(req){const forwarded=req.headers['x-forwarded-for'];if(forwarded&&process.env.TRUST_PROXY==='true')return String(forwarded).split(',')[0].trim();return (req.socket.remoteAddress||'unknown').replace(/^::ffff:/,'');}
function recent(filter,windowMs){return db.attempts.filter(a=>a.at>=now()-windowMs&&filter(a));}
function alert(a,type,message,caseId=null,actionToken=null){db.alerts.unshift({id:id('ALT'),accountId:a.id,recipient:'demo@example.invalid',type,message,caseId,actionToken,createdAt:now(),usedAt:null});}
function openCase(a,deviceId,reason){let c=db.cases.find(x=>x.accountId===a.id&&x.deviceId===deviceId&&x.reason===reason&&x.status==='open');if(!c){c={id:id('REV'),accountId:a.id,accountName:a.name,deviceId,reason,severity:'high',status:'open',createdAt:now(),notes:[]};db.cases.unshift(c)}return c;}
function data(){return {accounts:db.accounts.map(({password,mockId,...a})=>({...a,maskedCard:`•••• ${a.id.slice(-4)}`,status:'active'})),attempts:db.attempts.slice(0,30),cases:db.cases,alerts:db.alerts.slice(0,30),blockedDevices:db.blockedDevices,metrics:{openCases:db.cases.filter(c=>c.status==='open').length,blockedDevices:db.blockedDevices.filter(d=>d.status==='blocked').length,alertsToday:db.alerts.filter(a=>a.createdAt>=now()-86400000).length,successfulLogins:db.attempts.filter(a=>a.outcome==='success').length}};}
function finish(result){save();broadcast();return result;}
function login(body,req){const a=account(body.accountId),deviceId=String(body.deviceId||req.headers['x-device-id']||'DVC-DEMO').slice(0,64),base={id:id('LOG'),accountId:a?a.id:String(body.accountId||'UNKNOWN'),deviceId,at:now(),ip:clientIp(req),outcome:'failed',reason:''};
 const existingBlock=db.blockedDevices.find(d=>d.deviceId===deviceId&&d.accountId===base.accountId&&d.status==='blocked');if(existingBlock&&existingBlock.expiresAt>now()){base.outcome='blocked';base.reason=`This device is blocked for this account until ${new Date(existingBlock.expiresAt).toLocaleString()}`;db.attempts.unshift(base);return finish({status:'blocked',message:base.reason,expiresAt:existingBlock.expiresAt});}if(existingBlock&&existingBlock.expiresAt<=now())existingBlock.status='expired';
 if(!a||body.password!==a.password){base.reason='Incorrect account ID or password';db.attempts.unshift(base);const failures=recent(x=>x.accountId===base.accountId&&x.deviceId===deviceId&&x.outcome==='failed',15*60000).length;if(a&&failures>=5){const expiresAt=now()+4*60*60*1000;db.blockedDevices.push({deviceId,accountId:a.id,status:'blocked',reason:'Five failed login attempts within 15 minutes',createdAt:now(),expiresAt});const c=openCase(a,deviceId,'Repeated failed login attempts');alert(a,'Device blocked',`We blocked device ${deviceId} from account ${a.id} after five unsuccessful sign-in attempts. The block ends after four hours unless the bank security team approves it earlier. Case ${c.id} is awaiting human review.`,c.id);base.outcome='blocked';base.reason='Five failed attempts: this device is blocked from this account for four hours and sent to human review';}return finish({status:base.outcome,message:base.reason,failures});}
 const distinct=new Set(recent(x=>x.deviceId===deviceId,30*60000).map(x=>x.accountId));distinct.add(a.id);if(distinct.size>=5){base.outcome='held';base.reason='Five different account attempts from this device';db.attempts.unshift(base);const c=openCase(a,deviceId,'Multiple accounts attempted from one device');alert(a,'Login held',`Login from ${deviceId} was held because multiple accounts were attempted. Case ${c.id} needs review.`,c.id);return finish({status:'held',message:'Login held for human approval due to multiple account attempts.',caseId:c.id});}
 const successes=new Set(recent(x=>x.deviceId===deviceId&&x.outcome==='success',30*86400000).map(x=>x.accountId));if(!successes.has(a.id)&&successes.size>=2){base.outcome='verification_required';base.reason='Third account on this device requires step-up verification';db.attempts.unshift(base);return finish({status:'verification_required',message:'This is a third account on the device. Complete mock OTP or face check.',accountId:a.id,deviceId});}
 base.outcome='success';base.reason='Login allowed';db.attempts.unshift(base);alert(a,'New login',`A successful login to ${a.id} was detected from device ${deviceId}.`);return finish({status:'success',message:`Welcome, ${a.name}.`,account:{id:a.id,name:a.name,balance:a.balance}});}
function verify(body){const a=account(body.accountId),deviceId=String(body.deviceId||'');if(!a)return {status:'failed',message:'Account not found.'};const valid=(body.method==='otp'&&body.otp==='123456')||(body.method==='face'&&body.faceResult===true);if(!valid){const c=openCase(a,deviceId,'Step-up verification failed');alert(a,'Verification failed',`Verification from device ${deviceId} failed and was sent for review.`,c.id);return finish({status:'held',message:'Verification failed. A reviewer will check the case.',caseId:c.id});}db.attempts.unshift({id:id('LOG'),accountId:a.id,deviceId,at:now(),ip:'Local demo',outcome:'success',reason:`Step-up ${body.method} verification passed`});alert(a,'Verification passed',`Additional verification passed for device ${deviceId}. Login was allowed.`);return finish({status:'success',message:`Verification passed. Welcome, ${a.name}.`});}
const server=http.createServer(async(req,res)=>{const url=new URL(req.url,`http://${req.headers.host}`);if(req.method==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-headers':'content-type','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'});return res.end()}try{
 if(req.method==='GET'&&url.pathname==='/api/events'){res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache',connection:'keep-alive'});clients.add(res);res.write('event: connected\ndata: {}\n\n');req.on('close',()=>clients.delete(res));return}
 if(req.method==='GET'&&url.pathname==='/api/state')return json(res,200,data());
 if(req.method==='POST'&&url.pathname==='/api/login')return json(res,200,login(await read(req),req));
 if(req.method==='POST'&&url.pathname==='/api/verify')return json(res,200,verify(await read(req)));
 if(req.method==='PATCH'&&url.pathname.startsWith('/api/cases/')){const c=db.cases.find(x=>x.id===url.pathname.split('/').pop()),body=await read(req);if(!c)return json(res,404,{error:'Review case not found.'});if(!['approved','rejected','open'].includes(body.status))return json(res,400,{error:'Invalid review status.'});c.status=body.status;c.resolvedAt=now();c.notes.push({text:body.note||`Marked ${body.status}`,at:now()});if(body.status==='approved')db.blockedDevices.filter(d=>d.deviceId===c.deviceId&&d.accountId===c.accountId&&d.status==='blocked').forEach(d=>d.status='released');const a=account(c.accountId);alert(a,`Review ${body.status}`,`Case ${c.id} has been ${body.status} by the security team.`,c.id);return json(res,200,finish(data()));}
 if(req.method==='POST'&&url.pathname==='/api/reset'){db=seed();return json(res,200,finish(data()));}
 const aliases={'/':'/index.html','/bank':'/index.html','/login':'/login.html','/customer':'/customer.html','/human':'/human.html','/inbox':'/inbox.html'};const requested=aliases[url.pathname]||decodeURIComponent(url.pathname),file=path.resolve(publicDir,'.'+requested);if(!file.startsWith(publicDir+path.sep))return json(res,403,{error:'Forbidden'});fs.readFile(file,(err,body)=>{if(err)return json(res,404,{error:'Not found'});const type={'.html':'text/html','.css':'text/css','.js':'text/javascript'}[path.extname(file)]||'application/octet-stream';res.writeHead(200,{'content-type':type});res.end(body)});
 }catch(error){json(res,500,{error:error.message})}});
server.listen(PORT,()=>console.log(`Sentinel Bank demo is running at http://localhost:${PORT}`));
