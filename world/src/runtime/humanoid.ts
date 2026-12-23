import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import {
  buildSmoothProceduralHumanRig,
  compileParametricMakeHuman,
  type CompiledHumanoidRig,
  type HumanoidAppearanceOptions,
  type HumanoidFaceMorphs,
  type HumanoidFacialHairStyle,
  type HumanoidGarmentPreset,
  type HumanoidHairStyle,
  type HumanoidHeadgear,
} from "./humanCompiler";
import type { TornusMaterialsKit } from "./materials";
import {
  applyTerrainFootPlantIk,
  fetchCmuBvhClipText,
  retargetBvhToHumanoidClip,
  type RetargetedMotionClip,
} from "./motionRetarget";
import type { SpeechEnvelopeFrame, VoiceBlendSpec } from "./types";

export type {
  HumanoidAppearanceOptions,
  HumanoidFaceMorphs,
  HumanoidFacialHairStyle,
  HumanoidGarmentPreset,
  HumanoidHairStyle,
  HumanoidHeadgear,
};

export type HumanoidMotionSet = "auto" | "courtyard_conversational" | "patrol" | "procedural";

export interface HumanoidVoiceOptions {
  /** Named Kokoro neural voice ID (e.g. `"am_michael"`, `"am_puck"`, `"bm_george"`, `"af_heart"`). */
  preset?: string;
  /** Multi-voice style blend weights interpolated on the fly. */
  blend?: VoiceBlendSpec[];
  /** Natural-language vocal style hint for automatic casting. */
  style?: string;
  /** Default speech playback rate (`0.7..1.4`). */
  rate?: number;
}

export type HumanoidEquipmentKind =
  | "rifle"
  | "sniper_rifle"
  | "silenced_pistol"
  | "pistol"
  | "sword"
  | "flashlight"
  | "staff"
  | "clipboard"
  | "none";

export type HumanoidAnimationMode =
  | "idle"
  | "talk"
  | "walk"
  | "run"
  | "aim"
  | "fire"
  | "crouch"
  | "alert"
  | "dead";

export interface HumanoidOptions {
  /** Primary jacket / coat / armor hex or CSS color (e.g., 0x4b563b for olive uniform). */
  uniformColor?: THREE.ColorRepresentation;
  /** Secondary trouser / leg color (defaults to slightly darker uniform). */
  pantsColor?: THREE.ColorRepresentation;
  /** Boot / shoe color (default dark leather 0x221b16). */
  bootColor?: THREE.ColorRepresentation;
  /** Skin tone color (default 0xd5a988). */
  skinColor?: THREE.ColorRepresentation;
  /** Optional tactical belt/webbing color (default 0x2b241d). */
  beltColor?: THREE.ColorRepresentation;
  /** Optional colored shoulder epaulettes / insignia (e.g., 0x9c2222). */
  epauletteColor?: THREE.ColorRepresentation;
  /** Optional headgear style. */
  headgear?: HumanoidHeadgear;
  /** Headgear primary color (e.g., 0x4c5358 for grey ushanka or 0x4b563b for cap). */
  headgearColor?: THREE.ColorRepresentation;
  /** Held weapon or equipment mounted cleanly in the character's articulated hands. */
  weapon?: HumanoidEquipmentKind;
  /** Uniform scale multiplier (1.0 = ~1.78m tall adult with feet flush at y = 0). */
  scale?: number;
  /** Optional debug/semantic name attached to the root group (also used for automatic voice casting). */
  name?: string;
  /** Optional semantic/historical role (e.g. `"Roman Centurion"`, `"1860s statesman"`, `"stand-up comedian"`) forwarded to `/api/tornus/character/compile`. */
  role?: string;
  /** Optional composable outfit grammar forwarded to the host-agnostic character compiler. */
  outfitSpec?: Record<string, unknown>;
  /** Optional generalizable 3D asset queries (`headgear`, `torso`, `sidearm`) for Objaverse mounting. */
  assetQueries?: { headgear?: string[]; torso?: string[]; sidearm?: string[] };
  /** Optional spoken language tag (e.g. `"en-us"`, `"la"`, `"it"`). */
  language?: string;
  /** Hardware-adaptive fidelity profile (`"performance" | "balanced" | "cinematic"`). */
  fidelityProfile?: "performance" | "balanced" | "cinematic";
  /** Parametric anatomical appearance (height, age, weight, face structure, hair, beard, fabric/garment). */
  appearance?: HumanoidAppearanceOptions;
  /** Default neural voice profile attached to this character. */
  voice?: HumanoidVoiceOptions;
  /** Motion capture behavior: `"auto"` / `"courtyard_conversational"` streams & retargets CMU `.bvh` clips; `"procedural"` uses pure procedural kinematics. */
  motionSet?: HumanoidMotionSet;
  /** Force the fast smooth procedural skinned rig without fetching upstream MakeHuman CC0 data. */
  useProceduralOnly?: boolean;
}

export interface HumanoidUpdateState {
  mode?: HumanoidAnimationMode;
  /** Horizontal movement speed in m/s (drives stride cadence orthogonally—never blocked by `mode: "talk"`!). */
  speed?: number;
  /** Explicit orthogonal talking flag (layers conversational gestures + gaze on top of walking or standing). */
  talking?: boolean;
  /** Explicit seated posture flag (folds hips/knees cleanly for benches/chairs while keeping torso/head expressive). */
  seated?: boolean;
  /** Optional world-space point for eye/head/torso/weapon aiming. */
  aimTarget?: THREE.Vector3 | null;
  /** Live audio lip-sync envelope frame (can also be fed automatically via `setSpeechEnvelope`). */
  speechEnvelope?: SpeechEnvelopeFrame | null;
  /** Set true on frames when firing to trigger recoil kick + 3D muzzle flash. */
  triggerFire?: boolean;
}

export interface HumanoidHandle {
  readonly group: THREE.Group;
  readonly hips: THREE.Object3D;
  readonly torso: THREE.Object3D;
  readonly head: THREE.Object3D;
  readonly weaponGroup: THREE.Group | null;
  /** Default neural voice specification configured for this character (pass straight into `runtime.audio.speak`). */
  readonly voice: HumanoidVoiceOptions | undefined;
  /** Advance skeletal mo-cap / procedural locomotion, layered talk gestures, gaze, blink, terrain IK & lip-sync cleanly each frame. */
  update(dt: number, state?: HumanoidUpdateState): void;
  /** Feed live speech amplitude & vowel viseme weights (called automatically by `runtime.audio.speak(..., { humanoid })`). */
  setSpeechEnvelope(frame: SpeechEnvelopeFrame): void;
  /** Stream, retarget, and play any CMU MoCap `.bvh` clip by semantic slot (`"walk"`, `"stroll"`, `"run"`, `"talk"`, `"laugh"`, `"sit"`) or CMU ID (`"18_08"`). */
  playMotion(slotOrId: string, opts?: { upperBodyOnly?: boolean; loop?: boolean }): Promise<void>;
  /** Inspect active rig source (`"makehuman-cc0"` vs `"procedural-skinned"`), loaded motions, and bone names. */
  getRigInfo(): { source: "makehuman-cc0" | "procedural-skinned"; activeMotions: string[]; boneNames: string[] };
  /** World position of the weapon barrel muzzle (for accurate tracers/projectiles). */
  getMuzzleWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** World position of the character's head center (~1.68m above feet; mount floating labels at `headPos.y + 0.45`). */
  getHeadWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** World position of the character's upper torso center. */
  getTorsoWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** Dispose all geometries, materials, and animation mixers owned by this humanoid. */
  dispose(): void;
}

export type FirstPersonWeaponKind =
  | "silenced_pistol"
  | "pistol"
  | "rifle"
  | "sniper_rifle"
  | "flashlight"
  | "sword"
  | "scanner";

export interface FirstPersonWeaponOptions {
  kind: FirstPersonWeaponKind;
  /** Sleeve / cuff color (default dark navy/charcoal tuxedo or tactical sleeve 0x1b2028). */
  sleeveColor?: THREE.ColorRepresentation;
  /** Hand/glove color (default skin 0xd2a482 or dark glove). */
  handColor?: THREE.ColorRepresentation;
  /** Optional weapon primary body accent color. */
  accentColor?: THREE.ColorRepresentation;
}

export interface FirstPersonWeaponUpdateState {
  isMoving?: boolean;
  isSprinting?: boolean;
  isAiming?: boolean;
  isCrouching?: boolean;
}

export interface FirstPersonWeaponHandle {
  readonly group: THREE.Group;
  readonly kind: FirstPersonWeaponKind;
  /** Update walk sway, ADS alignment, recoil recovery, muzzle flash, and reload animation. */
  update(dt: number, state?: FirstPersonWeaponUpdateState): void;
  /** Trigger crisp recoil kickback, slide blowback, and muzzle flash. */
  fire(): void;
  /** Trigger brief tilt-and-snap reload animation. */
  reload(durationSec?: number): void;
  /** Toggle visibility when switching equipped items. */
  setVisible(visible: boolean): void;
  /** World position of the first-person barrel tip. */
  getMuzzleWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** Detach from camera and free GPU resources. */
  dispose(): void;
}

function makeMat(
  color: THREE.ColorRepresentation,
  roughness = 0.78,
  metalness = 0.08,
  extra?: Partial<THREE.MeshStandardMaterialParameters>
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...extra,
  });
}

function buildEquipmentMesh(kind: HumanoidEquipmentKind): {
  group: THREE.Group;
  muzzle: THREE.Object3D;
  flash: THREE.Mesh;
} | null {
  if (kind === "none") return null;

  const group = new THREE.Group();
  group.name = `equipment_${kind}`;
  const gunmetal = makeMat(0x23262b, 0.36, 0.78);
  const darkSteel = makeMat(0x16181c, 0.3, 0.85);
  const wood = makeMat(0x5b3720, 0.74, 0.06);
  const flashMat = new THREE.MeshBasicMaterial({
    color: 0xffdf82,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });

  const muzzle = new THREE.Object3D();
  const flash = new THREE.Mesh(new THREE.OctahedronGeometry(0.065, 0), flashMat);
  flash.scale.set(0.8, 0.8, 1.9);
  flash.visible = false;
  muzzle.add(flash);

  // Weapon points along +Z in hand-local space so raising the arm aims forward cleanly.
  if (kind === "rifle" || kind === "sniper_rifle") {
    const isSniper = kind === "sniper_rifle";
    // Receiver
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.075, isSniper ? 0.34 : 0.28), gunmetal);
    receiver.position.set(0, 0.02, 0.08);
    group.add(receiver);
    // Stock
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.082, 0.24), wood);
    stock.position.set(0, -0.005, -0.15);
    stock.rotation.x = 0.08;
    group.add(stock);
    // Pistol grip
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.1, 0.042), isSniper ? wood : darkSteel);
    grip.position.set(0, -0.05, -0.02);
    grip.rotation.x = -0.25;
    group.add(grip);
    // Wooden handguard
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.056, isSniper ? 0.34 : 0.22), wood);
    handguard.position.set(0, 0.015, isSniper ? 0.38 : 0.3);
    group.add(handguard);
    // Barrel + gas tube
    const barrelLen = isSniper ? 0.56 : 0.34;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, barrelLen, 8), darkSteel);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.026, (isSniper ? 0.54 : 0.42) + barrelLen * 0.3);
    group.add(barrel);
    // Front sight post
    const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.042, 0.016), darkSteel);
    frontSight.position.set(0, 0.052, isSniper ? 0.92 : 0.66);
    group.add(frontSight);
    // Curved banana magazine (AK/KF7 silhouette) or sniper box mag
    const mag = new THREE.Mesh(
      new THREE.BoxGeometry(0.034, isSniper ? 0.1 : 0.17, 0.06),
      darkSteel
    );
    mag.position.set(0, isSniper ? -0.055 : -0.085, 0.13);
    mag.rotation.x = isSniper ? 0.06 : 0.24;
    group.add(mag);
    if (isSniper) {
      // Mounted optical scope
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.02, 0.28, 10), darkSteel);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.095, 0.1);
      group.add(scope);
    }
    muzzle.position.set(0, 0.026, isSniper ? 0.98 : 0.72);
    group.add(muzzle);
  } else if (kind === "silenced_pistol" || kind === "pistol") {
    const isSilenced = kind === "silenced_pistol";
    const slide = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.046, 0.2), darkSteel);
    slide.position.set(0, 0.03, 0.07);
    group.add(slide);
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.105, 0.045), gunmetal);
    grip.position.set(0, -0.035, 0.0);
    grip.rotation.x = -0.22;
    group.add(grip);
    if (isSilenced) {
      const suppressor = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.2, 10), darkSteel);
      suppressor.rotation.x = Math.PI / 2;
      suppressor.position.set(0, 0.032, 0.26);
      group.add(suppressor);
      flash.scale.set(0.35, 0.35, 0.8);
      muzzle.position.set(0, 0.032, 0.37);
    } else {
      muzzle.position.set(0, 0.032, 0.19);
    }
    group.add(muzzle);
  } else if (kind === "sword") {
    // Canonical upright blade frame: +Y = hilt->tip, ±Z = wide cutting edges (knuckles forward), ±X = thin blade flat (palm face)
    const hilt = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, 0.14, 10), wood);
    hilt.position.set(0, 0.0, 0);
    group.add(hilt);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.022, 0.095), gunmetal);
    guard.position.set(0, 0.075, 0);
    group.add(guard);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.48, 0.046), makeMat(0xb8c2cc, 0.25, 0.88));
    blade.position.set(0, 0.32, 0);
    group.add(blade);
    muzzle.position.set(0, 0.58, 0);
    group.add(muzzle);
  } else if (kind === "flashlight") {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.02, 0.22, 10), darkSteel);
    body.rotation.x = Math.PI / 2;
    body.position.set(0, 0, 0.06);
    group.add(body);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.024, 0.04, 10), makeMat(0xfff3c4, 0.2, 0.1, { emissive: 0xffe49e, emissiveIntensity: 0.9 }));
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, 0, 0.18);
    group.add(lens);
    muzzle.position.set(0, 0, 0.21);
    group.add(muzzle);
  } else if (kind === "staff") {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 1.75, 8), wood);
    pole.position.set(0, 0.25, 0.04);
    group.add(pole);
    muzzle.position.set(0, 1.15, 0.04);
    group.add(muzzle);
  } else if (kind === "clipboard") {
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.32, 0.016), wood);
    board.position.set(0, 0.06, 0.1);
    board.rotation.x = -0.6;
    group.add(board);
    const paper = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.27, 0.019), makeMat(0xe8e6df, 0.9, 0));
    paper.position.set(0, 0.06, 0.104);
    paper.rotation.x = -0.6;
    group.add(paper);
    muzzle.position.set(0, 0.08, 0.14);
    group.add(muzzle);
  }

  group.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return { group, muzzle, flash };
}

