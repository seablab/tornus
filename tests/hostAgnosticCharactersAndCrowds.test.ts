import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  resolveCharacterStyleDefaults,
  TornusCharacterCompiler,
  UNIVERSAL_SKELETON_BONES,
  validateGlb20,
} from "../engine/characterCompiler";
import {
  sampleCalibratedChoice,
  TornusCrowdEngine,
  type CrowdAgentState,
} from "../engine/crowdEngine";
import { resolveAppCapabilities } from "../engine/manifest";
import {
  formatGroundingForExecutor,
  formatGroundingForExpander,
  type PreBuildGroundingBundle,
} from "../engine/preBuildGrounding";
import { startConnectApiBridge } from "../engine/proxyWrap";
import type { SnapClient, SnapMultiChoiceResponse } from "../engine/snapClient";
import {
  encodePcmFloat32ToWav,
  extractVisemeTimelineFromWav,
  KOKORO_VOICES,
  normalizeTtsLanguage,
  pickVoiceForCharacter,
  SUPPORTED_TTS_LANGUAGES,
  textToKokoroIpa,
  TornusTtsEngine,
} from "../engine/ttsEngine";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/** Polyfill minimal browser globals used by Three.js GLTFLoader.loadImageSource when parsing embedded PNG textures in Node. */
function ensureNodeGltfImageGlobals(): void {
  const g = globalThis as any;
  if (typeof g.self === "undefined") g.self = globalThis;
  if (typeof g.createImageBitmap !== "function") {
    g.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
  }
}

function makeSineWav(freqHz: number, durationSec = 0.35, sampleRate = 24000, amp = 0.65): Buffer {
  const n = Math.floor(durationSec * sampleRate);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    samples[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
  }
  return encodePcmFloat32ToWav(samples, sampleRate);
}

