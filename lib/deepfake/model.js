export const MODEL_ID='onnx-community/Deep-Fake-Detector-v2-Model-ONNX';
export const MODEL_REVISION='4ea3d66dfb1bedca29727c6a0c6fa061d5f3f9c9';
export const MODEL_VERSION=`Deep-Fake-Detector-v2-Model-ONNX q4 @ ${MODEL_REVISION.slice(0,8)}`;
let loader=null;

export async function loadPassiveModel() {
  if(!loader) loader=(async()=>{
    const {pipeline}=await import('@huggingface/transformers');
    return pipeline('image-classification',MODEL_ID,{device:typeof window==='undefined'?'cpu':'wasm',dtype:'q4',revision:MODEL_REVISION});
  })().catch(error=>{loader=null;throw error;});
  return loader;
}

export function interpretPrediction(output) {
  if(!Array.isArray(output)) throw new Error('Model did not return class predictions');
  const real=output.find(item=>item.label==='Realism'),fake=output.find(item=>item.label==='Deepfake');
  if(!real||!fake||![real.score,fake.score].every(x=>Number.isFinite(x)&&x>=0&&x<=1)) throw new Error('Model class labels or scores did not match the documented checkpoint');
  return {realScore:real.score,manipulatedScore:fake.score,raw:output.map(x=>({label:x.label,score:x.score}))};
}

export async function classifyFace(canvas) {
  const classifier=await loadPassiveModel();
  const result=await classifier(canvas,{topk:2});
  return interpretPrediction(result);
}

export function summarizePredictions(predictions) {
  if(!predictions.length) return {status:'unavailable',frameCount:0,medianManipulatedScore:null,predictions:[]};
  const sorted=predictions.map(p=>p.manipulatedScore).sort((a,b)=>a-b);
  const median=sorted[Math.floor(sorted.length/2)];
  return {status:predictions.length<3?'inconclusive':median>=0.8?'suspicious':median<=0.3?'passed':'inconclusive',
    frameCount:predictions.length,medianManipulatedScore:median,predictions};
}