/**
 * Layer-1 Generalizable Articulated Humanoid Rig.
 *
 * Builds an immediately visible smooth GPU-skinned anatomical character (`THREE.SkinnedMesh` on the
 * canonical MakeHuman `game_engine` skeleton) and seamlessly upgrades in-place to a bespoke morphed
 * MakeHuman CC0 1.0 13.4k-vertex human with TSL subsurface skin, conformal skinned garments, glossy eyes,
 * facial blink/viseme morph targets, and retargeted CMU `.bvh` motion capture layered cleanly over
 * orthogonal walk + talk + gaze + terrain foot-plant IK.
 */
// Serialize MakeHuman async compilation & GPU swap so spawning crowds (e.g. Dam guards)
// yields past the host scene's boot sky PMREM bake (`bakeSkyProbe`) and never stalls a single frame!
let makeHumanBootYieldDone = false;
let makeHumanUpgradeTail: Promise<void> = Promise.resolve();
function enqueueMakeHumanUpgrade(task: () => Promise<void>): void {
  makeHumanUpgradeTail = makeHumanUpgradeTail
    .then(async () => {
      const waitMs = makeHumanBootYieldDone ? 120 : 750;
      makeHumanBootYieldDone = true;
      await new Promise<void>((r) => setTimeout(r, waitMs));
      await task();
      await new Promise<void>((r) => setTimeout(r, 110));
    })
    .catch(() => {
      // Keep queue alive if one upgrade fails
    });
}

const sharedCharacterGltfLoader = new GLTFLoader();
const sharedCompiledGlbCache = new Map<string, Promise<THREE.Group>>();
const sharedEquipmentGlbCache = new Map<
  string,
  Promise<{ template: THREE.Group; assetId?: string } | null>
>();

const EQUIPMENT_OBJAVERSE_SPEC: Record<
  Exclude<HumanoidEquipmentKind, "none">,
  { query: string; targetLength: number; axis: "forward" | "up" }
> = {
  rifle: { query: "ak47 assault rifle", targetLength: 0.90, axis: "forward" },
  sniper_rifle: { query: "sniper rifle", targetLength: 1.12, axis: "forward" },
  silenced_pistol: { query: "silenced pistol handgun", targetLength: 0.36, axis: "forward" },
  pistol: { query: "9mm pistol handgun", targetLength: 0.24, axis: "forward" },
  sword: { query: "medieval longsword", targetLength: 1.12, axis: "up" },
  flashlight: { query: "tactical flashlight", targetLength: 0.24, axis: "forward" },
  staff: { query: "wooden staff", targetLength: 1.72, axis: "up" },
  clipboard: { query: "clipboard", targetLength: 0.32, axis: "up" },
};

/**
 * Derive era-appropriate Objaverse prop query & true physical scale directly from character role/name context
 * (Rule 4: Roman guards hold a ~0.74m Roman gladius, samurai hold a ~1.02m katana, medieval knights hold a ~1.12m longsword!).
 */
function resolveEquipmentObjaverseSpec(
  kind: Exclude<HumanoidEquipmentKind, "none">,
  ctx?: { role?: string; name?: string }
): { cacheKey: string; query: string; targetLength: number; axis: "forward" | "up" } {
  const base = EQUIPMENT_OBJAVERSE_SPEC[kind];
  if (kind === "sword") {
    const hint = `${ctx?.role ?? ""} ${ctx?.name ?? ""}`.toLowerCase();
    if (/\b(roman|centurion|legion|legionary|legionnaire|gladiator|greek|spartan|hoplite|ancient|segontium)\b/.test(hint)) {
      // Historical Pompeii Roman gladius: ~0.72 m total length (~52 cm blade + ~20 cm hilt -> full ~8.3 cm 4-finger bone grip!).
      return { cacheKey: "sword:roman", query: "roman gladius", targetLength: 0.72, axis: "up" };
    }
    if (/\b(samurai|shogun|ronin|katana|ninja|edo)\b/.test(hint)) {
      return { cacheKey: "sword:katana", query: "katana sword", targetLength: 1.00, axis: "up" };
    }
    return { cacheKey: "sword:medieval", query: "medieval longsword", targetLength: 1.06, axis: "up" };
  }
  return { cacheKey: kind, ...base };
}

/**
 * Wrap a compiled `.glb` from Tornus's host-agnostic `/api/tornus/character/compile` endpoint into
 * Mode 1's `CompiledHumanoidRig` contract — unifying Mode 1, Mode 2, and Mode 3 onto ONE pipeline
 * while sharing GPU textures/geometries via `SkeletonUtils.clone` across crowd instances (zero TDR spikes!).
 */
async function compileUnifiedServerCharacterRig(params: {
  name: string;
  role?: string;
  heightMeters: number;
  /** Optional explicit overrides — OMITTED whenever caller did not specify them so `characterCompiler.ts` remains single owner of role/era defaults! */
  uniformColor?: THREE.Color;
  pantsColor?: THREE.Color;
  bootColor?: THREE.Color;
  skinColor?: THREE.Color;
  headgear?: HumanoidHeadgear;
  headgearColor?: THREE.Color;
  handGrip?: "none" | "right" | "left" | "both";
  appearance?: HumanoidAppearanceOptions;
  outfitSpec?: Record<string, unknown>;
  assetQueries?: { headgear?: string[]; torso?: string[]; sidearm?: string[] };
  language?: string;
  voiceStyle?: string;
  lod?: "hero" | "mid" | "crowd";
  includeFacialMorphs?: boolean;
  fidelityProfile?: "performance" | "balanced" | "cinematic";
}): Promise<CompiledHumanoidRig> {
  const mapHeadgear = (h: HumanoidHeadgear): string => {
    if (h === "garrison_cap") return "cap";
    if (h === "visor") return "helmet";
    return h;
  };
  const bodyPayload: Record<string, unknown> = {
    name: params.name,
    ...(params.role ? { role: params.role } : {}),
    heightMeters: params.heightMeters,
    ...(params.appearance?.gender ? { gender: params.appearance.gender } : {}),
    ...(params.appearance?.age !== undefined ? { age: params.appearance.age } : {}),
    ...(params.appearance?.weight !== undefined ? { weight: params.appearance.weight } : {}),
    ...(params.appearance?.muscle !== undefined ? { muscle: params.appearance.muscle } : {}),
    ...(params.skinColor ? { skinColor: `#${params.skinColor.getHexString()}` } : {}),
    ...(params.uniformColor ? { primaryColor: `#${params.uniformColor.getHexString()}` } : {}),
    ...(params.pantsColor ? { secondaryColor: `#${params.pantsColor.getHexString()}` } : {}),
    ...(params.bootColor ? { bootColor: `#${params.bootColor.getHexString()}` } : {}),
    ...(params.appearance?.hairColor
      ? { hairColor: `#${new THREE.Color(params.appearance.hairColor).getHexString()}` }
      : {}),
    ...(params.appearance?.eyeColor
      ? { eyeColor: `#${new THREE.Color(params.appearance.eyeColor).getHexString()}` }
      : {}),
    ...(params.appearance?.hair ? { hair: params.appearance.hair } : {}),
    ...(params.appearance?.facialHair ? { facialHair: params.appearance.facialHair } : {}),
    ...(params.appearance?.garment ? { garment: params.appearance.garment } : {}),
    ...(params.headgear !== undefined ? { headgear: mapHeadgear(params.headgear) } : {}),
    ...(params.headgearColor ? { headgearColor: `#${params.headgearColor.getHexString()}` } : {}),
    ...(params.handGrip && params.handGrip !== "none" ? { handGrip: params.handGrip } : {}),
    ...(params.outfitSpec ? { outfitSpec: params.outfitSpec } : {}),
    ...(params.assetQueries ? { assetQueries: params.assetQueries } : {}),
    ...(params.language ? { language: params.language } : {}),
    ...(params.voiceStyle ? { voiceStyle: params.voiceStyle } : {}),
    ...(params.lod ? { lod: params.lod } : {}),
    ...(params.includeFacialMorphs !== undefined ? { includeFacialMorphs: params.includeFacialMorphs } : {}),
    fidelityProfile: params.fidelityProfile ?? "balanced",
  };

  const resp = await fetch("/api/tornus/character/compile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(bodyPayload),
  });
  if (!resp.ok) {
    throw new Error(`Character compile endpoint failed (${resp.status})`);
  }
  const compiled = (await resp.json()) as {
    ok?: boolean;
    glbUrl?: string;
    source?: "makehuman-cc0" | "procedural-skinned";
    heightMeters?: number;
  };
  if (!compiled?.ok || !compiled.glbUrl) {
    throw new Error("Character compile response missing glbUrl");
  }

  let templatePromise = sharedCompiledGlbCache.get(compiled.glbUrl);
  if (!templatePromise) {
    templatePromise = sharedCharacterGltfLoader
      .loadAsync(compiled.glbUrl)
      .then((gltf) => {
        gltf.scene.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (m.isMesh) {
            if (m.geometry) m.geometry.userData.__tornusSharedGlb = true;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const mat of mats) {
              if (mat) mat.userData.__tornusSharedGlb = true;
            }
          }
        });
        return gltf.scene;
      })
      .catch((err) => {
        sharedCompiledGlbCache.delete(compiled.glbUrl!);
        throw err;
      });
    sharedCompiledGlbCache.set(compiled.glbUrl, templatePromise);
  }
  const templateScene = await templatePromise;
  const clonedScene = SkeletonUtils.clone(templateScene);

  const rigRoot = new THREE.Group();
  rigRoot.name = `${params.name}_unified_glb`;
  rigRoot.userData.tornusUnifiedCharacter = true;
  rigRoot.userData.source = "gltf";
  rigRoot.userData.objectClass = "tier2_scanned_model";
  rigRoot.add(clonedScene);

  const bones = new Map<string, THREE.Bone>();
  const bindLocalRotations = new Map<string, THREE.Quaternion>();
  const naturalRestLocalRotations = new Map<string, THREE.Quaternion>();
  const bindLocalPositions = new Map<string, THREE.Vector3>();
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  const morphMeshes: THREE.SkinnedMesh[] = [];
  const morphIndices = new Map<string, number>();

  let hasRigidArmor = false;
  clonedScene.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const b = obj as THREE.Bone;
      bones.set(b.name, b);
      bindLocalRotations.set(b.name, b.quaternion.clone());
      naturalRestLocalRotations.set(b.name, b.quaternion.clone());
      bindLocalPositions.set(b.name, b.position.clone());
    }
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
      const sm = obj as THREE.SkinnedMesh;
      sm.castShadow = true;
      sm.receiveShadow = true;
      sm.frustumCulled = false;
      skinnedMeshes.push(sm);
      const mats = Array.isArray(sm.material) ? sm.material : [sm.material];
      for (const mat of mats) {
        if (mat && /layered_steel|armor_brass|cuirass|plate_armor|pauldron/i.test(mat.name || "")) {
          hasRigidArmor = true;
        }
      }
      if (sm.morphTargetDictionary && Object.keys(sm.morphTargetDictionary).length > 0) {
        morphMeshes.push(sm);
        for (const [mName, mIdx] of Object.entries(sm.morphTargetDictionary)) {
          if (!morphIndices.has(mName)) morphIndices.set(mName, mIdx);
        }
      }
    }
  });

  if (skinnedMeshes.length === 0 || bones.size < 10) {
    throw new Error("Compiled GLB missing expected skinned skeleton");
  }

  // Lower MakeHuman's 40° bind A-pose arms naturally to the sides for procedural idle/talk/walk.
  // Physical rigid-armor clearance rule: armored torsos keep ~8° natural lateral abduction (`0.56 rad`)
  // instead of pressing elbows straight into steel rib hoops & shoulder lames (`0.66 rad`)!
  const isMakeHuman = compiled.source === "makehuman-cc0";
  if (isMakeHuman) {
    const applyNaturalDelta = (boneName: string, rx: number, ry: number, rz: number) => {
      const baseQ = bindLocalRotations.get(boneName);
      if (!baseQ) return;
      const dq = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "XYZ"));
      naturalRestLocalRotations.set(boneName, baseQ.clone().multiply(dq));
    };
    const armRestDrop = hasRigidArmor ? 0.56 : 0.65;
    applyNaturalDelta("upperarm_l", 0, 0, -armRestDrop);
    applyNaturalDelta("upperarm_r", 0, 0, armRestDrop);
    applyNaturalDelta("thigh_l", 0, 0, -0.026);
    applyNaturalDelta("foot_l", 0, 0, 0.026);
    applyNaturalDelta("thigh_r", 0, 0, 0.026);
    applyNaturalDelta("foot_r", 0, 0, -0.026);
  }
  rigRoot.userData.hasRigidArmor = hasRigidArmor;

  const bodyMesh = morphMeshes[0] ?? skinnedMeshes[0];
  const garmentMeshes = skinnedMeshes.filter((m) => m !== bodyMesh);
  const skeleton = bodyMesh.skeleton;

  const dispose = () => {
    // Shared GLB geometries/materials/textures remain warm in sharedCompiledGlbCache for sibling clones
    rigRoot.clear();
  };

  return {
    source: compiled.source ?? "makehuman-cc0",
    root: rigRoot,
    skeleton,
    bones,
    bodyMesh,
    garmentMeshes,
    leftEye: null,
    rightEye: null,
    jawBone: null,
    morphIndices,
    morphMeshes,
    beardPivot: null,
    heightMeters: compiled.heightMeters ?? params.heightMeters,
    bindLocalRotations,
    naturalRestLocalRotations,
    bindLocalPositions,
    hasRigidArmor,
    dispose,
  };
}

