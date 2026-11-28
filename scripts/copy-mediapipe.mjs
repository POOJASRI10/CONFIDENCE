import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const source=join(process.cwd(),'node_modules','@mediapipe','tasks-vision','wasm');
const target=join(process.cwd(),'public','mediapipe');
const errorLogger='var err = console.error.bind(console);';
const levelAwareLogger=`var err = (...args) => {
  // This is a TensorFlow Lite startup notice, not a failed inference. Keep
  // every other WASM diagnostic on the error channel for real failures.
  if (args.length === 1 && typeof args[0] === "string" &&
      args[0].trim() === "INFO: Created TensorFlow Lite XNNPACK delegate for CPU.") {
    console.info(...args);
  } else {
    console.error(...args);
  }
};`;
await mkdir(target,{recursive:true});
for (const file of await readdir(source)) {
  if (!file.startsWith('vision_wasm_')) continue;
  if (file.endsWith('.js')) {
    const loader=await readFile(join(source,file),'utf8');
    if (loader.split(errorLogger).length !== 2) throw new Error(`Unexpected MediaPipe logger in ${file}`);
    await writeFile(join(target,file),loader.replace(errorLogger,levelAwareLogger));
  } else {
    await cp(join(source,file),join(target,file));
  }
}
for (const file of ['face_landmarker.task','hand_landmarker.task']) {
  await cp(join(process.cwd(),'assets','models',file),join(target,file));
}
console.log('Copied MediaPipe runtime and task models to public/mediapipe');
