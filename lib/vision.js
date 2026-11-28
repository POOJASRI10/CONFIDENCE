import { FaceLandmarker, HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { estimateHeadPose } from './gestures.js';
export { ChallengeObserver, NeutralCalibrator, handTarget } from './gestures.js';

const BASE = '/mediapipe';
const FACE_MODEL = '/mediapipe/face_landmarker.task';
const HAND_MODEL = '/mediapipe/hand_landmarker.task';

export async function loadTrackers() {
  const fileset = await FilesetResolver.forVisionTasks(BASE);
  const [face, hand] = await Promise.all([
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', numFaces: 2,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false
    }).catch(() => FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 2, outputFaceBlendshapes: true
    })),
    HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'GPU' }, runningMode: 'VIDEO', numHands: 2
    }).catch(() => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' }, runningMode: 'VIDEO', numHands: 2
    }))
  ]);
  return { face, hand, close: () => { face.close(); hand.close(); } };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const avg = (...values) => values.reduce((a,b) => a+b, 0) / values.length;
const blend = (categories, name) => categories?.find(x => x.categoryName === name)?.score ?? 0;

function imageQuality(video, canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  canvas.width = 96; canvas.height = 72;
  ctx.drawImage(video, 0, 0, 96, 72);
  const data = ctx.getImageData(0, 0, 96, 72).data;
  const lum = new Float32Array(96 * 72);
  let sum = 0;
  for (let i=0; i<lum.length; i++) {
    const p = i*4;
    lum[i] = 0.2126*data[p]+0.7152*data[p+1]+0.0722*data[p+2];
    sum += lum[i];
  }
  let edges = 0;
  for (let y=1;y<71;y++) for(let x=1;x<95;x++) {
    const i=y*96+x;
    edges += Math.abs(4*lum[i]-lum[i-1]-lum[i+1]-lum[i-96]-lum[i+96]);
  }
  return { brightness: Math.round(sum/lum.length), sharpness: Math.round(edges/(94*70)) };
}

export function inspectFrame(trackers, video, canvas, now) {
  const faces = trackers.face.detectForVideo(video, now);
  const hands = trackers.hand.detectForVideo(video, now);
  const count = faces.faceLandmarks.length;
  const metrics = imageQuality(video, canvas);
  let face = null;
  if (count === 1) {
    const points = faces.faceLandmarks[0];
    const xs = points.map(p => p.x), ys=points.map(p=>p.y);
    const left=Math.min(...xs), right=Math.max(...xs), top=Math.min(...ys), bottom=Math.max(...ys);
    const width=right-left, height=bottom-top;
    const categories = faces.faceBlendshapes?.[0]?.categories;
    const eyeOpen = avg(dist(points[159], points[145]) / dist(points[33], points[133]), dist(points[386], points[374]) / dist(points[362], points[263]));
    const eyeSpan=dist(points[33],points[263]);
    const {yaw,pitch,roll}=estimateHeadPose(points,height);
    const browHeight=avg(dist(points[70],points[159]),dist(points[300],points[386]))/Math.max(eyeSpan,0.001);
    const smileGeometry=(avg(points[13].y,points[14].y)-avg(points[61].y,points[291].y))/Math.max(height,0.001);
    face = {
      points, box: {left,right,top,bottom,width,height},
      eyeOpen, mouthOpen: dist(points[13], points[14]) / dist(points[61], points[291]),
      blink: avg(blend(categories,'eyeBlinkLeft'), blend(categories,'eyeBlinkRight')),
      smile: avg(blend(categories,'mouthSmileLeft'), blend(categories,'mouthSmileRight')),
      smileLeft:blend(categories,'mouthSmileLeft'),smileRight:blend(categories,'mouthSmileRight'),
      brow:avg(blend(categories,'browInnerUp'),blend(categories,'browOuterUpLeft'),blend(categories,'browOuterUpRight')),
      browHeight,smileGeometry,
      jawOpen: blend(categories,'jawOpen'),
      yaw,pitch,roll,
      noseOffset: (points[1].x - avg(points[33].x,points[263].x)) / width,
      noseHeight: (points[1].y - avg(points[33].y, points[263].y)) / height
    };
  }
  const centered = face && Math.abs((face.box.left+face.box.right)/2 - 0.5) < 0.21;
  const sized = face && face.box.width > 0.18 && face.box.width < 0.78;
  const issues = [];
  if (!count) issues.push('Position your face inside the guide');
  if (count > 1) issues.push('Only one person should be visible');
  if (face && !centered) issues.push('Center your face in the guide');
  if (face && !sized) issues.push(face.box.width <= 0.18 ? 'Move closer to the camera' : 'Move slightly back');
  if (metrics.brightness < 55) issues.push('Move into brighter, even light');
  if (metrics.sharpness < 7) issues.push('Hold still and clean or refocus the camera');
  const ok = issues.length === 0;
  const trackable=count===1 && !!face && metrics.brightness>=50 && metrics.sharpness>=6 && face.box.width>0.13 && face.box.width<0.85;
  return {
    timestamp: now, face, hands: hands.landmarks, faceCount: count,
    quality: { ok, trackable, faceCount:count, score: Math.max(0,100-issues.length*22), issues, ...metrics },
    landmarks: { faces: faces.faceLandmarks, hands: hands.landmarks }
  };
}
