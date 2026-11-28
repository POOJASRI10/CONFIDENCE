# MediaPipe task models

These bundled task files are the official Google MediaPipe float16 model assets used for the hackathon prototype:

- `face_landmarker.task`: `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`
- `hand_landmarker.task`: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`

`npm install` copies them to `public/mediapipe` alongside the runtime WASM. To change model versions, replace these files with compatible MediaPipe task assets and verify browser inference again. No passive anti-spoofing model is included.
