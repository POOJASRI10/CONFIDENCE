// Re-enable audio here after validating recognition on the target devices.
export const LIVENESS_FEATURES=Object.freeze({
  audioVerification:false,
  facialGestures:true,
  physicalInteraction:true,
  supportedFacial:Object.freeze(['blink','blink_twice','turn_left','turn_right','look_up','look_down','smile','open_mouth','raise_eyebrows']),
  supportedPhysical:Object.freeze(['left_cheek','right_cheek','nose','chin'])
});