/**
 * Upgrade a character's held weapon/prop from procedural fallback boxes to a real low-poly
 * Objaverse CC artist `.glb` normalized cleanly into the hand socket (cached per kind so crowds share 1 GPU upload!).
 */
async function upgradeEquipmentWithObjaverseGlb(
  kind: Exclude<HumanoidEquipmentKind, "none">,
  equip: { group: THREE.Group; muzzle: THREE.Object3D; flash: THREE.Mesh },
  isDisposed: () => boolean,
  ctx?: { role?: string; name?: string }
): Promise<void> {
  const spec = resolveEquipmentObjaverseSpec(kind, ctx);
  if (!spec) return;
  try {
    let cachedP = sharedEquipmentGlbCache.get(spec.cacheKey);
    if (!cachedP) {
      cachedP = (async () => {
        // Rule 1 Geometric Asset Vetting: search up to 8 ranked Objaverse hits and pick the cleanest realistic
        // single-weapon mesh — rejecting wide multi-object "sword + scabbard" showcase packs AND preferring
        // realistic human-hand grip diameters (<= 3.2 cm) and blade widths (<= 5.8 cm) over chunky stylized props!
        const isSlenderWeapon =
          kind === "sword" || kind === "rifle" || kind === "sniper_rifle" || kind === "staff";
        let candidateIds: Array<string | null> = [null];
        try {
          const searchResp = await fetch(
            `/api/tornus/assets/search?q=${encodeURIComponent(spec.query)}&kind=model&provider=objaverse&maxPolycount=15000&limit=8`
          );
          if (searchResp.ok) {
            const sd = (await searchResp.json()) as { hits?: Array<{ id: string; name?: string }> };
            if (Array.isArray(sd.hits) && sd.hits.length > 0) {
              candidateIds = sd.hits
                .filter((h) => !/\b(scabbard\s+only|sheath\s+only|pack|collection|set\s+of|blood|gore|toy|cartoon|lego)\b/i.test(h.name ?? ""))
                .slice(0, 6)
                .map((h) => h.id);
            }
          }
        } catch {
          candidateIds = [null];
        }

        let raw: THREE.Object3D | null = null;
        let resolvedAssetId: string | undefined;
        let box = new THREE.Box3();
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        let longest = 0;
        let fallbackCand: { obj: THREE.Object3D; id?: string; box: THREE.Box3; size: THREE.Vector3; center: THREE.Vector3; len: number } | null = null;

        for (const candId of candidateIds) {
          const resp = await fetch("/api/tornus/assets/resolve", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              candId
                ? { id: candId, kind: "model", provider: "objaverse", maxPolycount: 15_000 }
                : { query: spec.query, kind: "model", provider: "objaverse", maxPolycount: 15_000 }
            ),
          });
          if (!resp.ok) continue;
          const bundle = (await resp.json()) as { urls?: { gltf?: string }; id?: string };
          if (!bundle?.urls?.gltf) continue;
          const gltf = await sharedCharacterGltfLoader.loadAsync(bundle.urls.gltf);
          const sceneObj: THREE.Object3D = gltf.scene;
          sceneObj.updateMatrixWorld(true);
          const b = new THREE.Box3().setFromObject(sceneObj);
          const s = new THREE.Vector3();
          const c = new THREE.Vector3();
          b.getSize(s);
          b.getCenter(c);
          const len = Math.max(s.x, s.y, s.z);
          if (!Number.isFinite(len) || len < 1e-4) continue;
          const sortedDims = [s.x, s.y, s.z].sort((a, b2) => b2 - a);
          if (isSlenderWeapon && sortedDims[1] > sortedDims[0] * 0.30) {
            continue;
          }
          // For swords, measure real-world blade width & grip diameter at spec.targetLength to reject chunky stylized props!
          let realisticBladeOk = true;
          if (kind === "sword") {
            const longAx: 0 | 1 | 2 = s.x >= s.y && s.x >= s.z ? 0 : s.y >= s.z ? 1 : 2;
            const lo = longAx === 0 ? b.min.x : longAx === 1 ? b.min.y : b.min.z;
            const sc = spec.targetLength / len;
            const midArr = [c.x, c.y, c.z];
            const ax1 = (longAx + 1) % 3;
            const ax2 = (longAx + 2) % 3;
            let loSum = 0, loN = 0, hiSum = 0, hiN = 0;
            const vTmp = new THREE.Vector3();
            sceneObj.traverse((node) => {
              const m = node as THREE.Mesh;
              if (!m.isMesh || !m.geometry?.attributes?.position) return;
              const pa = m.geometry.attributes.position;
              const step = Math.max(1, Math.floor(pa.count / 900));
              for (let i = 0; i < pa.count; i += step) {
                vTmp.fromBufferAttribute(pa, i).applyMatrix4(m.matrixWorld);
                const coords = [vTmp.x, vTmp.y, vTmp.z];
                const f = (coords[longAx] - lo) / len;
                const r = Math.hypot(coords[ax1] - midArr[ax1], coords[ax2] - midArr[ax2]);
                if (f < 0.28) { loSum += r; loN++; }
                else if (f > 0.72) { hiSum += r; hiN++; }
              }
            });
            const hiltAtLo = loSum / Math.max(1, loN) >= hiSum / Math.max(1, hiN);
            let maxBladeR = 0;
            const gripRs: number[] = [];
            sceneObj.traverse((node) => {
              const m = node as THREE.Mesh;
              if (!m.isMesh || !m.geometry?.attributes?.position) return;
              const pa = m.geometry.attributes.position;
              const step = Math.max(1, Math.floor(pa.count / 900));
              for (let i = 0; i < pa.count; i += step) {
                vTmp.fromBufferAttribute(pa, i).applyMatrix4(m.matrixWorld);
                const coords = [vTmp.x, vTmp.y, vTmp.z];
                let f = (coords[longAx] - lo) / len;
                if (!hiltAtLo) f = 1 - f;
                const r = Math.hypot(coords[ax1] - midArr[ax1], coords[ax2] - midArr[ax2]) * sc;
                if (f >= 0.06 && f <= 0.16) gripRs.push(r);
                if (f >= 0.38 && f <= 0.72 && r > maxBladeR) maxBladeR = r;
              }
            });
            gripRs.sort((a, b2) => a - b2);
            const medGripDiam = gripRs.length > 0 ? gripRs[Math.floor(gripRs.length * 0.5)] * 2 : 0;
            const bladeWidth = maxBladeR * 2;
            // Realistic forged sword: blade width 1.6..5.8 cm, grip diameter <= 3.3 cm
            if (bladeWidth < 0.016 || bladeWidth > 0.058 || medGripDiam > 0.033) {
              realisticBladeOk = false;
            }
          }

          if (!fallbackCand) {
            fallbackCand = { obj: sceneObj, id: bundle.id, box: b, size: s.clone(), center: c.clone(), len };
          }
          if (!realisticBladeOk) continue;

          raw = sceneObj;
          resolvedAssetId = bundle.id;
          box = b;
          size.copy(s);
          center.copy(c);
          longest = len;
          break;
        }
        if (!raw && fallbackCand) {
          raw = fallbackCand.obj;
          resolvedAssetId = fallbackCand.id;
          box = fallbackCand.box;
          size.copy(fallbackCand.size);
          center.copy(fallbackCand.center);
          longest = fallbackCand.len;
        }
        if (!raw || longest < 1e-4) return null;

        const holder = new THREE.Group();
        holder.name = `objaverse_equipment_${kind}`;
        holder.userData.source = "gltf";
        holder.userData.objectClass = "tier2_scanned_model";
        raw.position.sub(center);
        holder.add(raw);

        if (spec.axis === "forward") {
          if (size.x >= size.y && size.x >= size.z) holder.rotation.y = Math.PI * 0.5;
          else if (size.y >= size.x && size.y >= size.z) holder.rotation.x = Math.PI * 0.5;
        } else {
          if (size.x >= size.y && size.x >= size.z) holder.rotation.z = Math.PI * 0.5;
          else if (size.z >= size.x && size.z >= size.y) holder.rotation.x = -Math.PI * 0.5;
        }
        holder.scale.setScalar(spec.targetLength / longest);
        holder.updateMatrixWorld(true);

        // For upright swords/blades, auto-orient HILT DOWN (-Y) & BLADE TIP UP (+Y) by measuring:
        // 1) Crossguard/handguard MAX cross-section in top 35% vs bottom 35% (guards are strictly wider than blades!)
        // 2) Extreme 5% tip vs pommel width (blade tips taper sharply to a point, pommels stay rounded!).
        if (kind === "sword") {
          const orientedBox = new THREE.Box3().setFromObject(holder);
          const oSize = new THREE.Vector3();
          const oCenter = new THREE.Vector3();
          orientedBox.getSize(oSize);
          orientedBox.getCenter(oCenter);
          let topMaxR = 0, botMaxR = 0, topTipMaxR = 0, botTipMaxR = 0;
          const vTmp = new THREE.Vector3();
          holder.traverse((c) => {
            const m = c as THREE.Mesh;
            if (!m.isMesh || !m.geometry?.attributes?.position) return;
            const posAttr = m.geometry.attributes.position;
            const step = Math.max(1, Math.floor(posAttr.count / 1500));
            for (let i = 0; i < posAttr.count; i += step) {
              vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(m.matrixWorld);
              const yf = (vTmp.y - orientedBox.min.y) / Math.max(1e-5, oSize.y);
              const r = Math.hypot(vTmp.x - oCenter.x, vTmp.z - oCenter.z);
              if (yf >= 0.65 && r > topMaxR) topMaxR = r;
              if (yf <= 0.35 && r > botMaxR) botMaxR = r;
              if (yf >= 0.94 && r > topTipMaxR) topTipMaxR = r;
              if (yf <= 0.06 && r > botTipMaxR) botTipMaxR = r;
            }
          });
          // Flip 180° around Z whenever the crossguard (or blunter pommel end) is currently at +Y top!
          const hiltIsAtTop =
            topMaxR > botMaxR * 1.12 ||
            (Math.abs(topMaxR - botMaxR) <= botMaxR * 0.12 && topTipMaxR > botTipMaxR * 1.25);
          if (hiltIsAtTop) {
            holder.rotation.z += Math.PI;
            holder.updateMatrixWorld(true);
          }

          // Canonicalize cutting-edge roll around +Y so EVERY sword's wide cutting edge lies strictly along ±Z
          // (aligning naturally with `weapon_socket_r`'s +Z knuckles/thumb forward plane!) and thin flat faces ±X!
          const uprightBox = new THREE.Box3().setFromObject(holder);
          const uSize = new THREE.Vector3();
          uprightBox.getSize(uSize);
          let bladeMinX = Infinity, bladeMaxX = -Infinity;
          let bladeMinZ = Infinity, bladeMaxZ = -Infinity;
          holder.traverse((c) => {
            const m = c as THREE.Mesh;
            if (!m.isMesh || !m.geometry?.attributes?.position) return;
            const posAttr = m.geometry.attributes.position;
            const step = Math.max(1, Math.floor(posAttr.count / 1500));
            for (let i = 0; i < posAttr.count; i += step) {
              vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(m.matrixWorld);
              const yf = (vTmp.y - uprightBox.min.y) / Math.max(1e-5, uSize.y);
              if (yf >= 0.38 && yf <= 0.72) {
                if (vTmp.x < bladeMinX) bladeMinX = vTmp.x;
                if (vTmp.x > bladeMaxX) bladeMaxX = vTmp.x;
                if (vTmp.z < bladeMinZ) bladeMinZ = vTmp.z;
                if (vTmp.z > bladeMaxZ) bladeMaxZ = vTmp.z;
              }
            }
          });
          const bladeSpanX = Number.isFinite(bladeMinX) ? bladeMaxX - bladeMinX : 0;
          const bladeSpanZ = Number.isFinite(bladeMinZ) ? bladeMaxZ - bladeMinZ : 0;
          const canonicalRoot = new THREE.Group();
          canonicalRoot.name = holder.name;
          canonicalRoot.userData = { ...holder.userData };
          canonicalRoot.add(holder);
          if (bladeSpanX > bladeSpanZ * 1.08) {
            canonicalRoot.rotation.y = Math.PI * 0.5;
          }
          canonicalRoot.updateMatrixWorld(true);

          const finalBox = new THREE.Box3().setFromObject(canonicalRoot);
          const fSize = new THREE.Vector3();
          const fCenter = new THREE.Vector3();
          finalBox.getSize(fSize);
          finalBox.getCenter(fCenter);

          // Generalizable geometric grip-shaft valley detector for ANY sword mesh:
          // Profile the lower 35% of the upright sword across 40 radial bins to locate the EXACT narrow grip shaft
          // strictly between the spherical pommel flare (below) and crossguard flare (above), ensure >= 7.8 cm
          // physical 4-finger clearance (never crushing the pinky into the pommel!), and choke the hand comfortably
          // up toward the crossguard so all 4 curled fingers sit cleanly on the grip shaft!
          const gBins = 40;
          const gMaxFrac = 0.35;
          const binMaxR = new Float32Array(gBins);
          canonicalRoot.traverse((c) => {
            const m = c as THREE.Mesh;
            if (!m.isMesh || !m.geometry?.attributes?.position) return;
            const posAttr = m.geometry.attributes.position;
            const step = Math.max(1, Math.floor(posAttr.count / 3000));
            for (let i = 0; i < posAttr.count; i += step) {
              vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(m.matrixWorld);
              const yf = (vTmp.y - finalBox.min.y) / Math.max(1e-5, fSize.y);
              if (yf < 0 || yf >= gMaxFrac) continue;
              const bi = Math.min(gBins - 1, Math.floor((yf / gMaxFrac) * gBins));
              const r = Math.hypot(vTmp.x - fCenter.x, vTmp.z - fCenter.z);
              if (r > binMaxR[bi]) binMaxR[bi] = r;
            }
          });
          let minShaftR = Infinity;
          let minShaftBin = Math.floor((0.15 / gMaxFrac) * gBins);
          for (let bi = Math.floor((0.08 / gMaxFrac) * gBins); bi <= Math.floor((0.23 / gMaxFrac) * gBins); bi++) {
            if (binMaxR[bi] > 0.004 && binMaxR[bi] < minShaftR) {
              minShaftR = binMaxR[bi];
              minShaftBin = bi;
            }
          }
          let gripFracLo = 0.095;
          let gripFracHi = 0.205;
          if (Number.isFinite(minShaftR) && minShaftR < 0.032) {
            const flareThresh = Math.max(minShaftR * 1.48, minShaftR + 0.0055);
            let loBin = minShaftBin;
            while (loBin > 1 && (binMaxR[loBin - 1] === 0 || binMaxR[loBin - 1] <= flareThresh)) loBin--;
            let hiBin = minShaftBin;
            while (hiBin < gBins - 2 && (binMaxR[hiBin + 1] === 0 || binMaxR[hiBin + 1] <= flareThresh)) hiBin++;
            if (hiBin - loBin >= 4) {
              gripFracLo = (loBin / gBins) * gMaxFrac;
              gripFracHi = ((hiBin + 1) / gBins) * gMaxFrac;
            }
          }
          const rawGripSpan = (gripFracHi - gripFracLo) * fSize.y;
          // If an artist sword's physical grip shaft is narrower than an adult 4-finger fist (< 7.8 cm), scale slightly
          // within realistic bounds (<= 1.16x) so the pinky never clips the pommel!
          if (rawGripSpan > 0.035 && rawGripSpan < 0.078) {
            const gripBoost = Math.min(1.16, 0.080 / rawGripSpan);
            canonicalRoot.scale.multiplyScalar(gripBoost);
            canonicalRoot.updateMatrixWorld(true);
            finalBox.setFromObject(canonicalRoot);
            finalBox.getSize(fSize);
          }
          // Choke up gently toward the crossguard (54% along the detected shaft) so index sits snugly beneath the
          // crossguard and the pinky sits cleanly ABOVE the spherical pommel with zero intersection!
          const gripFracAnchor = gripFracLo + (gripFracHi - gripFracLo) * 0.54;
          const gripY = finalBox.min.y + fSize.y * gripFracAnchor;
          canonicalRoot.position.set(
            canonicalRoot.position.x - (finalBox.min.x + finalBox.max.x) * 0.5,
            canonicalRoot.position.y - gripY,
            canonicalRoot.position.z - (finalBox.min.z + finalBox.max.z) * 0.5
          );
          canonicalRoot.traverse((c) => {
            const m = c as THREE.Mesh;
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
              if (m.geometry) m.geometry.userData.__tornusSharedGlb = true;
              const mats = Array.isArray(m.material) ? m.material : [m.material];
              for (const mat of mats) if (mat) mat.userData.__tornusSharedGlb = true;
            }
          });
          return { template: canonicalRoot, assetId: resolvedAssetId };
        } else if (spec.axis === "forward") {
          holder.position.set(0, 0.02, spec.targetLength * 0.28);
        } else {
          holder.position.set(0, spec.targetLength * 0.28, 0);
        }

        holder.traverse((c) => {
          const m = c as THREE.Mesh;
          if (m.isMesh) {
            m.castShadow = true;
            m.receiveShadow = true;
            if (m.geometry) m.geometry.userData.__tornusSharedGlb = true;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const mat of mats) if (mat) mat.userData.__tornusSharedGlb = true;
          }
        });
        return { template: holder, assetId: resolvedAssetId };
      })().catch(() => null);
      sharedEquipmentGlbCache.set(spec.cacheKey, cachedP);
    }

    const cached = await cachedP;
    if (!cached || isDisposed()) return;

    const holder = cached.template.clone(true);
    if (spec.axis === "forward") {
      equip.muzzle.position.set(0, 0.025, spec.targetLength * 0.78);
    } else {
      equip.muzzle.position.set(0, spec.targetLength * 0.84, 0);
    }

    const oldChildren = equip.group.children.filter((c) => c !== equip.muzzle);
    for (const old of oldChildren) {
      equip.group.remove(old);
      old.traverse((node) => {
        const m = node as THREE.Mesh;
        if (m.isMesh && !m.geometry?.userData?.__tornusSharedGlb) {
          m.geometry?.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mm) => { if (!mm?.userData?.__tornusSharedGlb) mm.dispose(); });
          } else if (m.material && !m.material.userData?.__tornusSharedGlb) {
            m.material.dispose();
          }
        }
      });
    }
    equip.group.add(holder);
    equip.group.userData.source = "gltf";
    equip.group.userData.objectClass = "tier2_scanned_model";
    equip.group.userData.objaverseAssetId = cached.assetId;
  } catch {
    // Keep procedural fallback cleanly if offline or Objaverse search has no low-poly match
  }
}

