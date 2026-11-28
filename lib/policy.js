import { FACIAL, PHYSICAL, makeChallenge, randomUnused } from './challenges.js';
import { LIVENESS_FEATURES } from './features.js';

export const MAX_CHALLENGES = 7;
export const MAX_SESSION_MS = 600000;

export function selectNext(history, options = {}) {
  const passed = (type) => history.some(x => x.type === type && x.status === 'passed');
  const failed = history.filter(x => x.status === 'failed' || x.status === 'inconclusive');
  if (history.length >= MAX_CHALLENGES || failed.length >= 3) return { decision: 'HUMAN_REVIEW_REQUIRED', reason: 'Repeated or unresolved challenge results' };
  if (options.passiveSuspicious) return { decision:'HUMAN_REVIEW_REQUIRED',reason:'Conflicting passive presentation evidence requires review' };
  if (LIVENESS_FEATURES.facialGestures && !passed('facial')) return makeChallenge('facial', randomUnused(FACIAL, history), 'Collect a responsive facial movement', history.filter(x=>x.type==='facial').length);
  if (LIVENESS_FEATURES.physicalInteraction && !passed('physical') && !passed('compound')) return makeChallenge('physical', randomUnused(PHYSICAL, history), 'Collect independent hand-to-face interaction evidence', history.filter(x=>x.type==='physical').length);
  if (LIVENESS_FEATURES.audioVerification && options.speechAvailable && !options.noSpeech && !passed('speech') && !passed('compound')) {
    return makeChallenge('speech', null, 'Check a fresh spoken phrase with visible mouth movement', history.filter(x=>x.type==='speech').length);
  }
  if (failed.length && history.length < MAX_CHALLENGES - 1) {
    if(LIVENESS_FEATURES.audioVerification) return makeChallenge('compound', randomUnused(PHYSICAL, history), 'Resolve uncertainty with simultaneous independent actions');
    if(history.filter(x=>x.type==='facial'&&x.status==='passed').length<2)
      return makeChallenge('facial',randomUnused(FACIAL,history),'Resolve uncertainty with a different facial movement');
    if(history.filter(x=>x.type==='physical'&&x.status==='passed').length<2)
      return makeChallenge('physical',randomUnused(PHYSICAL,history),'Resolve uncertainty with a different physical interaction');
  }
  return { decision: 'LIVENESS_PASSED', reason: LIVENESS_FEATURES.audioVerification && options.speechAvailable && !options.noSpeech ? 'Required facial, physical and speech evidence collected' : 'Required facial and physical evidence collected' };
}

export function buildAssessment(session, decision, reason, persistenceMode) {
  const history = session.challenges;
  const forType = type => history.filter(x => x.type === type || (type === 'physical' && x.type === 'compound'));
  const signal = (items) => {
    if (!items.length) return { status: 'unavailable', score: null };
    const pass = items.find(x => x.status === 'passed');
    return { status: pass ? 'passed' : items.some(x => x.status === 'failed') ? 'failed' : 'inconclusive', score: pass ? pass.componentScores?.overall ?? null : null };
  };
  const signals = {
    captureQuality: { status: session.quality?.ok ? 'passed' : 'inconclusive', score: session.quality?.score ?? null },
    activeLiveness: signal(forType('facial')),
    physicalInteraction: signal(forType('physical')),
    speechVerification: LIVENESS_FEATURES.audioVerification?signal(forType('speech')):{status:'not_applicable',score:null,reason:'Audio verification disabled by configuration'},
    audioVisualConsistency: LIVENESS_FEATURES.audioVerification?signal(history.filter(x => x.type === 'speech' || x.type === 'compound')):{status:'not_applicable',score:null,reason:'Audio verification disabled by configuration'},
    passiveLiveness: { status: 'unavailable', score: null, reason: 'No validated pretrained anti-spoofing model configured' },
    identityAnchoredVerification: { status: 'not_applicable', score: null }
  };
  const required = ['captureQuality', 'activeLiveness', 'physicalInteraction'];
  if (LIVENESS_FEATURES.audioVerification && session.speechExpected) required.push('speechVerification', 'audioVisualConsistency');
  const evaluated = required.filter(key => signals[key].status === 'passed').length;
  const failed = required.filter(key => signals[key].status === 'failed').length;
  const coverage = evaluated / required.length;
  const observed = required.filter(key => signals[key].score !== null).map(key => signals[key].score);
  const livenessScore = observed.length ? Math.round(observed.reduce((a,b) => a+b, 0) / observed.length) : 0;
  const confidenceScore = Math.round(coverage * 80 + (session.quality?.ok ? 10 : 0));
  return {
    schemaVersion: '1.0', module: 'adaptive_multimodal_liveness', sessionId: session.id,
    status: 'completed', livenessScore, confidenceScore,
    decision: failed && decision === 'LIVENESS_PASSED' ? 'HUMAN_REVIEW_REQUIRED' : decision,
    evidenceCoverage: { evaluatedSignals: evaluated, unavailableSignals: Object.values(signals).filter(x => x.status === 'unavailable').length, requiredSignals: required.length },
    signals, challenges: history, agentActions: session.actions,
    decisionReasons: [reason], limitations: [
      'Browser camera input is not a trusted capture environment',
      '2D landmark proximity does not prove physical contact or depth',
      ...(LIVENESS_FEATURES.audioVerification?['Speech and mouth movement provide basic temporal consistency, not phoneme-level lip sync']:['Audio verification is disabled by configuration']),
      'Scores are heuristic and are not calibrated probabilities',
      'Passive anti-spoofing model is unavailable'
    ], persistenceMode, startedAt: session.startedAt,
    completedAt: new Date().toISOString(), durationMs: Date.now() - Date.parse(session.startedAt)
  };
}