test("Host-agnostic Character Compiler emits spec-compliant rigged GLB 2.0 parseable by Three.js GLTFLoader", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-char-glb-"));
  try {
    // 1. Style inference across historical & modern personas
    const centStyle = resolveCharacterStyleDefaults({ name: "Marcus Valerius", role: "Roman Centurion" });
    assert.equal(centStyle.garment, "armor");
    assert.equal(centStyle.headgear, "crest_helmet");
    assert.equal(centStyle.language, "la");

    const legStyle = resolveCharacterStyleDefaults({ name: "Gaius Rufus", role: "Roman Legionary" });
    assert.equal(legStyle.garment, "armor");
    assert.equal(legStyle.headgear, "galea");
    assert.equal(legStyle.language, "la");

    const femaleStyle = resolveCharacterStyleDefaults({ name: "Mara Quip", role: "stand-up comedian", gender: "female" });
    assert.equal(femaleStyle.hair, "bob");
    assert.equal(femaleStyle.garment, "casual");
    const execStyle = resolveCharacterStyleDefaults({ name: "Elena Vance", role: "corporate executive", gender: "female" });
    assert.equal(execStyle.garment, "blazer");

    const abeStyle = resolveCharacterStyleDefaults({ name: "Abraham Lincoln" });
    assert.equal(abeStyle.garment, "frock_coat");
    assert.equal(abeStyle.headgear, "stovepipe");
    assert.equal(abeStyle.facialHair, "chin_beard");

    // 2. Compile rigged GLB with 4 embedded looping animations
    const compiler = new TornusCharacterCompiler(tmpDir);
    const compiled = await compiler.compile({
      name: "Marcus Valerius",
      role: "Roman Centurion",
      heightMeters: 1.82,
      animations: ["idle", "walk", "talk", "salute"],
    });

    assert.equal(compiled.ok, true);
    assert.equal(compiled.cached, false);
    assert.ok(compiled.byteLength > 20_000, `Expected rich rigged GLB > 20KB, got ${compiled.byteLength}`);
    assert.equal(compiled.boneNames.length, UNIVERSAL_SKELETON_BONES.length);
    assert.deepEqual(compiled.animationNames, ["idle", "walk", "talk", "salute"]);
    assert.equal(compiled.voice.language, "la");
    assert.equal(compiled.voice.primaryVoice, "im_nicola");
    assert.ok(fs.existsSync(compiled.diskPath));

    // 3. Structural GLB 2.0 validator + failing controls
    const glbBytes = fs.readFileSync(compiled.diskPath);
    const check = validateGlb20(glbBytes);
    assert.equal(check.valid, true, `GLB validation failed: ${check.errors.join("; ")}`);
    assert.equal(validateGlb20(Buffer.from("not a glb")).valid, false);
    assert.throws(() => compiler.resolveCachedGlb("../../etc/passwd"));
    assert.throws(() => compiler.resolveCachedGlb("evil.txt"));

    // 4. Parse the raw binary GLB through Three.js's real GLTFLoader to prove cross-engine compatibility!
    ensureNodeGltfImageGlobals();
    const loader = new GLTFLoader();
    const ab = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
    const parsed = await new Promise<any>((resolve, reject) => {
      loader.parse(ab, "", resolve, reject);
    });

    assert.ok(parsed.scene, "GLTFLoader must produce a valid scene");
    assert.equal(parsed.animations.length, 4, "GLTFLoader must load all 4 embedded animation clips");
    const clipNames = parsed.animations.map((a: THREE.AnimationClip) => a.name).sort();
    assert.deepEqual(clipNames, ["idle", "salute", "talk", "walk"]);

    let skinnedMeshCount = 0;
    let skeletonBoneCount = 0;
    parsed.scene.updateMatrixWorld(true);
    parsed.scene.traverse((obj: THREE.Object3D) => {
      const sm = obj as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh) {
        skinnedMeshCount++;
        skeletonBoneCount = Math.max(skeletonBoneCount, sm.skeleton?.bones.length ?? 0);
      }
    });
    assert.ok(skinnedMeshCount >= 5, `Expected multi-material skinned primitives, got ${skinnedMeshCount}`);
    assert.equal(skeletonBoneCount, UNIVERSAL_SKELETON_BONES.length);

    // Ground contact check: character's boots must rest flush at y = 0 and stand >= 1.8m (plus crest!)
    const box = new THREE.Box3().setFromObject(parsed.scene);
    assert.ok(Math.abs(box.min.y) < 0.025, `Expected boots flush at y=0, got min.y=${box.min.y.toFixed(4)}`);
    assert.ok(box.max.y > 1.8 && box.max.y < 2.25, `Expected realistic centurion height with crest, got max.y=${box.max.y.toFixed(3)}`);

    // Skeleton anatomical hierarchy sanity check (catches collapsed/zeroed joint positions immediately!)
    const footL = parsed.scene.getObjectByName("foot_l")!;
    const footR = parsed.scene.getObjectByName("foot_r")!;
    const pelvis = parsed.scene.getObjectByName("pelvis")!;
    const head = parsed.scene.getObjectByName("head")!;
    const pFootL = new THREE.Vector3();
    const pFootR = new THREE.Vector3();
    const pPelvis = new THREE.Vector3();
    const pHead = new THREE.Vector3();
    footL.getWorldPosition(pFootL);
    footR.getWorldPosition(pFootR);
    pelvis.getWorldPosition(pPelvis);
    head.getWorldPosition(pHead);
    assert.ok(Math.abs(pFootL.x - pFootR.x) > 0.12, `Feet must be hip-width apart, got dx=${Math.abs(pFootL.x - pFootR.x).toFixed(3)}`);
    assert.ok(pHead.y > pPelvis.y + 0.5 && pPelvis.y > pFootL.y + 0.6, "Skeleton vertical hierarchy head > pelvis > foot must hold");

    // 5. Second compile hits disk cache cleanly
    const cached = await compiler.compile({
      name: "Marcus Valerius",
      role: "Roman Centurion",
      heightMeters: 1.82,
      animations: ["idle", "walk", "talk", "salute"],
    });
    assert.equal(cached.cached, true);
    assert.equal(cached.hash, compiled.hash);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Multilingual & Classical Latin IPA G2P, 54-voice casting, and pure-Node WAV viseme timeline extraction", async () => {
  // 1. All 54 bundled Kokoro voices + supported languages
  assert.equal(KOKORO_VOICES.length, 54);
  assert.ok(SUPPORTED_TTS_LANGUAGES.includes("la"));
  assert.ok(SUPPORTED_TTS_LANGUAGES.includes("la-eccl"));
  assert.ok(SUPPORTED_TTS_LANGUAGES.includes("cy"));
  assert.equal(normalizeTtsLanguage("Classical Latin"), "la");
  assert.equal(normalizeTtsLanguage("Ecclesiastical Latin"), "la-eccl");
  assert.equal(normalizeTtsLanguage("Welsh"), "cy");

  // 2. Classical vs Ecclesiastical Latin phonetics (hard c + w vs soft ch + v)
  const classical = textToKokoroIpa("Salve, centurio! Cohortem ad vallum duc!", "la");
  const eccl = textToKokoroIpa("Salve, centurio! Cohortem ad vallum duc!", "la-eccl");
  assert.ok(classical.includes("w"), `Classical Latin must render 'v' as /w/: ${classical}`);
  assert.ok(classical.includes("k"), `Classical Latin must render 'c' as hard /k/: ${classical}`);
  assert.ok(classical.includes("ˈ"), `Classical Latin must assign primary word stress: ${classical}`);
  assert.ok(eccl.includes("ʧ") && eccl.includes("v"), `Ecclesiastical Latin must render soft ce->ʧ and v->v: ${eccl}`);
  assert.notEqual(classical, eccl);

  // Welsh, Italian, French, Spanish, German non-empty IPA
  for (const [lang, sample] of [
    ["cy", "Bore da, gyfaill! Mae'r castell yn gryf."],
    ["it", "Buongiorno, comandante! Tutto pronto."],
    ["fr", "Bonjour, capitaine! Les murs tiennent."],
    ["es", "Buenos dias, centurion! Todo listo."],
    ["de", "Guten Tag! Die Wache steht bereit."],
  ] as const) {
    const ipa = textToKokoroIpa(sample, lang);
    assert.ok(ipa.length >= 10, `Expected non-empty IPA for ${lang}, got "${ipa}"`);
  }

  // 3. Language-aware voice casting
  const romanCent = pickVoiceForCharacter({ character: "Marcus Valerius Centurion", language: "la" });
  const romanMatron = pickVoiceForCharacter({ character: "Julia Matron", voiceStyle: "female", language: "la" });
  assert.equal(romanCent.primaryVoice, "im_nicola");
  assert.equal(romanMatron.primaryVoice, "if_sara");
  assert.equal(romanCent.language, "la");

  // 4. Pure-Node WAV viseme timeline extraction + mandatory failing controls
  const silentWav = encodePcmFloat32ToWav(new Float32Array(24000 * 0.3), 24000);
  const silentTl = extractVisemeTimelineFromWav(silentWav, 30);
  assert.ok(silentTl.frames.length >= 8);
  assert.equal(silentTl.frames.some((f) => f.speaking), false, "Silence must produce 0 speaking frames");

  const lowTl = extractVisemeTimelineFromWav(makeSineWav(440), 30);
  const midTl = extractVisemeTimelineFromWav(makeSineWav(1180), 30);
  const highTl = extractVisemeTimelineFromWav(makeSineWav(2900), 30);

  const lowMid = lowTl.frames[Math.floor(lowTl.frames.length / 2)];
  const midMid = midTl.frames[Math.floor(midTl.frames.length / 2)];
  const highMid = highTl.frames[Math.floor(highTl.frames.length / 2)];

  assert.equal(lowMid.speaking, true);
  assert.ok(lowMid.ou > lowMid.ee, `440 Hz rounded vowel must favor ou (${lowMid.ou}) > ee (${lowMid.ee})`);
  assert.equal(midMid.speaking, true);
  assert.ok(midMid.aa > midMid.ou && midMid.aa > midMid.ee, `1180 Hz open vowel must favor aa (${midMid.aa})`);
  assert.ok(midMid.jawOpen > 0.35, `Mid vowel must open jaw, got ${midMid.jawOpen}`);
  assert.equal(highMid.speaking, true);
  assert.ok(highMid.ee > highMid.ou && highMid.ee > highMid.aa, `2900 Hz spread vowel must favor ee (${highMid.ee})`);

  // 5. Real local Kokoro-82M Classical Latin synthesis check (when ONNX cache is present locally!)
  const localModelDir = path.join(REPO_ROOT, ".tornus-cache", "tts", "models", "onnx-community", "Kokoro-82M-v1.0-ONNX");
  if (fs.existsSync(localModelDir)) {
    const engine = new TornusTtsEngine(REPO_ROOT);
    const synth = await engine.synthesize({
      text: "Salve, centurio!",
      character: "Marcus Centurion",
      language: "la",
    });
    assert.equal(synth.language, "la");
    assert.equal(synth.wavBuffer.subarray(0, 4).toString("ascii"), "RIFF");
    assert.ok(synth.wavBuffer.byteLength > 12_000, `Expected real Latin WAV > 12KB, got ${synth.wavBuffer.byteLength}`);
    assert.ok(synth.durationSec > 0.4, `Expected spoken Latin duration > 0.4s, got ${synth.durationSec}`);
    assert.ok(
      synth.visemes.frames.some((f) => f.speaking && f.jawOpen > 0.15),
      "Real synthesized Latin WAV must yield active speaking viseme frames"
    );
    assert.throws(() => engine.resolveCachedFile("../../etc/passwd"));
  }
});

