const numbers = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
const fillers = new Set(['um','uh','erm','hmm','please']);
const canonical = word => word === 'an' || word === 'a' ? 'the' : word;
export const DEFAULT_SPEECH_POLICY=Object.freeze({minimumSimilarity:80,minimumWordSimilarity:0.8});

export function speechWords(value) {
  const words = String(value || '').normalize('NFKC').toLocaleLowerCase('en').replace(/(\d+)/g, ' $1 ')
    .replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean)
    .map(word => /^\d+$/.test(word) && Number(word) <= 20 ? numbers[Number(word)] : canonical(word));
  return words.filter((word, index) => !fillers.has(word) && word !== words[index-1]);
}
export const normalizeSpeech = value => speechWords(value).join(' ');

function align(expected, heard) {
  const rows = expected.length+1, cols=heard.length+1;
  const costs=Array.from({length:rows},()=>Array(cols).fill(0));
  for(let i=0;i<rows;i++) costs[i][0]=i;
  for(let j=0;j<cols;j++) costs[0][j]=j;
  for(let i=1;i<rows;i++) for(let j=1;j<cols;j++) costs[i][j]=Math.min(
    costs[i-1][j]+1,costs[i][j-1]+1,costs[i-1][j-1]+(expected[i-1]===heard[j-1]?0:1));
  const states=Array(expected.length).fill('neutral');
  let i=expected.length,j=heard.length;
  while(i>0 && j>0) {
    if(expected[i-1]===heard[j-1]) {states[i-1]='match';i--;j--;}
    else if(costs[i][j]===costs[i-1][j-1]+1) {states[i-1]='mismatch';i--;j--;}
    else if(costs[i][j]===costs[i][j-1]+1) j--;
    else {states[i-1]='mismatch';i--;}
  }
  if(j>0) for(let k=0;k<Math.min(expected.length,j);k++) if(states[k]==='neutral') states[k]='mismatch';
  return {distance:costs[rows-1][cols-1],states};
}
function charSimilarity(a,b) {
  const x=a.join(' '), y=b.join(' '), rows=x.length+1;
  let previous=Array.from({length:y.length+1},(_,i)=>i);
  for(let i=1;i<rows;i++) { const next=[i]; for(let j=1;j<=y.length;j++) next[j]=Math.min(next[j-1]+1,previous[j]+1,previous[j-1]+(x[i-1]===y[j-1]?0:1)); previous=next; }
  return 1-previous[y.length]/Math.max(x.length,y.length,1);
}
export function matchSpeech(expected, heard, criticalTokens=[], policy={}) {
  const target=speechWords(expected), actual=speechWords(heard);
  const {distance,states}=align(target,actual);
  const critical=speechWords(criticalTokens.join(' '));
  const criticalCoverage=critical.length ? critical.filter(token=>actual.includes(token)).length/critical.length : 0;
  const wordSimilarity=Math.max(0,1-distance/Math.max(target.length,actual.length,1));
  const similarity=Math.round(100*(0.75*wordSimilarity+0.25*charSimilarity(target,actual)));
  const minimum=policy.minimumSimilarity ?? DEFAULT_SPEECH_POLICY.minimumSimilarity;
  const minimumWords=policy.minimumWordSimilarity ?? DEFAULT_SPEECH_POLICY.minimumWordSimilarity;
  return {matched:actual.length>0 && critical.length>0 && criticalCoverage===1 && similarity>=minimum && wordSimilarity>=minimumWords,
    similarity,wordErrorRate:distance/Math.max(target.length,1),criticalCoverage,
    wordStates:states,expectedWords:String(expected).trim().split(/\s+/),transcript:String(heard||'')};
}
export function bestSpeechMatch(challenge, candidates, policy) {
  const matches=(candidates||[]).map(candidate=>{
    const match=matchSpeech(challenge.phrase,candidate.text,challenge.criticalTokens,policy);
    if(candidate.final) match.wordStates=match.wordStates.map(state=>state==='neutral'?'mismatch':state);
    return {...match,confidence:candidate.confidence,final:!!candidate.final,interval:candidate.interval||null};
  });
  return matches.sort((a,b)=>Number(b.matched)-Number(a.matched)||Number(b.final)-Number(a.final)||b.similarity-a.similarity||
    ((a.interval?.end||0)-(a.interval?.start||0))-((b.interval?.end||0)-(b.interval?.start||0)))[0] || null;
}

export function assessSpeechVisual(samples, interval, actionRequired=false) {
  if (!interval?.start || !interval?.end) return {status:'unavailable',overlap:false};
  const window=samples.filter(s=>s.at>=interval.start-450 && s.at<=interval.end+450);
  const tracked=window.filter(s=>s.tracked);
  if (tracked.length<3) return {status:'unavailable',overlap:false};
  const active=tracked.filter(s=>s.mouthActive);
  const values=tracked.map(s=>s.openness).filter(Number.isFinite);
  const changed=tracked.some((s,i)=>i>0 && s.mouthActive!==tracked[i-1].mouthActive) ||
    (values.length>=3 && Math.max(...values)-Math.min(...values)>=0.025);
  if (active.length<2 || !changed) return {status:'contradictory',overlap:false};
  return {status:'verified',overlap:!actionRequired || active.some(s=>s.action)};
}