export function createHumanoid(
  opts: HumanoidOptions = {},
  runtimeCtx?: {
    materials?: TornusMaterialsKit;
    getTerrainHeight?: (x: number, z: number) => number;
  }
): HumanoidHandle {
  const root = new THREE.Group();
  root.name = opts.name || "tornus_humanoid";

  const weaponKind: HumanoidEquipmentKind = opts.weapon ?? "none";
  const headgearKind: HumanoidHeadgear = opts.headgear ?? (weaponKind !== "none" ? "helmet" : "none");
  const scaleMult = opts.scale ?? 1.0;
  const baseHeight = opts.appearance?.heightMeters ?? 1.78 * scaleMult;
  const motionSet: HumanoidMotionSet = opts.motionSet ?? "auto";

  const uniformCol = new THREE.Color(opts.uniformColor ?? 0x363d4a);
  const pantsCol = opts.pantsColor
    ? new THREE.Color(opts.pantsColor)
    : uniformCol.clone().multiplyScalar(0.84);
  const bootCol = new THREE.Color(opts.bootColor ?? 0x1d1714);
  const skinCol = new THREE.Color(opts.appearance?.skinColor ?? opts.skinColor ?? 0xd5a484);
  const headgearCol = opts.headgearColor
    ? new THREE.Color(opts.headgearColor)
    : headgearKind === "ushanka"
      ? new THREE.Color(0x52575e)
      : uniformCol.clone().multiplyScalar(0.9);

  // 1. Immediately mount the smooth GPU-skinned procedural human on the exact `game_engine` skeleton
  let activeRig: CompiledHumanoidRig = buildSmoothProceduralHumanRig({
    name: `${root.name}_rig`,
    heightMeters: baseHeight,
    uniformColor: uniformCol,
    pantsColor: pantsCol,
    bootColor: bootCol,
    skinColor: skinCol,
    headgear: headgearKind,
    headgearColor: headgearCol,
    appearance: opts.appearance,
    materials: runtimeCtx?.materials,
  });
  root.add(activeRig.root);

  // Attach held weapon/equipment cleanly to the active right-hand bone socket using typed grip axes:
  // upright props (swords/staves) align directly along MakeHuman's anatomical pinky->index fist cylinder!
  const equip = buildEquipmentMesh(weaponKind);
  const weaponMount = new THREE.Group();
  weaponMount.name = "humanoid_weapon_socket";
  const isUprightProp = weaponKind === "sword" || weaponKind === "staff" || weaponKind === "clipboard";
  const makeHumanFistGripAxis = new THREE.Vector3(0.393, 0.418, 0.818).normalize();
  if (equip) {
    weaponMount.add(equip.group);
  }
  const attachEquipmentToRig = (rig: CompiledHumanoidRig) => {
    // Prefer the compiled GLB's embedded morphed post-curl `weapon_socket_r` child node (exact cavity center
    // AND full right-handed 3-axis palm/knuckle orientation `[+X=palm flat, +Y=hilt->blade, +Z=cutting edge]`!)
    const embeddedSocket = isUprightProp ? rig.root.getObjectByName("weapon_socket_r") : null;
    if (embeddedSocket) {
      weaponMount.position.set(0, 0, 0);
      weaponMount.quaternion.identity();
      embeddedSocket.add(weaponMount);
      return;
    }

    const handR = rig.bones.get("hand_r") ?? rig.bones.get("lowerarm_r") ?? rig.root;
    const hs = (rig.heightMeters || baseHeight) / 1.78;
    if (rig.source === "makehuman-cc0") {
      weaponMount.position.set(-0.0119 * hs, -0.0731 * hs, 0.0680 * hs);
      if (isUprightProp) {
        weaponMount.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), makeHumanFistGripAxis);
      } else {
        weaponMount.rotation.set(Math.PI / 2, 0, 0);
      }
    } else {
      weaponMount.position.set(0, -0.04 * hs, 0.03 * hs);
      weaponMount.rotation.set(isUprightProp ? 0.18 : Math.PI / 2, 0, 0);
    }
    handR.add(weaponMount);
  };
  attachEquipmentToRig(activeRig);

  // AnimationMixer + retargeted CMU BVH motion slots bound to `activeRig`
  let mixer: THREE.AnimationMixer = new THREE.AnimationMixer(activeRig.root);
  const retargetedSlots = new Map<string, RetargetedMotionClip>();
  let activeBaseKey: string | null = null;
  let activeBaseAction: THREE.AnimationAction | null = null;
  let activeUpperSlot: string | null = null;
  let activeUpperAction: THREE.AnimationAction | null = null;
  let oneShotAction: THREE.AnimationAction | null = null;
  let disposed = false;

  const loadedBvhTexts = new Map<string, string>();

  const attachMixerListeners = (m: THREE.AnimationMixer) => {
    m.addEventListener("finished", (ev: { action?: THREE.AnimationAction }) => {
      if (ev.action && ev.action === oneShotAction) {
        oneShotAction.stop();
        oneShotAction = null;
      }
    });
  };
  attachMixerListeners(mixer);

  const bindCachedMotionsToRig = (rig: CompiledHumanoidRig) => {
    mixer.stopAllAction();
    mixer = new THREE.AnimationMixer(rig.root);
    attachMixerListeners(mixer);
    retargetedSlots.clear();
    activeBaseKey = null;
    activeBaseAction = null;
    activeUpperSlot = null;
    activeUpperAction = null;
    oneShotAction = null;

    for (const [slot, bvhText] of loadedBvhTexts.entries()) {
      try {
        const retargeted = retargetBvhToHumanoidClip(bvhText, rig.skeleton, { clipName: `cmu_${slot}` });
        if (retargeted.mappedBoneCount >= 6) {
          retargetedSlots.set(slot, retargeted);
        }
      } catch {
        // Skip malformed BVH clip gracefully
      }
    }
  };

  const ensureMotionLoaded = async (slotOrId: string): Promise<RetargetedMotionClip | null> => {
    const key = slotOrId.trim().toLowerCase();
    if (retargetedSlots.has(key)) return retargetedSlots.get(key)!;
    const bvhText = loadedBvhTexts.get(key) ?? (await fetchCmuBvhClipText(key));
    if (!bvhText || disposed) return null;
    loadedBvhTexts.set(key, bvhText);
    try {
      const retargeted = retargetBvhToHumanoidClip(bvhText, activeRig.skeleton, { clipName: `cmu_${key}` });
      if (retargeted.mappedBoneCount >= 6) {
        retargetedSlots.set(key, retargeted);
        return retargeted;
      }
    } catch {
      // Ignore retarget errors and remain on smooth procedural kinematics
    }
    return null;
  };

  // 2. In live Tornus server mode (not standalone/offline/procedural-only), asynchronously upgrade
  //    in-place via Tornus's UNIFIED host-agnostic `/api/tornus/character/compile` pipeline (shared
  //    identically with Mode 2 & Mode 3!) — falling back cleanly to local `compileParametricMakeHuman`
  //    if the server endpoint is unavailable — plus stream real Objaverse `.glb` hand equipment & CMU BVH clips!
  const canFetchUpstream =
    typeof window !== "undefined" &&
    typeof fetch === "function" &&
    !window.__TORNUS_STANDALONE__;

  const isSilentPatrolGuard =
    (weaponKind !== "none" || motionSet === "patrol") &&
    !opts.voice &&
    !opts.appearance?.face;

  if (canFetchUpstream && !opts.useProceduralOnly) {
    enqueueMakeHumanUpgrade(async () => {
      if (disposed) return;
      let upgradedRig: CompiledHumanoidRig | null = null;
      const explicitSkin = opts.appearance?.skinColor !== undefined || opts.skinColor !== undefined;
      const desiredHandGrip: "none" | "right" | "both" =
        weaponKind === "rifle" || weaponKind === "sniper_rifle"
          ? "both"
          : weaponKind !== "none"
            ? "right"
            : "none";
      const patrolCacheName = opts.role
        ? `patrol_${opts.role.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 28)}`
        : `patrol_${headgearKind}`;
      try {
        upgradedRig = await compileUnifiedServerCharacterRig({
          name: isSilentPatrolGuard ? patrolCacheName : root.name,
          role: opts.role,
          heightMeters: baseHeight,
          // Single-owner defaults: ONLY forward color/headgear overrides when caller explicitly specified them!
          ...(opts.uniformColor !== undefined ? { uniformColor: uniformCol } : {}),
          ...(opts.pantsColor !== undefined ? { pantsColor: pantsCol } : {}),
          ...(opts.bootColor !== undefined ? { bootColor: bootCol } : {}),
          ...(explicitSkin ? { skinColor: skinCol } : {}),
          ...(opts.headgear !== undefined ? { headgear: headgearKind } : {}),
          ...(opts.headgearColor !== undefined ? { headgearColor: headgearCol } : {}),
          handGrip: desiredHandGrip,
          appearance: opts.appearance,
          outfitSpec: opts.outfitSpec,
          assetQueries: opts.assetQueries,
          language: opts.language,
          voiceStyle: opts.voice?.style,
          lod: isSilentPatrolGuard ? "mid" : "hero",
          includeFacialMorphs: !isSilentPatrolGuard,
          fidelityProfile: opts.fidelityProfile ?? (isSilentPatrolGuard ? "performance" : "balanced"),
        });
      } catch {
        // Fallback to local MakeHuman compiler when server compile endpoint is offline
        try {
          upgradedRig = await compileParametricMakeHuman({
            name: `${root.name}_mh`,
            heightMeters: baseHeight,
            uniformColor: uniformCol,
            pantsColor: pantsCol,
            bootColor: bootCol,
            skinColor: skinCol,
            headgear: headgearKind,
            headgearColor: headgearCol,
            appearance: opts.appearance,
            materials: runtimeCtx?.materials,
            includeFacialMorphs: !isSilentPatrolGuard,
          });
        } catch {
          upgradedRig = null;
        }
      }
      if (!upgradedRig) return;
      if (disposed) {
        upgradedRig.dispose();
        return;
      }
      const prevRig = activeRig;
      root.remove(prevRig.root);
      activeRig = upgradedRig;
      // Immediately snap bones to natural standing rest pose on swap-in so upgraded characters NEVER pop through A-pose!
      for (const [bName, restQ] of activeRig.naturalRestLocalRotations.entries()) {
        const b = activeRig.bones.get(bName);
        if (b) b.quaternion.copy(restQ);
      }
      root.add(activeRig.root);
      attachEquipmentToRig(activeRig);
      bindCachedMotionsToRig(activeRig);
      prevRig.dispose();
      if (equip && weaponKind !== "none") {
        void upgradeEquipmentWithObjaverseGlb(weaponKind, equip, () => disposed, {
          role: opts.role,
          name: opts.name,
        });
      }
    });
  }

  if (canFetchUpstream && motionSet !== "procedural") {
    const initialSlots = motionSet === "patrol" ? ["walk", "run"] : ["stroll", "walk", "talk"];
    for (const s of initialSlots) {
      void ensureMotionLoaded(s);
    }
  }

  // Procedural + unified pose-blend state
  let walkPhase = Math.random() * Math.PI * 2;
  let idleTime = Math.random() * 10;
  let recoil = 0;
  let flashTimer = 0;
  let crouchBlend = 0;
  let sitBlend = 0;
  let aimBlend = 0;
  let talkBlend = 0;
  let mocapBlend = 0;
  let smoothedHeadYaw = 0;
  let smoothedHeadPitch = 0;
  let deadProgress = 0;
  const savedProcQuats = new Map<string, THREE.Quaternion>();

  // Eye blink & live speech lip-sync state
  let blinkTimer = 1.6 + Math.random() * 3.0;
  let blinkPulse = 0;
  const speechState: SpeechEnvelopeFrame = {
    amplitude: 0,
    jawOpen: 0,
    aa: 0,
    ee: 0,
    oh: 0,
    ou: 0,
    speaking: false,
  };
  let smoothedJaw = 0;
  let smoothedAa = 0;
  let smoothedEe = 0;
  let smoothedOh = 0;
  let smoothedOu = 0;

  const hasTwoHanded = weaponKind === "rifle" || weaponKind === "sniper_rifle";
  const tmpLocal = new THREE.Vector3();
  const tmpFootL = new THREE.Vector3();
  const tmpFootR = new THREE.Vector3();
  const tmpEuler = new THREE.Euler();
  const tmpAdditiveQ = new THREE.Quaternion();

  const applyBonePose = (
    name: string,
    rx: number,
    ry: number,
    rz: number,
    lerpAlpha: number,
    bypassArmorLimits = false
  ) => {
    const bone = activeRig.bones.get(name);
    if (!bone) return;
    let clampedRy = ry;
    let clampedRz = rz;
    // Generalizable rigid-armor physical range-of-motion (ROM) constraint + scapulohumeral clavicle telescoping:
    // 1) Prevent any procedural stance/gesture from adducting an armored humerus INWARD through rigid chest/rib plates
    //    or pitching sharply forward without lateral abduction clearance around the front shoulder lames.
    // 2) Couple realistic scapulohumeral clavicle elevation onto `clavicle_r`/`clavicle_l` whenever an arm raises so
    //    articulated shoulder plates telescope & compress cleanly over the shoulder instead of being pierced by the arm!
    if (activeRig.hasRigidArmor && !bypassArmorLimits) {
      if (name === "upperarm_r") {
        const fwdLift = Math.max(0, -rx - 0.40);
        clampedRz = Math.min(clampedRz, -0.02 - fwdLift * 0.34);
        clampedRy = Math.min(clampedRy, 0.10);
      } else if (name === "upperarm_l") {
        const fwdLift = Math.max(0, -rx - 0.40);
        clampedRz = Math.max(clampedRz, 0.02 + fwdLift * 0.34);
        clampedRy = Math.max(clampedRy, -0.10);
      }
    }
    const baseQ = activeRig.naturalRestLocalRotations.get(name) ?? activeRig.bindLocalRotations.get(name);
    tmpEuler.set(rx, clampedRy, clampedRz, "XYZ");
    tmpAdditiveQ.setFromEuler(tmpEuler);
    if (baseQ) tmpAdditiveQ.premultiply(baseQ);
    bone.quaternion.slerp(tmpAdditiveQ, Math.min(1, lerpAlpha));

    if (!bypassArmorLimits && (name === "upperarm_r" || name === "upperarm_l")) {
      const isRight = name === "upperarm_r";
      const clavName = isRight ? "clavicle_r" : "clavicle_l";
      const clavBone = activeRig.bones.get(clavName);
      if (clavBone) {
        const abductLift = isRight ? Math.max(0, -clampedRz - 0.08) : Math.max(0, clampedRz - 0.08);
        const fwdElev = Math.max(0, -rx - 0.25);
        const cRx = -Math.min(0.16, fwdElev * 0.14);
        const cRz = (isRight ? -1 : 1) * Math.min(0.24, abductLift * 0.30 + fwdElev * 0.12);
        const cBase = activeRig.naturalRestLocalRotations.get(clavName) ?? activeRig.bindLocalRotations.get(clavName);
        tmpEuler.set(cRx, 0, cRz, "XYZ");
        tmpAdditiveQ.setFromEuler(tmpEuler);
        if (cBase) tmpAdditiveQ.premultiply(cBase);
        clavBone.quaternion.slerp(tmpAdditiveQ, Math.min(1, lerpAlpha));
      }
    }
  };

  const addPostMixerEuler = (name: string, rx: number, ry: number, rz: number) => {
    const bone = activeRig.bones.get(name);
    if (!bone) return;
    tmpEuler.set(rx, ry, rz, "YXZ");
    tmpAdditiveQ.setFromEuler(tmpEuler);
    bone.quaternion.multiply(tmpAdditiveQ);
  };

  const setMorph = (key: string, value: number) => {
    const idx = activeRig.morphIndices.get(key);
    if (idx === undefined) return;
    const clamped = THREE.MathUtils.clamp(value, 0, 1);
    for (const m of activeRig.morphMeshes) {
      const inf = m.morphTargetInfluences;
      if (inf && idx < inf.length) {
        inf[idx] = clamped;
      }
    }
  };

  function setSpeechEnvelope(frame: SpeechEnvelopeFrame): void {
    speechState.amplitude = Number.isFinite(frame.amplitude) ? Math.max(0, Math.min(1, frame.amplitude)) : 0;
    speechState.jawOpen = Number.isFinite(frame.jawOpen) ? Math.max(0, Math.min(1, frame.jawOpen)) : 0;
    speechState.aa = Number.isFinite(frame.aa) ? Math.max(0, Math.min(1, frame.aa)) : 0;
    speechState.ee = Number.isFinite(frame.ee) ? Math.max(0, Math.min(1, frame.ee)) : 0;
    speechState.oh = Number.isFinite(frame.oh) ? Math.max(0, Math.min(1, frame.oh)) : 0;
    speechState.ou = Number.isFinite(frame.ou) ? Math.max(0, Math.min(1, frame.ou)) : 0;
    speechState.speaking = Boolean(frame.speaking);
  }

  async function playMotion(
    slotOrId: string,
    mOpts?: { upperBodyOnly?: boolean; loop?: boolean }
  ): Promise<void> {
    const retargeted = await ensureMotionLoaded(slotOrId);
    if (!retargeted || disposed) return;
    const clip = mOpts?.upperBodyOnly ? retargeted.upperBodyClip : retargeted.clip;
    const action = mixer.clipAction(clip);
    action.reset();
    action.setLoop(mOpts?.loop ? THREE.LoopRepeat : THREE.LoopOnce, mOpts?.loop ? Infinity : 1);
    action.clampWhenFinished = false;
    action.setEffectiveWeight(1.0);
    action.fadeIn(0.22);
    action.play();
    if (!mOpts?.loop) {
      if (oneShotAction && oneShotAction !== action) oneShotAction.fadeOut(0.18);
      oneShotAction = action;
    } else if (mOpts.upperBodyOnly) {
      if (activeUpperAction && activeUpperAction !== action) activeUpperAction.fadeOut(0.25);
      activeUpperAction = action;
      activeUpperSlot = slotOrId;
    } else {
      if (activeBaseAction && activeBaseAction !== action) activeBaseAction.fadeOut(0.25);
      activeBaseAction = action;
      activeBaseKey = `${slotOrId}:full`;
    }
  }

  function update(dt: number, state: HumanoidUpdateState = {}): void {
    if (disposed) return;
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const mode: HumanoidAnimationMode = state.mode ?? "idle";
    idleTime += safeDt;

    if (state.speechEnvelope) {
      setSpeechEnvelope(state.speechEnvelope);
    }

    if (state.triggerFire) {
      recoil = 1.0;
      flashTimer = 0.065;
    }
    recoil = Math.max(0, recoil - safeDt * 7.5);
    flashTimer = Math.max(0, flashTimer - safeDt);
    if (equip) {
      equip.flash.visible = flashTimer > 0;
      if (equip.flash.visible) equip.flash.rotation.z += safeDt * 40;
    }

    const pelvis = activeRig.bones.get("pelvis");
    const pelvisBindPos = activeRig.bindLocalPositions.get("pelvis") ?? new THREE.Vector3(0, 0.94, 0);

    // Death collapse pose
    if (mode === "dead") {
      mixer.stopAllAction();
      deadProgress = Math.min(1, deadProgress + safeDt * 2.4);
      const ease = 1 - Math.pow(1 - deadProgress, 3);
      if (pelvis) {
        pelvis.position.set(pelvisBindPos.x, THREE.MathUtils.lerp(pelvisBindPos.y, 0.16, ease), pelvisBindPos.z);
      }
      applyBonePose("pelvis", -Math.PI * 0.48 * ease, 0, 0.22 * ease, 1);
      applyBonePose("spine_01", 0.1 * ease, 0, 0, 1);
      applyBonePose("thigh_l", 0.15 * ease, 0, -0.18 * ease, 1);
      applyBonePose("calf_l", 0.4 * ease, 0, 0, 1);
      applyBonePose("thigh_r", -0.1 * ease, 0, 0.22 * ease, 1);
      applyBonePose("calf_r", 0.25 * ease, 0, 0, 1);
      applyBonePose("upperarm_l", -0.35 * ease, 0, -0.85 * ease, 1, true);
      applyBonePose("upperarm_r", -0.25 * ease, 0, 0.72 * ease, 1, true);
      return;
    }
    deadProgress = 0;

    // ORTHOGONAL STATE RESOLUTION (fixes frozen-legs bug when talking while walking!):
    // Locomotion is driven purely by ground speed (unless explicitly seated), NEVER suppressed by `mode: "talk"`.
    const isSeated = Boolean(state.seated);
    const groundSpeed = isSeated
      ? 0
      : state.speed !== undefined
        ? Math.max(0, state.speed)
        : mode === "run"
          ? 4.2
          : mode === "walk"
            ? 1.85
            : 0;
    const isMoving = !isSeated && (mode === "walk" || mode === "run" || groundSpeed > 0.08);
    const isTalking = Boolean(state.talking) || mode === "talk" || speechState.speaking;
    const isAiming = weaponKind !== "none" && (mode === "aim" || mode === "fire" || mode === "alert");
    const isCrouching = !isSeated && mode === "crouch";

    crouchBlend = THREE.MathUtils.lerp(crouchBlend, isCrouching ? 1 : 0, safeDt * 9);
    sitBlend = THREE.MathUtils.lerp(sitBlend, isSeated ? 1 : 0, safeDt * 9);
    aimBlend = THREE.MathUtils.lerp(aimBlend, isAiming ? 1 : 0, safeDt * 10);
    talkBlend = THREE.MathUtils.lerp(talkBlend, isTalking ? 1 : 0, safeDt * 7);

    // UNIFIED WHOLE-BODY MO-CAP + PROCEDURAL COMPOSER (zero dual-writer fighting, zero A-pose bleed!):
    // - Walking silently -> full-body cyclic CMU clip (1.0 weight, single unified actor).
    // - Walking + talking -> strictly disjoint `lowerBodyClip` (pelvis+legs, 1.0) + `upperBodyClip` (spine+arms+head, 1.0) -> ZERO bone overlap!
    // - Standing / talking while standing / seated -> clean unified procedural rig anchored to the standing pelvis!
    const desiredBaseSlot =
      !isSeated && !isAiming && !isCrouching && isMoving && groundSpeed > 0.14
        ? groundSpeed > 2.8 && retargetedSlots.has("run")
          ? "run"
          : groundSpeed < 1.35 && retargetedSlots.has("stroll")
            ? "stroll"
            : retargetedSlots.has("walk")
              ? "walk"
              : retargetedSlots.has("stroll")
                ? "stroll"
                : null
        : null;

    const wantDisjointUpperTalk = Boolean(
      desiredBaseSlot &&
        isTalking &&
        !isAiming &&
        weaponKind === "none" &&
        retargetedSlots.has("talk")
    );
    const desiredBaseKey = desiredBaseSlot
      ? `${desiredBaseSlot}:${wantDisjointUpperTalk ? "lower" : "full"}`
      : null;

    const targetMocapBlend = desiredBaseKey !== null || oneShotAction !== null ? 1 : 0;
    mocapBlend = THREE.MathUtils.lerp(mocapBlend, targetMocapBlend, Math.min(1, safeDt * 6.5));
    if (targetMocapBlend === 0 && mocapBlend < 0.015) mocapBlend = 0;

    if (desiredBaseKey !== activeBaseKey) {
      const prevSlot = activeBaseKey ? activeBaseKey.split(":")[0] : null;
      const prevPhaseTime = activeBaseAction ? activeBaseAction.time : 0;
      if (activeBaseAction) {
        activeBaseAction.fadeOut(0.22);
        activeBaseAction = null;
      }
      activeBaseKey = desiredBaseKey;
      if (desiredBaseSlot) {
        const ret = retargetedSlots.get(desiredBaseSlot)!;
        const clipToPlay = wantDisjointUpperTalk ? ret.lowerBodyClip : ret.clip;
        const act = mixer.clipAction(clipToPlay);
        act.reset();
        // Preserve exact stride phase when toggling upper-body speech on/off during the same walk clip!
        if (prevSlot === desiredBaseSlot && clipToPlay.duration > 0.05) {
          act.time = prevPhaseTime % clipToPlay.duration;
        }
        act.setLoop(THREE.LoopRepeat, Infinity);
        act.setEffectiveWeight(1.0);
        act.fadeIn(0.22);
        act.play();
        activeBaseAction = act;
      }
    }

    if (activeBaseAction && desiredBaseSlot) {
      const ret = retargetedSlots.get(desiredBaseSlot)!;
      const speedWarp = THREE.MathUtils.clamp(groundSpeed / Math.max(0.35, ret.nominalSpeedMps), 0.52, 2.1);
      activeBaseAction.timeScale = speedWarp;
    }

    const desiredUpperSlot = wantDisjointUpperTalk ? "talk" : null;
    if (desiredUpperSlot !== activeUpperSlot) {
      if (activeUpperAction) {
        activeUpperAction.fadeOut(0.24);
        activeUpperAction = null;
      }
      activeUpperSlot = desiredUpperSlot;
      if (desiredUpperSlot) {
        const ret = retargetedSlots.get(desiredUpperSlot)!;
        const act = mixer.clipAction(ret.upperBodyClip);
        act.reset();
        act.setLoop(THREE.LoopRepeat, Infinity);
        // Full 1.0 weight prevents Three.js AnimationMixer from blending 25% raw MakeHuman A-pose into arms!
        act.setEffectiveWeight(1.0);
        act.fadeIn(0.24);
        act.play();
        activeUpperAction = act;
      }
    }

    // Step 1: Compute coherent procedural pose when needed (`mocapBlend < 0.99`)
    const lerpFast = Math.min(1, safeDt * 10);
    let procPelvisX = pelvisBindPos.x;
    let procPelvisY = pelvisBindPos.y;
    let procPelvisZ = pelvisBindPos.z;

    if (mocapBlend < 0.99) {
      if (sitBlend > 0.02) {
        procPelvisY = THREE.MathUtils.lerp(pelvisBindPos.y, pelvisBindPos.y * 0.56, sitBlend);
        if (pelvis) pelvis.position.set(procPelvisX, procPelvisY, procPelvisZ);
        applyBonePose("pelvis", 0.05 * sitBlend, 0, 0, lerpFast);
        applyBonePose("thigh_l", -1.48 * sitBlend, 0.06 * sitBlend, 0.04 * sitBlend, lerpFast);
        applyBonePose("thigh_r", -1.48 * sitBlend, -0.06 * sitBlend, -0.04 * sitBlend, lerpFast);
        applyBonePose("calf_l", 1.52 * sitBlend, 0, 0, lerpFast);
        applyBonePose("calf_r", 1.52 * sitBlend, 0, 0, lerpFast);
        applyBonePose("foot_l", -0.06 * sitBlend, 0, 0, lerpFast);
        applyBonePose("foot_r", -0.06 * sitBlend, 0, 0, lerpFast);
      } else if (isMoving) {
        const freq = THREE.MathUtils.clamp(groundSpeed * 2.75, 3.0, 11.2);
        walkPhase += safeDt * freq;
        const strideAmp = THREE.MathUtils.clamp(groundSpeed * 0.24, 0.28, 0.72) * (1 - crouchBlend * 0.32);
        const sL = Math.sin(walkPhase);
        const sR = Math.sin(walkPhase + Math.PI);
        const cL = Math.cos(walkPhase);
        const cR = Math.cos(walkPhase + Math.PI);

        const bob = Math.abs(Math.sin(walkPhase)) * 0.044 * (strideAmp / 0.52);
        const lateralSway = Math.cos(walkPhase) * 0.018;
        procPelvisX = pelvisBindPos.x + lateralSway;
        procPelvisY = pelvisBindPos.y - crouchBlend * 0.26 + bob;
        if (pelvis) pelvis.position.set(procPelvisX, procPelvisY, procPelvisZ);
        applyBonePose("pelvis", crouchBlend * 0.14, sL * 0.09, Math.cos(walkPhase) * 0.04, lerpFast);
        applyBonePose("thigh_l", -sL * strideAmp - crouchBlend * 0.52, 0, 0.02, lerpFast);
        applyBonePose("thigh_r", -sR * strideAmp - crouchBlend * 0.52, 0, -0.02, lerpFast);
        applyBonePose("calf_l", Math.max(0, cL) * strideAmp * 1.18 + crouchBlend * 0.92 + 0.06, 0, 0, lerpFast);
        applyBonePose("calf_r", Math.max(0, cR) * strideAmp * 1.18 + crouchBlend * 0.92 + 0.06, 0, 0, lerpFast);
        applyBonePose("foot_l", -Math.max(0, -cL) * 0.22 + Math.max(0, cL) * 0.16, 0, 0, lerpFast);
        applyBonePose("foot_r", -Math.max(0, -cR) * 0.22 + Math.max(0, cR) * 0.16, 0, 0, lerpFast);
      } else {
        // Natural standing idle breathing & subtle contrapposto weight shift
        const breath = Math.sin(idleTime * 1.9) * 0.006;
        const weightShift = Math.sin(idleTime * 0.55) * 0.012;
        procPelvisX = pelvisBindPos.x + weightShift;
        procPelvisY = pelvisBindPos.y - crouchBlend * 0.26 + breath;
        if (pelvis) pelvis.position.set(procPelvisX, procPelvisY, procPelvisZ);
        applyBonePose("pelvis", crouchBlend * 0.12, Math.sin(idleTime * 0.4) * 0.025, weightShift * 1.1, safeDt * 6);
        applyBonePose("thigh_l", -crouchBlend * 0.54, 0.02, 0.015, safeDt * 7);
        applyBonePose("thigh_r", -crouchBlend * 0.54, -0.02, -0.015, safeDt * 7);
        applyBonePose("calf_l", crouchBlend * 0.98 + 0.02, 0, 0, safeDt * 7);
        applyBonePose("calf_r", crouchBlend * 0.98 + 0.02, 0, 0, safeDt * 7);
        applyBonePose("foot_l", 0, 0.03, 0, safeDt * 7);
        applyBonePose("foot_r", 0, -0.03, 0, safeDt * 7);
      }

      // Synchronized spine counter-twist + breathing + subtle conversational lean
      const counterYaw = isMoving && !isAiming ? -Math.sin(walkPhase) * 0.075 : Math.sin(idleTime * 0.65) * 0.02;
      const spineLean = crouchBlend * 0.12 + (isMoving ? 0.04 : 0) + sitBlend * 0.04 + talkBlend * 0.03 - recoil * 0.05;
      applyBonePose("spine_01", spineLean * 0.45, counterYaw * 0.4, 0, lerpFast);
      applyBonePose("spine_02", spineLean * 0.35 + Math.sin(idleTime * 1.9) * 0.012, counterYaw * 0.6, 0, lerpFast);
      applyBonePose("spine_03", spineLean * 0.2, aimBlend * (hasTwoHanded ? -0.2 : -0.08), 0, lerpFast);
      applyBonePose("clavicle_l", 0, 0, 0, lerpFast);
      applyBonePose("clavicle_r", 0, 0, 0, lerpFast);
      applyBonePose("hand_l", 0, 0, 0, lerpFast);
      applyBonePose("hand_r", 0, 0, 0, lerpFast);

      // Coherent procedural arms: weapons, natural conversational gestures (kept clear of coat), or walk swing
      if (hasTwoHanded) {
        applyBonePose(
          "upperarm_r",
          THREE.MathUtils.lerp(-0.42, -1.16, aimBlend) - recoil * 0.12,
          THREE.MathUtils.lerp(-0.18, -0.06, aimBlend),
          THREE.MathUtils.lerp(-0.08, -0.04, aimBlend),
          lerpFast
        );
        applyBonePose("lowerarm_r", THREE.MathUtils.lerp(-0.92, -0.38, aimBlend) + recoil * 0.1, 0, 0, lerpFast);
        applyBonePose(
          "upperarm_l",
          THREE.MathUtils.lerp(-0.56, -1.1, aimBlend) - recoil * 0.08,
          THREE.MathUtils.lerp(0.45, 0.35, aimBlend),
          THREE.MathUtils.lerp(0.22, 0.15, aimBlend),
          lerpFast
        );
        applyBonePose("lowerarm_l", THREE.MathUtils.lerp(-0.82, -0.44, aimBlend), 0, 0, lerpFast);
        if (equip) {
          equip.group.rotation.set(
            THREE.MathUtils.lerp(0.18, 0, aimBlend),
            THREE.MathUtils.lerp(-0.46, -0.04, aimBlend),
            0
          );
        }
      } else if (weaponKind !== "none") {
        const swing = isMoving ? Math.sin(walkPhase) * 0.32 * (1 - aimBlend) : 0;
        const holdClose = isUprightProp ? 1 : 0;
        // Anatomical upright-weapon ready stance: keep the right humerus cleanly OUTSIDE the ribcage & plate armor
        // (`-rz` abducts outward on `upperarm_r` — NEVER positive `+rz` driving the elbow inward into the chest!)
        // and flex the forearm straight forward from the outer elbow so the sleeve & pauldrons stay 100% clip-free!
        const rGuardAbduct = activeRig.hasRigidArmor ? -0.13 : -0.08;
        applyBonePose(
          "upperarm_r",
          THREE.MathUtils.lerp(-0.24 + swing, -1.26, aimBlend) - recoil * 0.18,
          THREE.MathUtils.lerp(-0.04 * holdClose, 0, aimBlend),
          THREE.MathUtils.lerp(rGuardAbduct * holdClose - 0.06 * (1 - holdClose), -0.08, aimBlend),
          lerpFast
        );
        applyBonePose(
          "lowerarm_r",
          THREE.MathUtils.lerp(-1.16 * holdClose - 0.62 * (1 - holdClose), -0.22, aimBlend),
          THREE.MathUtils.lerp(0.18 * holdClose, 0, aimBlend),
          0,
          lerpFast
        );
        applyBonePose("upperarm_l", -swing - aimBlend * 0.32, aimBlend * 0.18, 0.08, lerpFast);
        applyBonePose("lowerarm_l", -0.22 - aimBlend * 0.42, 0, 0, lerpFast);
      } else {
        const walkSwing = isMoving ? Math.sin(walkPhase) * 0.36 : 0;
        const speechDrive = 0.55 + speechState.amplitude * 0.65;
        const gA = Math.sin(idleTime * 2.4) * 0.14 * speechDrive;
        const gB = Math.cos(idleTime * 1.9) * 0.11 * speechDrive;
        const sitArmX = sitBlend * -0.42;
        const sitElbowX = sitBlend * -0.38;
        // Keep elbows close to torso while flexing forearms naturally IN FRONT during conversation (never flared A-pose!).
        const rArmX = THREE.MathUtils.lerp(walkSwing + sitArmX, -0.24 + gA, talkBlend * 0.88);
        const lArmX = THREE.MathUtils.lerp(-walkSwing + sitArmX, -0.18 + gB, talkBlend * 0.88);
        const rElbowX = THREE.MathUtils.lerp(-Math.max(0, -walkSwing) * 0.36 - 0.1 + sitElbowX, -0.82 + gA * 0.45, talkBlend * 0.88);
        const lElbowX = THREE.MathUtils.lerp(-Math.max(0, walkSwing) * 0.36 - 0.1 + sitElbowX, -0.72 - gB * 0.4, talkBlend * 0.88);
        applyBonePose("upperarm_r", rArmX, talkBlend * 0.12, -0.02, lerpFast);
        applyBonePose("lowerarm_r", rElbowX, talkBlend * 0.14, 0, lerpFast);
        applyBonePose("upperarm_l", lArmX, -talkBlend * 0.12, 0.02, lerpFast);
        applyBonePose("lowerarm_l", lElbowX, -talkBlend * 0.14, 0, lerpFast);
      }

      // Snapshot procedural pose before advancing mixer so cross-fades never fight or pop!
      if (mocapBlend > 0.001) {
        for (const [bName, bone] of activeRig.bones.entries()) {
          let q = savedProcQuats.get(bName);
          if (!q) {
            q = new THREE.Quaternion();
            savedProcQuats.set(bName, q);
          }
          q.copy(bone.quaternion);
        }
      }
    }

    // Step 2: Advance CMU Mo-Cap mixer cleanly and slerp smoothly by `mocapBlend`
    const hasLiveMixer = Boolean(activeBaseAction || activeUpperAction || oneShotAction);
    if (mocapBlend > 0.001 && hasLiveMixer) {
      mixer.update(safeDt);
      if (mocapBlend < 0.99) {
        for (const [bName, bone] of activeRig.bones.entries()) {
          const procQ = savedProcQuats.get(bName);
          if (procQ) {
            bone.quaternion.slerpQuaternions(procQ, bone.quaternion, mocapBlend);
          }
        }
        if (pelvis) {
          pelvis.position.set(
            THREE.MathUtils.lerp(procPelvisX, pelvis.position.x, mocapBlend),
            THREE.MathUtils.lerp(procPelvisY, pelvis.position.y, mocapBlend),
            THREE.MathUtils.lerp(procPelvisZ, pelvis.position.z, mocapBlend)
          );
        }
      }
    } else if (mocapBlend === 0 && !hasLiveMixer) {
      // Stop any faded-out mixer actions completely so zero stale weights linger
      mixer.stopAllAction();
    }

    // 3. Natural field-of-view gaze tracking (eyes -> head -> neck) + smooth damping + natural eye blinks
    // CRITICAL: Never crank head sideways/backward toward an `aimTarget` behind the character!
    let targetPitch = 0;
    let targetHeadYaw = isMoving ? Math.sin(idleTime * 0.75) * 0.06 : Math.sin(idleTime * 0.55) * 0.1;
    if (state.aimTarget) {
      tmpLocal.copy(state.aimTarget);
      root.worldToLocal(tmpLocal);
      const horiz = Math.hypot(tmpLocal.x, tmpLocal.z);
      if (horiz > 0.25) {
        const fullAngle = Math.atan2(tmpLocal.x, tmpLocal.z);
        // Only turn head toward targets inside natural forward field of view (~±70°); otherwise look ahead naturally
        if (Math.abs(fullAngle) < 1.22) {
          const maxYaw = isMoving ? 0.42 : 0.54;
          targetHeadYaw = THREE.MathUtils.clamp(fullAngle, -maxYaw, maxYaw);
          targetPitch = THREE.MathUtils.clamp(
            Math.atan2(tmpLocal.y - activeRig.heightMeters * 0.88, horiz),
            -0.32,
            0.32
          );
        }
      }
    }
    const gazeAlpha = Math.min(1, safeDt * 5.5);
    smoothedHeadYaw = THREE.MathUtils.lerp(smoothedHeadYaw, targetHeadYaw, gazeAlpha);
    smoothedHeadPitch = THREE.MathUtils.lerp(smoothedHeadPitch, targetPitch, gazeAlpha);
    const speechNod = speechState.speaking ? Math.sin(idleTime * 7.2) * 0.04 * speechState.amplitude : 0;

    if (mocapBlend > 0.01 && hasLiveMixer) {
      addPostMixerEuler("neck_01", -smoothedHeadPitch * 0.2, smoothedHeadYaw * 0.3, 0);
      addPostMixerEuler("head", -smoothedHeadPitch * 0.34 + speechNod, smoothedHeadYaw * 0.48, 0);
    } else {
      applyBonePose("neck_01", -smoothedHeadPitch * 0.2, smoothedHeadYaw * 0.3, 0, safeDt * 7);
      applyBonePose("head", -smoothedHeadPitch * 0.34 + speechNod, smoothedHeadYaw * 0.48, 0, safeDt * 7);
    }

    // Eye saccades + natural blinking
    const saccadeX = Math.sin(idleTime * 1.7) * 0.035 + smoothedHeadYaw * 0.22;
    const saccadeY = Math.cos(idleTime * 1.1) * 0.02 - smoothedHeadPitch * 0.18;
    if (activeRig.leftEye) {
      activeRig.leftEye.rotation.set(saccadeY, saccadeX, 0);
    }
    if (activeRig.rightEye) {
      activeRig.rightEye.rotation.set(saccadeY, saccadeX, 0);
    }

    blinkTimer -= safeDt;
    if (blinkTimer <= 0) {
      blinkPulse = 1.0;
      blinkTimer = 2.6 + Math.random() * 3.4;
    }
    blinkPulse = Math.max(0, blinkPulse - safeDt * 7.5);
    const blinkWeight = blinkPulse > 0 ? Math.sin(blinkPulse * Math.PI) : 0;
    setMorph("blink_l", blinkWeight);
    setMorph("blink_r", blinkWeight);

    // 4. Live audio-driven viseme lip-sync (MakeHuman facial morph targets + procedural jaw bone)
    const lipAlpha = Math.min(1, safeDt * 18);
    const targetJaw = speechState.speaking ? speechState.jawOpen : 0;
    const targetAa = speechState.speaking ? speechState.aa : 0;
    const targetEe = speechState.speaking ? speechState.ee : 0;
    const targetOh = speechState.speaking ? speechState.oh : 0;
    const targetOu = speechState.speaking ? speechState.ou : 0;

    smoothedJaw = THREE.MathUtils.lerp(smoothedJaw, targetJaw, lipAlpha);
    smoothedAa = THREE.MathUtils.lerp(smoothedAa, targetAa, lipAlpha);
    smoothedEe = THREE.MathUtils.lerp(smoothedEe, targetEe, lipAlpha);
    smoothedOh = THREE.MathUtils.lerp(smoothedOh, targetOh, lipAlpha);
    smoothedOu = THREE.MathUtils.lerp(smoothedOu, targetOu, lipAlpha);

    setMorph("mouth_open", Math.min(1, smoothedJaw * 0.72 + smoothedAa * 0.42));
    setMorph("mouth_purse", Math.min(1, smoothedOh * 0.55 + smoothedOu * 0.75));
    setMorph("mouth_smile", Math.min(0.85, smoothedEe * 0.55 + (isTalking ? 0.14 : 0.06)));
    setMorph("brow_up_l", Math.min(0.6, smoothedJaw * 0.38));
    setMorph("brow_up_r", Math.min(0.6, smoothedJaw * 0.38));
    setMorph("hand_grip_r", weaponKind !== "none" ? 1 : 0);
    setMorph("hand_grip_l", hasTwoHanded ? 1 : 0);

    if (activeRig.jawBone) {
      activeRig.jawBone.rotation.x = smoothedJaw * 0.28;
    }
    if (activeRig.beardPivot) {
      activeRig.beardPivot.position.y = -(smoothedJaw * 0.011 + smoothedAa * 0.005);
      activeRig.beardPivot.rotation.x = smoothedJaw * 0.06;
    }

    // 5. Terrain foot-plant 2-bone analytical IK (adjusts knees when ground slopes under feet)
    if (runtimeCtx?.getTerrainHeight && !isSeated) {
      root.updateMatrixWorld(true);
      const baseGroundY = runtimeCtx.getTerrainHeight(root.position.x, root.position.z);
      const footL = activeRig.bones.get("foot_l");
      const footR = activeRig.bones.get("foot_r");
      if (footL) {
        footL.getWorldPosition(tmpFootL);
        const deltaL = runtimeCtx.getTerrainHeight(tmpFootL.x, tmpFootL.z) - baseGroundY;
        applyTerrainFootPlantIk(activeRig.bones.get("thigh_l"), activeRig.bones.get("calf_l"), deltaL);
      }
      if (footR) {
        footR.getWorldPosition(tmpFootR);
        const deltaR = runtimeCtx.getTerrainHeight(tmpFootR.x, tmpFootR.z) - baseGroundY;
        applyTerrainFootPlantIk(activeRig.bones.get("thigh_r"), activeRig.bones.get("calf_r"), deltaR);
      }
    }
  }

  function getMuzzleWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    if (equip) {
      return equip.muzzle.getWorldPosition(target);
    }
    const handR = activeRig.bones.get("hand_r") ?? activeRig.root;
    return handR.getWorldPosition(target);
  }

  function getHeadWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    const headBone = activeRig.bones.get("head");
    if (headBone) {
      headBone.getWorldPosition(target);
      target.y += 0.11;
      return target;
    }
    return root.getWorldPosition(target).add(new THREE.Vector3(0, activeRig.heightMeters * 0.9, 0));
  }

  function getTorsoWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    const spine = activeRig.bones.get("spine_02") ?? activeRig.bones.get("spine_01");
    if (spine) {
      return spine.getWorldPosition(target);
    }
    return root.getWorldPosition(target).add(new THREE.Vector3(0, activeRig.heightMeters * 0.65, 0));
  }

  function getRigInfo(): {
    source: "makehuman-cc0" | "procedural-skinned";
    activeMotions: string[];
    boneNames: string[];
  } {
    return {
      source: activeRig.source,
      activeMotions: Array.from(retargetedSlots.keys()),
      boneNames: Array.from(activeRig.bones.keys()),
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    mixer.stopAllAction();
    activeRig.dispose();
    if (equip) {
      equip.group.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.isMesh && !m.geometry?.userData?.__tornusSharedGlb) {
          m.geometry?.dispose();
          if (Array.isArray(m.material)) {
            m.material.forEach((mm) => { if (!mm?.userData?.__tornusSharedGlb) mm.dispose(); });
          } else if (m.material && !m.material.userData?.__tornusSharedGlb) {
            m.material.dispose();
          }
        }
      });
    }
  }

  // Initialize cleanly into a standing pose immediately
  update(0.016, { mode: "idle" });

  return {
    group: root,
    get hips() {
      return activeRig.bones.get("pelvis") ?? activeRig.root;
    },
    get torso() {
      return activeRig.bones.get("spine_02") ?? activeRig.bones.get("spine_01") ?? activeRig.root;
    },
    get head() {
      return activeRig.bones.get("head") ?? activeRig.root;
    },
    weaponGroup: equip?.group ?? null,
    voice: opts.voice,
    update,
    setSpeechEnvelope,
    playMotion,
    getRigInfo,
    getMuzzleWorldPosition,
    getHeadWorldPosition,
    getTorsoWorldPosition,
    dispose,
  };
}