test("Host-agnostic Batched Snap Crowd Engine packs multi-agent calls, prevents argmax cloning, and arbitrates social pairs", async () => {
  const recordedStates: string[] = [];
  let classifyCalls = 0;

  // Deterministic fake SnapClient verifying exact batching & calibrated distribution flow
  const fakeSnap = {
    async classifyMulti(params: { state: string; questions: Record<string, { criteria: Record<string, string> }> }): Promise<SnapMultiChoiceResponse> {
      classifyCalls++;
      recordedStates.push(params.state);
      const answers: SnapMultiChoiceResponse["answers"] = {};
      for (const [qKey, spec] of Object.entries(params.questions)) {
        const keys = Object.keys(spec.criteria);
        const probs: Record<string, number> = {};
        // Deliberately give identical probability distributions across all legionaries to prove anti-cloning!
        const weights = [0.36, 0.28, 0.20, 0.16];
        for (let i = 0; i < keys.length; i++) {
          probs[keys[i]] = weights[i] ?? Number((0.1 / keys.length).toFixed(3));
        }
        answers[qKey] = { choice: keys[0], confidence: probs[keys[0]], probabilities: probs };
      }
      return {
        answers,
        latencyMs: 42,
        inputTokens: 480,
        estimatedUsd: 0.0001,
        model: "snap-mock",
        fallback: false,
      };
    },
  } as unknown as SnapClient;

  // Build a 20-agent Roman fort garrison (2 centurions, 14 identical-role legionaries, 4 artisans/traders)
  const agents: CrowdAgentState[] = [
    {
      id: "cent_1",
      name: "Marcus Valerius",
      role: "centurion",
      faction: "rome",
      rank: 3,
      language: "la",
      persona: "Stern veteran commander inspecting the west gate.",
      position: [0, 0, 0],
      currentAction: "inspect_gate",
      priorities: ["inspect_gate", "brief_troops"],
      choices: ["brief_troops", "inspect_gate", "patrol_rampart", "consult_principia"],
    },
    {
      id: "cent_2",
      name: "Lucius Cassius",
      role: "centurion",
      faction: "rome",
      rank: 3,
      language: "la",
      persona: "Pragmatic officer overseeing barracks drill.",
      position: [45, 0, 12],
      choices: ["brief_troops", "patrol_rampart", "inspect_gate", "rest_by_fire"],
    },
  ];
  for (let i = 0; i < 14; i++) {
    agents.push({
      id: `leg_${i + 1}`,
      name: `Miles ${i + 1}`,
      role: "legionary",
      faction: "rome",
      rank: 1,
      language: "la",
      persona: "Roman auxiliary legionary stationed at Segontium fort.",
      position: [i < 4 ? 3 + i * 1.8 : 25 + (i % 5) * 3, 0, i < 4 ? 2 : 18 + Math.floor(i / 5) * 3],
      choices: ["patrol_rampart", "salute_officer", "chat_with_comrade", "guard_gate"],
    });
  }
  for (let i = 0; i < 4; i++) {
    agents.push({
      id: `civ_${i + 1}`,
      name: `Trader ${i + 1}`,
      role: "merchant",
      faction: "vicus",
      rank: 0,
      language: "cy",
      persona: "Local Brythonic trader selling grain and hides near the fort.",
      position: [-30 + i * 2.5, 0, 5],
      choices: ["trade_goods", "chat_with_comrade", "tend_stall", "greet_traveler"],
    });
  }

  const crowd = new TornusCrowdEngine(fakeSnap);
  const res = await crowd.decideBatch({
    worldContext: "Segontium Roman fort at dusk",
    agents,
    pointsOfInterest: [
      { id: "west_gate", label: "West Gate", kind: "gate", position: [2, 0, -4] },
      { id: "principia", label: "Principia HQ", kind: "hq", position: [20, 0, 0] },
    ],
    seed: 1337,
    temperature: 0.9,
    socialRadiusMeters: 14,
  });

  assert.equal(res.ok, true);
  assert.equal(res.decisions.length, 20);
  // 20 agents packed at 8 per call => exactly 3 Snap calls (NOT 20!)
  assert.equal(classifyCalls, 3, `Expected 3 batched Snap calls for 20 agents, got ${classifyCalls}`);
  assert.equal(res.snapBatches, 3);
  assert.equal(res.liveSnapAgents, 20);
  assert.equal(res.fallbackAgents, 0);

  // Hierarchy propagation: legionaries standing near cent_1 saw OFFICER Marcus Valerius in their Snap prompt
  assert.ok(
    recordedStates[0].includes("OFFICER, centurion"),
    "Nearby subordinates must receive higher-rank OFFICER cue in batched Snap context"
  );

  // Anti-argmax cloning across 14 identical-role legionaries
  const legChoices = new Set(res.decisions.filter((d) => d.role === "legionary").map((d) => d.choice));
  assert.ok(legChoices.size >= 3, `Expected diverse legionary choices (>=3), got ${Array.from(legChoices).join(", ")}`);

  // Staggered dwell timers (not identical lockstep!)
  const uniqueDwells = new Set(res.decisions.map((d) => d.nextDecisionInSec));
  assert.ok(uniqueDwells.size >= 10, "Crowd decisions must return staggered nextDecisionInSec timers");

  // Social turn-taking: no two mutually paired agents both claim isSpeaker=true!
  const byId = new Map(res.decisions.map((d) => [d.id, d]));
  for (const d of res.decisions) {
    if (d.targetAgentId && d.isSpeaker) {
      const partner = byId.get(d.targetAgentId);
      if (partner && partner.targetAgentId === d.id) {
        assert.equal(partner.isSpeaker, false, `Both ${d.id} and ${partner.id} claimed speaker floor simultaneously!`);
      }
    }
  }

  // Language-specific voice casting preserved per agent
  const romanVoice = byId.get("leg_1")!;
  const welshVoice = byId.get("civ_1")!;
  assert.equal(romanVoice.language, "la");
  assert.equal(romanVoice.voice.primaryVoice, "im_nicola");
  assert.equal(welshVoice.language, "cy");
  assert.ok(welshVoice.voice.primaryVoice.startsWith("b"), "Welsh agent should cast British-accented voice");

  // Direct sampleCalibratedChoice repeat-decay sanity check
  let repeatCount = 0;
  let s = 42;
  const rng = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 200; i++) {
    const pick = sampleCalibratedChoice({
      probabilities: { a: 0.5, b: 0.5 },
      choices: ["a", "b"],
      temperature: 0.85,
      recentAction: "a",
      rng,
    });
    if (pick.choice === "a") repeatCount++;
  }
  assert.ok(repeatCount < 90, `Repeat decay should favor switching away from recentAction, got ${repeatCount}/200`);
});

