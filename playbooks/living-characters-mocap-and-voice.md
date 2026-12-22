# Living Characters, Parametric Humans, CMU Mo-Cap & Spatial Neural Voices (`SPxF` Playbook)

Tornus Mode 1 ships native Layer-1 pipelines that compile bespoke GPU-skinned anatomical humans, stream and retarget real motion capture, and synthesize distinct 3D-spatialized neural voices with live facial lip-sync—with zero external asset hosting.

## 1. Spawning Bespoke Parametric Skinned Humans (`runtime.createHumanoid`)

`runtime.createHumanoid(opts)` immediately renders a smooth GPU-skinned anatomical figure on the MakeHuman `game_engine` skeleton (`Root`, `pelvis`, `spine_01..03`, `neck_01`, `head`, `clavicle_*`, `upperarm_*`, `lowerarm_*`, `hand_*`, `thigh_*`, `calf_*`, `foot_*`, `ball_*`) and seamlessly upgrades in-place to a morphed 13.4k-vertex CC0 MakeHuman human (`base.obj` + `rig.game_engine.json` + `weights.game_engine.json` + `.target` body/face/viseme morphs) with TSL subsurface skin, conformal skinned clothing, glossy eyes, blinking, and sculpted hats.

```ts
const lincoln = runtime.createHumanoid({
  name: "Abraham Lincoln",
  uniformColor: "#222328",
  pantsColor: "#1b1c20",
  bootColor: "#141110",
  headgear: "stovepipe",
  headgearColor: "#18181d",
  weapon: "none",
  appearance: {
    heightMeters: 1.93,
    age: 0.72,
    weight: 0.24,
    muscle: 0.42,
    gender: "male",
    skinColor: "#d8ad8e",
    hairColor: "#221b17",
    hair: "short_wavy",
    facialHair: "chin_beard",
    garment: "frock_coat",
    fabric: "wool",
    face: { gaunt: 0.78, cheekbones: 0.82, chin: 0.7, noseBridge: 0.55, width: -0.35 },
  },
  voice: {
    blend: [
      { voice: "am_michael", weight: 0.62 },
      { voice: "bm_george", weight: 0.38 },
    ],
    rate: 0.93,
  },
  motionSet: "courtyard_conversational",
});
scope.addObject(lincoln.group);
scope.onCleanup(() => lincoln.dispose());
```

## 2. Orthogonal Walk + Talk + Seated Layering (Never Freeze Legs While Talking!)

Pass `speed`, `talking`, `seated`, and `aimTarget` independently every frame:
- `speed` (`m/s`) drives the lower-body locomotion layer (CMU `.bvh` stride-warped `AnimationMixer` or biomechanical gait) even while `talking: true` or `mode: "talk"`.
- `talking: true` layers upper-body conversational hand gestures and head nods on top of walking or standing legs.
- `seated: true` smoothly folds hips/knees for benches while keeping torso/head/arms/eyes/lips expressive.
- Trigger bespoke CMU mo-cap clips on demand via `await npc.playMotion("laugh" | "talk" | "walk" | "stroll" | "run" | "sit" | "18_08", { upperBodyOnly: true })`.

```ts
npc.update(dt, {
  speed: isMoving ? moveSpeedMps : 0,
  talking: isSpeaking || isConversing,
  seated: isSittingOnBench,
  aimTarget: lookTargetWorldVec3,
});
```

## 3. 3D HRTF Spatial Neural Voices & Automatic Viseme Lip-Sync (`runtime.audio.speak`)

Passing `{ humanoid: npc }` into `runtime.audio.speak(...)` automatically:
1. Synthesizes 24 kHz neural audio via `/api/npc/tts` (local Apache-2.0 Kokoro-82M ONNX with 28 voices + continuous style-tensor blending, disk-cached in `.tornus-cache/tts/`).
2. Spatializes the voice in 3D via Web Audio `PannerNode (HRTF)` anchored continuously to `npc.getHeadWorldPosition()` with distance and underwater acoustic roll-off (`computeAcousticPropagation`).
3. Pipes live 3-band spectral formant envelopes (`amplitude`, `jawOpen`, `aa`, `ee`, `oh`, `ou`) straight into `npc.setSpeechEnvelope(...)` to animate MakeHuman facial viseme morphs (`mouth_open`, `mouth_purse`, `mouth_smile`, `brow_up_*`) in sync with every syllable!

```ts
await runtime.audio.speak(line, {
  humanoid: lincoln,
  character: "Abraham Lincoln",
  voice: lincoln.voice?.preset,
  voiceBlend: lincoln.voice?.blend,
  rate: lincoln.voice?.rate ?? 0.94,
  onStart: () => setSpeaker("lincoln"),
  onEnd: () => setSpeaker(null),
});
```
