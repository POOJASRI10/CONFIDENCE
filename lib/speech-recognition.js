// One controller belongs to one challenge. Result lists are cumulative within a browser session.
export class SpeechChallengeRecognition {
  constructor({Ctor,challengeId,locale='en-IN',onUpdate,onStatus,isCurrent}) {
    this.Ctor=Ctor; this.challengeId=challengeId; this.locale=locale;
    this.onUpdate=onUpdate; this.onStatus=onStatus; this.isCurrent=isCurrent;
    this.disposed=false; this.finalText=''; this.interval=null; this.restartTimer=null;
    this.generation=0; this.failures=0;
  }
  valid(generation) { return !this.disposed && this.generation===generation && this.isCurrent(this.challengeId); }
  start() {
    if(this.disposed || this.running || !this.isCurrent(this.challengeId) || !this.Ctor) return;
    const generation=++this.generation;
    let recognition;
    try { recognition=new this.Ctor(); } catch { this.onStatus('recognition_unavailable'); return; }
    this.recognition=recognition;this.running=true;
    for(const [key,value] of Object.entries({lang:this.locale,continuous:true,interimResults:true,maxAlternatives:4})) {
      try { recognition[key]=value; } catch { /* Unsupported settings retain browser defaults. */ }
    }
    recognition.onstart=()=>{if(this.valid(generation)) this.onStatus('listening');};
    recognition.onsoundstart=()=>{if(this.valid(generation)) {const now=Date.now();if(!this.interval) this.interval={start:now,end:null};this.latestSpeechStart=now;}};
    recognition.onsoundend=()=>{if(this.valid(generation) && this.interval && !this.interval.end) this.interval.end=Date.now();};
    recognition.onspeechstart=()=>{if(this.valid(generation)) {const now=Date.now();this.interval={start:this.speechStarted?this.interval.start:now,end:null};this.latestSpeechStart=now;this.speechStarted=true;this.onStatus('speech_detected');}};
    recognition.onspeechend=()=>{if(this.valid(generation) && this.interval) {this.interval.end=Date.now();this.onStatus('processing');}};
    recognition.onresult=event=>{
      if(!this.valid(generation)) return;
      this.failures=0;
      const results=Array.from(event.results||[]);
      const final=results.filter(r=>r.isFinal);
      const interim=results.filter(r=>!r.isFinal);
      const first=r=>Array.from(r||[]).slice(0,4).map(a=>({text:String(a.transcript||'').trim(),confidence:Number.isFinite(a.confidence)?a.confidence:null}));
      const base=this.finalText;
      const finalParts=final.map(r=>first(r)[0]?.text||'').filter(Boolean);
      const finalText=[base,...finalParts].filter(Boolean).join(' ').trim();
      const interimText=interim.map(r=>first(r)[0]?.text||'').filter(Boolean).join(' ').trim();
      const candidates=[];
      const end=this.interval?.end||Date.now();
      const wholeInterval=this.interval ? {start:this.interval.start,end} : null;
      const latestInterval=this.interval ? {start:this.latestSpeechStart||this.interval.start,end} : null;
      const last=final.at(-1)||interim.at(-1);
      for(const alternative of first(last)) {
        const prefix=[base,...(last?.isFinal?finalParts.slice(0,-1):finalParts)].filter(Boolean).join(' ');
        candidates.push({text:[prefix,alternative.text].filter(Boolean).join(' ').trim(),confidence:alternative.confidence,final:!!last?.isFinal && !interim.length,interval:wholeInterval});
        candidates.push({text:alternative.text,confidence:alternative.confidence,final:!!last?.isFinal,interval:latestInterval});
      }
      if(finalText) candidates.push({text:finalText,confidence:first(final.at(-1))[0]?.confidence??null,final:true,interval:wholeInterval});
      this.latestFinal=finalText;
      this.onUpdate({transcript:[finalText,interimText].filter(Boolean).join(' ').trim(),finalTranscript:finalText,
        candidates,final:!interim.length && !!final.length,interval:this.interval ? {...this.interval,end:this.interval.end||Date.now()} : null});
      this.onStatus(interim.length?'recognizing':'recognized');
    };
    recognition.onerror=event=>{
      if(!this.valid(generation)) return;
      const error=event.error;
      if(error==='not-allowed'||error==='service-not-allowed') {this.disposed=true;this.onStatus('permission_denied');}
      else if(error==='audio-capture') {this.disposed=true;this.onStatus('unavailable');}
      else if(error==='no-speech'||error==='aborted') this.onStatus('listening');
      else {this.failures++;this.onStatus(this.failures>2?'recognition_unavailable':'processing');}
    };
    recognition.onend=()=>{
      this.running=false;
      if(!this.valid(generation)) return;
      // Retain finalized segments across a browser-imposed restart, never interim text.
      if(this.latestFinal) this.finalText=this.latestFinal;
      if(this.failures>2) return;
      this.onStatus('listening');
      this.restartTimer=setTimeout(()=>{if(this.valid(generation)) this.start();},350);
    };
    try {recognition.start();} catch {this.running=false;if(this.valid(generation)) {this.failures++;this.onStatus('recognition_unavailable');}}
  }
  stop() {
    this.disposed=true; this.generation++;this.running=false;
    clearTimeout(this.restartTimer);
    const recognition=this.recognition; this.recognition=null;
    if(recognition) {recognition.onend=null;recognition.onerror=null;recognition.onresult=null;
      try {recognition.abort();} catch {} }
  }
}