test("End-to-end Mode 2/3 HTTP Bridge serves Character GLB, Multilingual Voices, Batched Snap Crowds & Wrap Grounding", async () => {
  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), "tornus-wrap-host-"));
  fs.writeFileSync(
    path.join(tmpApp, "tornus.json"),
    JSON.stringify(
      {
        name: "generic-webgpu-fort",
        mode: "wrap",
        defaultTier: "systems",
        capabilities: {
          renderer: "webgpu-custom",
          gltfModels: true,
          pbrTextures: true,
        },
        layers: {
          layer0_exclude: ["node_modules/**"],
          layer1_frozen: ["tornus.json"],
          layer2b_systems: ["src/**"],
          layer2a_content: ["src/world/**"],
        },
      },
      null,
      2
    )
  );
  fs.mkdirSync(path.join(tmpApp, "src", "world"), { recursive: true });
  fs.writeFileSync(path.join(tmpApp, "src", "world", "fort.ts"), "export const fort = 'ok';\n");

  // Verify manifest capability auto-inference for non-Three.js engines (webgpu-custom, blender, unreal, godot)
  const capsWebgpu = resolveAppCapabilities(tmpApp, "wrap", {
    name: "generic-webgpu-fort",
    defaultTier: "systems",
    capabilities: { renderer: "webgpu-custom", gltfModels: true },
    layers: { layer0_exclude: [], layer1_frozen: [], layer2b_systems: [], layer2a_content: [] },
  });
  assert.equal(capsWebgpu.characterGlb, true);
  assert.equal(capsWebgpu.npcCrowd, true);
  assert.equal(capsWebgpu.multilingualTts, true);

  const capsBlender = resolveAppCapabilities(tmpApp, "wrap", {
    name: "blender-scene",
    defaultTier: "systems",
    capabilities: { renderer: "blender" },
    layers: { layer0_exclude: [], layer1_frozen: [], layer2b_systems: [], layer2a_content: [] },
  });
  assert.equal(capsBlender.characterGlb, true);
  assert.equal(capsBlender.npcCrowd, true);

  // Verify wrap-mode grounding injects the generalizable host-agnostic contract
  const bundle: PreBuildGroundingBundle = {
    sceneIntent: "additive",
    sceneIntentReason: "Populate fort with legionaries",
    references: [],
    assets: [],
    elapsedMs: 1,
    estimatedUsd: 0,
  };
  const execGrounding = formatGroundingForExecutor(bundle, "wrap", capsWebgpu);
  const expGrounding = formatGroundingForExpander(bundle, "wrap", capsWebgpu);
  assert.ok(execGrounding.includes("/api/tornus/character/compile"));
  assert.ok(execGrounding.includes("/api/npc/decide-batch"));
  assert.ok(execGrounding.includes("/api/npc/tts"));
  assert.ok(expGrounding.includes("/api/tornus/character/compile"));

  // Boot real local Mode 3 / Connect API Bridge on ephemeral port 0
  const bridge = await startConnectApiBridge({
    port: 0,
    repoRoot: REPO_ROOT,
    targetDir: tmpApp,
  });

  try {
    // 1. GET /api/npc/voices
    const voicesRes = await fetch(`${bridge.url}/api/npc/voices`).then((r) => r.json());
    assert.equal(voicesRes.provider, "kokoro");
    assert.equal(voicesRes.voices.length, 54);
    assert.ok(voicesRes.languages.includes("la"));
    assert.ok(voicesRes.languages.includes("cy"));

    // 2. POST /api/tornus/character/compile -> GET <glbUrl>
    const compRes = await fetch(`${bridge.url}/api/tornus/character/compile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Gaius Rufus",
        role: "Roman Legionary",
        language: "la",
        animations: ["idle", "walk", "salute"],
      }),
    });
    assert.equal(compRes.status, 200);
    const compJson = (await compRes.json()) as any;
    assert.equal(compJson.ok, true);
    assert.ok(compJson.glbUrl.startsWith("/api/tornus/character/glb/"));

    const glbResp = await fetch(`${bridge.url}${compJson.glbUrl}`);
    assert.equal(glbResp.status, 200);
    assert.equal(glbResp.headers.get("content-type"), "model/gltf-binary");
    const glbBuf = Buffer.from(await glbResp.arrayBuffer());
    assert.equal(validateGlb20(glbBuf).valid, true);

    // 3. Path traversal guard on GLB and TTS cache routes
    const badGlb = await fetch(`${bridge.url}/api/tornus/character/glb/..%2f..%2fetc%2fpasswd`);
    assert.equal(badGlb.status, 400);
    const badTts = await fetch(`${bridge.url}/api/npc/tts/cache/..%2f..%2fetc%2fpasswd`);
    assert.equal(badTts.status, 400);

    // 4. POST /api/npc/decide-batch (works cleanly over real HTTP even without external API calls)
    const batchRes = await fetch(`${bridge.url}/api/npc/decide-batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        worldContext: "Roman fort watch change",
        maxLiveSnapPerTick: 0, // force deterministic local fallback so unit test spends $0
        seed: 99,
        agents: [
          {
            id: "c1",
            name: "Centurion Titus",
            role: "centurion",
            rank: 3,
            language: "la",
            persona: "Veteran fort commander",
            position: [0, 0, 0],
            choices: ["inspect_gate", "brief_troops", "patrol_rampart"],
          },
          {
            id: "l1",
            name: "Miles Quintus",
            role: "legionary",
            rank: 1,
            language: "la",
            persona: "Gate sentinel",
            position: [2, 0, 1],
            choices: ["salute_officer", "guard_gate", "chat_with_comrade"],
          },
        ],
      }),
    });
    assert.equal(batchRes.status, 200);
    const batchJson = (await batchRes.json()) as any;
    assert.equal(batchJson.ok, true);
    assert.equal(batchJson.decisions.length, 2);
    assert.equal(batchJson.decisions[0].language, "la");
  } finally {
    await bridge.close();
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }
});