/**
 * Layer-1 Generalizable First-Person Weapon / Equipment Viewmodel attached cleanly to `runtime.camera`.
 * Features detailed multi-part hand + cuff + weapon/tool geometry, figure-8 walk bob, ADS aiming alignment,
 * crisp recoil kickback + slide blowback, 3D muzzle flash, and reload tilt animation.
 */
export function createFirstPersonWeapon(
  camera: THREE.Camera,
  opts: FirstPersonWeaponOptions
): FirstPersonWeaponHandle {
  const pivot = new THREE.Group();
  pivot.name = `tornus_fp_${opts.kind}`;
  const weaponRig = new THREE.Group();
  pivot.add(weaponRig);

  const sleeveMat = makeMat(opts.sleeveColor ?? 0x1b2028, 0.78, 0.08);
  const cuffMat = makeMat(0xe2e6eb, 0.75, 0.05);
  const handMat = makeMat(opts.handColor ?? 0xcfa07e, 0.72, 0.02);
  const darkSteel = makeMat(opts.accentColor ?? 0x262c35, 0.24, 0.88, {
    emissive: 0x0b0e14,
    emissiveIntensity: 0.4,
  });
  const gunmetal = makeMat(0x363d48, 0.34, 0.8);
  const brightEdge = makeMat(0x636e7d, 0.22, 0.92);
  const woodMat = makeMat(0x6b4125, 0.72, 0.06);

  const muzzle = new THREE.Object3D();
  const flashMat = new THREE.MeshBasicMaterial({
    color: opts.kind === "silenced_pistol" ? 0xffe8a6 : 0xffd260,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const flash = new THREE.Mesh(new THREE.OctahedronGeometry(0.032, 0), flashMat);
  flash.scale.set(0.8, 0.8, 1.8);
  flash.visible = false;
  muzzle.add(flash);

  // Hand + cuff holding grip cleanly from bottom-right
  const wrist = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.065, 0.16), sleeveMat);
  wrist.position.set(0.015, -0.09, 0.16);
  wrist.rotation.x = 0.25;
  weaponRig.add(wrist);
  const cuff = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.062, 0.032), cuffMat);
  cuff.position.set(0.012, -0.072, 0.078);
  cuff.rotation.x = 0.22;
  weaponRig.add(cuff);
  const hand = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.068, 0.088), handMat);
  hand.position.set(0.004, -0.056, 0.02);
  weaponRig.add(hand);

  let slideMesh: THREE.Mesh | null = null;

  if (opts.kind === "silenced_pistol" || opts.kind === "pistol") {
    const isSilenced = opts.kind === "silenced_pistol";
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.034, 0.175), gunmetal);
    frame.position.set(0, -0.008, -0.05);
    weaponRig.add(frame);

    slideMesh = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.032, 0.195), darkSteel);
    slideMesh.position.set(0, 0.02, -0.055);
    weaponRig.add(slideMesh);
    // Crisp specular top rib + hammer + trigger guard for recognizable pistol silhouette
    const topRib = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.006, 0.185), brightEdge);
    topRib.position.set(0, 0.037, -0.055);
    weaponRig.add(topRib);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.028, 0.048), gunmetal);
    guard.position.set(0, -0.032, -0.036);
    weaponRig.add(guard);

    const rearSightL = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.009, 0.01), darkSteel);
    rearSightL.position.set(-0.011, 0.04, 0.03);
    weaponRig.add(rearSightL);
    const rearSightR = rearSightL.clone();
    rearSightR.position.x = 0.011;
    weaponRig.add(rearSightR);

    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.095, 0.048), gunmetal);
    grip.position.set(0, -0.055, 0.018);
    grip.rotation.x = 0.22;
    weaponRig.add(grip);

    if (isSilenced) {
      const suppressor = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.21, 12), darkSteel);
      suppressor.rotation.x = Math.PI / 2;
      suppressor.position.set(0, 0.018, -0.245);
      weaponRig.add(suppressor);
      flash.scale.set(0.42, 0.42, 0.9);
      muzzle.position.set(0, 0.018, -0.36);
    } else {
      muzzle.position.set(0, 0.018, -0.16);
    }
    weaponRig.add(muzzle);
  } else if (opts.kind === "rifle" || opts.kind === "sniper_rifle") {
    const isSniper = opts.kind === "sniper_rifle";
    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.068, 0.26), gunmetal);
    receiver.position.set(0, 0.005, -0.08);
    weaponRig.add(receiver);
    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.052, isSniper ? 0.28 : 0.2), woodMat);
    handguard.position.set(0, 0.002, isSniper ? -0.31 : -0.28);
    weaponRig.add(handguard);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.013, isSniper ? 0.36 : 0.24, 10), darkSteel);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.012, isSniper ? -0.54 : -0.44);
    weaponRig.add(barrel);
    const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.032, 0.012), darkSteel);
    frontSight.position.set(0, 0.034, isSniper ? -0.68 : -0.52);
    weaponRig.add(frontSight);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.056), darkSteel);
    mag.position.set(0, -0.085, -0.14);
    mag.rotation.x = -0.24;
    weaponRig.add(mag);
    if (isSniper) {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.02, 0.24, 12), darkSteel);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.072, -0.1);
      weaponRig.add(scope);
    }
    muzzle.position.set(0, 0.012, isSniper ? -0.73 : -0.57);
    weaponRig.add(muzzle);
  } else {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.24), darkSteel);
    body.position.set(0, 0, -0.1);
    weaponRig.add(body);
    muzzle.position.set(0, 0, -0.24);
    weaponRig.add(muzzle);
  }

  // Prevent clipping against near walls and disable world shadow artifacts on viewmodel
  pivot.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = false;
      m.receiveShadow = false;
      m.frustumCulled = false;
    }
  });

  const hipPos = new THREE.Vector3(0.165, -0.155, -0.39);
  const adsPos = new THREE.Vector3(0.0, -0.125, -0.34);
  pivot.position.copy(hipPos);
  pivot.rotation.set(0.04, 0.15, -0.04);
  camera.add(pivot);

  let bobPhase = 0;
  let aimBlend = 0;
  let recoil = 0;
  let flashTime = 0;
  let reloadTimer = 0;
  let reloadDur = 1.1;

  function update(dt: number, state: FirstPersonWeaponUpdateState = {}): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const speedMult = state.isSprinting ? 11.5 : state.isMoving ? 7.8 : 1.4;
    bobPhase += safeDt * speedMult;

    aimBlend = THREE.MathUtils.lerp(aimBlend, state.isAiming ? 1 : 0, safeDt * 12);
    recoil = Math.max(0, recoil - safeDt * 7.2);
    flashTime = Math.max(0, flashTime - safeDt);
    reloadTimer = Math.max(0, reloadTimer - safeDt);

    flash.visible = flashTime > 0;
    if (flash.visible) flash.rotation.z += safeDt * 50;

    const bobScale = (state.isMoving ? (state.isSprinting ? 0.015 : 0.009) : 0.0018) * (1 - aimBlend * 0.72);
    const bobX = Math.cos(bobPhase * 0.5) * bobScale;
    const bobY = Math.abs(Math.sin(bobPhase * 0.5)) * bobScale * 1.1;

    const targetX = THREE.MathUtils.lerp(hipPos.x, adsPos.x, aimBlend) + bobX;
    const targetY =
      THREE.MathUtils.lerp(hipPos.y, adsPos.y, aimBlend) -
      bobY -
      (state.isCrouching ? 0.02 : 0) -
      (reloadTimer > 0 ? Math.sin((reloadTimer / reloadDur) * Math.PI) * 0.16 : 0);
    const targetZ = THREE.MathUtils.lerp(hipPos.z, adsPos.z, aimBlend) + recoil * 0.055;

    pivot.position.set(targetX, targetY, targetZ);
    pivot.rotation.set(
      THREE.MathUtils.lerp(0.04, 0.0, aimBlend) + recoil * 0.18 - (reloadTimer > 0 ? Math.sin((reloadTimer / reloadDur) * Math.PI) * 0.45 : 0),
      THREE.MathUtils.lerp(0.15, 0.0, aimBlend),
      THREE.MathUtils.lerp(-0.04, 0.0, aimBlend) + (reloadTimer > 0 ? Math.sin((reloadTimer / reloadDur) * Math.PI) * 0.35 : 0)
    );

    if (slideMesh) {
      slideMesh.position.z = -0.055 + recoil * 0.032;
    }
  }

  function fire(): void {
    recoil = 1.0;
    flashTime = 0.055;
  }

  function reload(durationSec = 1.15): void {
    reloadDur = Math.max(0.4, durationSec);
    reloadTimer = reloadDur;
  }

  function setVisible(visible: boolean): void {
    pivot.visible = visible;
  }

  function getMuzzleWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    pivot.updateMatrixWorld(true);
    return muzzle.getWorldPosition(target);
  }

  function dispose(): void {
    camera.remove(pivot);
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    pivot.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh) {
        if (m.geometry) geos.add(m.geometry);
        if (Array.isArray(m.material)) m.material.forEach((mm) => mats.add(mm));
        else if (m.material) mats.add(m.material);
      }
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
  }

  return {
    group: pivot,
    kind: opts.kind,
    update,
    fire,
    reload,
    setVisible,
    getMuzzleWorldPosition,
    dispose,
  };
}
