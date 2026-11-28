import { LIVENESS_FEATURES } from './features.js';
export const FACIAL = LIVENESS_FEATURES.supportedFacial;
export const PHYSICAL = LIVENESS_FEATURES.supportedPhysical;

const labels = {
  blink: 'Blink your eyes once', blink_twice:'Blink your eyes twice',turn_left: 'Turn your head to your left',
  turn_right: 'Turn your head to your right', look_up: 'Look up for a moment',look_down:'Look down for a moment',
  raise_eyebrows:'Raise your eyebrows',
  open_mouth: 'Open your mouth', smile: 'Give a clear smile',
  move_closer: 'Move a little closer to the camera',
  left_cheek: 'Touch your left cheek with your index finger',
  right_cheek: 'Touch your right cheek with your index finger',
  nose: 'Touch your nose with your index finger',chin:'Touch your chin with your index finger',
  cover_eye: 'Cover one eye with your hand'
};

const colors = ['blue', 'green', 'red', 'yellow', 'purple'];
const objects = [
  {word:'apples',ending:'are here',critical:'here'},
  {word:'birds',ending:'can fly',critical:'fly'},
  {word:'books',ending:'are open',critical:'open'},
  {word:'flowers',ending:'are growing',critical:'growing'},
  {word:'kites',ending:'can fly',critical:'fly'}
];
const numbers = ['two', 'three', 'four', 'five', 'six', 'seven'];
const pick = (array) => array[crypto.getRandomValues(new Uint32Array(1))[0] % array.length];

export function makePhrase() {
  return makeSpeechPhrase().phrase;
}

export function makeSpeechPhrase() {
  const number=pick(numbers),color=pick(colors),object=pick(objects);
  return {phrase:`${number} ${color} ${object.word} ${object.ending}`,
    criticalTokens:[number,color,object.word,object.critical]};
}

export function makeChallenge(type, action, reason, retryCount = 0) {
  if ((type==='speech'||type==='compound') && !LIVENESS_FEATURES.audioVerification) throw new Error('Audio verification is disabled');
  const speech = type === 'speech' || type === 'compound' ? makeSpeechPhrase() : null;
  const phrase=speech?.phrase||null;
  return {
    id: crypto.randomUUID(), type, action, phrase, criticalTokens:speech?.criticalTokens||[],
    instruction: type === 'speech' ? `Say: “${phrase}”` : type === 'compound' ? `${labels[action]} and say: “${phrase}”` : labels[action],
    reason, retryCount, status: 'active', startedAt: new Date().toISOString()
  };
}

export function randomUnused(pool, history) {
  const used = new Set(history.map(x => x.action));
  const available = pool.filter(x => !used.has(x));
  return pick(available.length ? available : pool);
}

export { normalizeSpeech } from './speech.js';
import { matchSpeech } from './speech.js';
export function speechSimilarity(expected, heard) {
  return matchSpeech(expected,heard,expected.split(' ')).similarity;
}
