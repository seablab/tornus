import * as THREE from "three";

export type HumanoidHeadgear =
  | "ushanka"
  | "garrison_cap"
  | "helmet"
  | "beret"
  | "cap"
  | "hood"
  | "visor"
  | "none";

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
  /** Uniform scale multiplier (1.0 = ~1.80m tall adult with feet flush at y = 0). */
  scale?: number;
  /** Optional debug/semantic name attached to the root group. */
  name?: string;
}

export interface HumanoidUpdateState {
  mode?: HumanoidAnimationMode;
  /** Horizontal movement speed in m/s (drives stride cadence cleanly). */
  speed?: number;
  /** Optional world-space point for head/torso/weapon aiming. */
  aimTarget?: THREE.Vector3 | null;
  /** Set true on frames when firing to trigger recoil kick + 3D muzzle flash. */
  triggerFire?: boolean;
}

export interface HumanoidHandle {
  readonly group: THREE.Group;
  readonly hips: THREE.Group;
  readonly torso: THREE.Group;
  readonly head: THREE.Group;
  readonly weaponGroup: THREE.Group | null;
  /** Advance skeletal walk/run/aim/recoil/crouch/death kinematics cleanly each frame. */
  update(dt: number, state?: HumanoidUpdateState): void;
  /** World position of the weapon barrel muzzle (for accurate tracers/projectiles). */
  getMuzzleWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** World position of the character's head center (~1.72m above feet; mount floating labels at `headPos.y + 0.55`, NOT `+ 2.3`). */
  getHeadWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** World position of the character's upper torso center. */
  getTorsoWorldPosition(target?: THREE.Vector3): THREE.Vector3;
  /** Dispose all geometries and materials owned by this humanoid. */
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
    const hilt = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.18, 8), wood);
    hilt.position.set(0, -0.02, 0);
    group.add(hilt);
    const guard = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.022, 0.03), gunmetal);
    guard.position.set(0, 0.08, 0);
    group.add(guard);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.78, 0.012), makeMat(0xb8c2cc, 0.25, 0.88));
    blade.position.set(0, 0.48, 0);
    group.add(blade);
    muzzle.position.set(0, 0.88, 0);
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
 * Builds a properly proportioned ~1.80m human character (boots flush at y=0, hips, articulated knees/elbows,
 * coat/tunic, tactical belt/webbing, face, headgear, and realistic held weapons/equipment) with procedural
 * bipedal walk/sprint gait, two-handed aiming + recoil + muzzle flash, crouching, and collapse death animations.
 */
export function createHumanoid(opts: HumanoidOptions = {}): HumanoidHandle {
  const root = new THREE.Group();
  root.name = opts.name || "tornus_humanoid";

  const uniformCol = new THREE.Color(opts.uniformColor ?? 0x4b563b);
  const pantsCol = opts.pantsColor
    ? new THREE.Color(opts.pantsColor)
    : uniformCol.clone().multiplyScalar(0.86);
  const bootCol = new THREE.Color(opts.bootColor ?? 0x201915);
  const skinCol = new THREE.Color(opts.skinColor ?? 0xd5a988);
  const beltCol = new THREE.Color(opts.beltColor ?? 0x29211a);
  const headgearKind: HumanoidHeadgear = opts.headgear ?? "helmet";
  const headgearCol = opts.headgearColor
    ? new THREE.Color(opts.headgearColor)
    : headgearKind === "ushanka"
      ? new THREE.Color(0x52575e)
      : uniformCol.clone().multiplyScalar(0.92);
  const weaponKind: HumanoidEquipmentKind = opts.weapon ?? "rifle";

  const uniformMat = makeMat(uniformCol, 0.84, 0.05);
  const coatDarkMat = makeMat(uniformCol.clone().multiplyScalar(0.76), 0.86, 0.05);
  const pantsMat = makeMat(pantsCol, 0.86, 0.04);
  const bootMat = makeMat(bootCol, 0.55, 0.14);
  const skinMat = makeMat(skinCol, 0.72, 0.02);
  const beltMat = makeMat(beltCol, 0.52, 0.15);
  const buckleMat = makeMat(0x9f8b55, 0.35, 0.75);
  const hairMat = makeMat(0x342419, 0.85, 0.05);
  const eyeMat = makeMat(0x181a1f, 0.3, 0.1);
  const headgearMat = makeMat(headgearCol, 0.82, 0.08);

  // Hips / Pelvis pivot at y = 0.94m (feet sit flush at y = 0.0)
  const hips = new THREE.Group();
  hips.position.set(0, 0.94, 0);
  root.add(hips);

  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.21), pantsMat);
  pelvis.position.y = -0.02;
  hips.add(pelvis);

  // Torso (upper coat/tunic + waist belt + shoulder webbing + coat hem)
  const torso = new THREE.Group();
  torso.position.set(0, 0.05, 0);
  hips.add(torso);

  const chest = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.44, 0.23), uniformMat);
  chest.position.y = 0.24;
  torso.add(chest);

  const coatSkirt = new THREE.Mesh(new THREE.CylinderGeometry(0.185, 0.215, 0.2, 8), coatDarkMat);
  coatSkirt.scale.set(1.06, 1, 0.68);
  coatSkirt.position.y = -0.02;
  torso.add(coatSkirt);

  const belt = new THREE.Mesh(new THREE.BoxGeometry(0.395, 0.055, 0.245), beltMat);
  belt.position.y = 0.04;
  torso.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.05, 0.02), buckleMat);
  buckle.position.set(0, 0.04, 0.125);
  torso.add(buckle);

  // Tactical harness / Y-straps
  for (const sx of [-0.1, 0.1]) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.42, 0.244), beltMat);
    strap.position.set(sx, 0.25, 0);
    torso.add(strap);
  }

  // Collar + optional shoulder epaulettes
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.11, 0.07, 8), coatDarkMat);
  collar.position.y = 0.47;
  torso.add(collar);

  if (opts.epauletteColor !== undefined) {
    const epMat = makeMat(opts.epauletteColor, 0.65, 0.15);
    for (const sx of [-0.165, 0.165]) {
      const ep = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.024, 0.075), epMat);
      ep.position.set(sx, 0.465, 0);
      torso.add(ep);
    }
  }

  // Neck & Head
  const head = new THREE.Group();
  head.position.set(0, 0.51, 0);
  torso.add(head);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.08, 8), skinMat);
  neck.position.y = 0.03;
  head.add(neck);

  const skull = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.23, 0.21), skinMat);
  skull.position.y = 0.165;
  head.add(skull);

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.048, 0.038), skinMat);
  nose.position.set(0, 0.155, 0.112);
  head.add(nose);

  for (const ex of [-0.045, 0.045]) {
    const eye = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.016, 0.012), eyeMat);
    eye.position.set(ex, 0.185, 0.105);
    head.add(eye);
  }

  const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.196, 0.11, 0.14), hairMat);
  hairBack.position.set(0, 0.22, -0.04);
  head.add(hairBack);

  // Headgear variations
  if (headgearKind === "ushanka") {
    const crown = new THREE.Mesh(new THREE.BoxGeometry(0.225, 0.13, 0.235), headgearMat);
    crown.position.set(0, 0.275, -0.005);
    head.add(crown);
    const frontFlap = new THREE.Mesh(new THREE.BoxGeometry(0.232, 0.105, 0.055), headgearMat);
    frontFlap.position.set(0, 0.27, 0.108);
    head.add(frontFlap);
    const badge = new THREE.Mesh(new THREE.OctahedronGeometry(0.018, 0), makeMat(0xb82828, 0.4, 0.6));
    badge.position.set(0, 0.275, 0.14);
    head.add(badge);
    for (const sx of [-0.118, 0.118]) {
      const earFlap = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.15, 0.11), headgearMat);
      earFlap.position.set(sx, 0.2, -0.01);
      head.add(earFlap);
    }
  } else if (headgearKind === "garrison_cap") {
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.105, 0.24), headgearMat);
    cap.position.set(0.01, 0.285, 0.005);
    cap.rotation.z = -0.14;
    head.add(cap);
    const pip = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.025, 0.015), makeMat(0xc02a2a, 0.4, 0.5));
    pip.position.set(0, 0.28, 0.128);
    head.add(pip);
  } else if (headgearKind === "helmet") {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62),
      makeMat(headgearCol, 0.48, 0.42)
    );
    dome.position.set(0, 0.215, -0.005);
    head.add(dome);
  } else if (headgearKind === "beret") {
    const beret = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.115, 0.065, 10), headgearMat);
    beret.position.set(0.025, 0.28, -0.005);
    beret.rotation.z = -0.22;
    head.add(beret);
  } else if (headgearKind === "cap") {
    const dome = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.112, 0.085, 10), headgearMat);
    dome.position.set(0, 0.275, 0);
    head.add(dome);
    const brim = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.016, 0.11), headgearMat);
    brim.position.set(0, 0.24, 0.115);
    head.add(brim);
  } else if (headgearKind === "visor") {
    const helm = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), headgearMat);
    helm.position.set(0, 0.18, 0);
    head.add(helm);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.085, 0.06), makeMat(0x28a4d8, 0.15, 0.85));
    glass.position.set(0, 0.185, 0.105);
    head.add(glass);
  } else if (headgearKind === "hood") {
    const hood = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.26, 0.25), headgearMat);
    hood.position.set(0, 0.19, -0.02);
    head.add(hood);
  }

  // Helper to build articulated leg (thigh -> knee -> shin -> boot; total length = 0.94m)
  function buildLeg(xOffset: number) {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(xOffset, -0.04, 0);
    hips.add(hipPivot);

    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.058, 0.44, 8), pantsMat);
    thigh.position.y = -0.22;
    hipPivot.add(thigh);

    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.44, 0);
    hipPivot.add(kneePivot);

    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.048, 0.34, 8), bootMat);
    shin.position.y = -0.17;
    kneePivot.add(shin);

    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.11, 0.22), bootMat);
    foot.position.set(0, -0.405, 0.042);
    kneePivot.add(foot);

    return { hipPivot, kneePivot };
  }

  const leftLeg = buildLeg(-0.105);
  const rightLeg = buildLeg(0.105);

  // Helper to build articulated arm (shoulder -> upperArm -> elbow -> forearm -> hand)
  function buildArm(xOffset: number) {
    const shoulder = new THREE.Group();
    shoulder.position.set(xOffset, 0.41, 0);
    torso.add(shoulder);

    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.046, 0.3, 8), uniformMat);
    upper.position.y = -0.15;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.3, 0);
    shoulder.add(elbow);

    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.036, 0.27, 8), uniformMat);
    forearm.position.y = -0.135;
    elbow.add(forearm);

    const hand = new THREE.Group();
    hand.position.set(0, -0.28, 0);
    elbow.add(hand);

    const handMesh = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.078, 0.072), skinMat);
    hand.add(handMesh);

    return { shoulder, elbow, hand };
  }

  const leftArm = buildArm(-0.235);
  const rightArm = buildArm(0.235);

  // Attach held weapon/equipment to right hand socket.
  // Wrap in a mount rotated +PI/2 on X so when the arm bends forward (totalX = -PI/2),
  // the weapon's +Z barrel axis points DEAD HORIZONTAL FORWARD (+Z), never straight up at the sky!
  const equip = buildEquipmentMesh(weaponKind);
  const weaponMount = new THREE.Group();
  weaponMount.rotation.x = Math.PI / 2;
  weaponMount.position.set(-0.02, -0.04, 0.02);
  rightArm.hand.add(weaponMount);
  if (equip) {
    weaponMount.add(equip.group);
  }

  const scale = opts.scale ?? 1.0;
  if (scale !== 1.0) {
    root.scale.setScalar(scale);
  }

  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  // Procedural skeletal animation state
  let walkPhase = Math.random() * Math.PI * 2;
  let idleTime = Math.random() * 10;
  let recoil = 0;
  let flashTimer = 0;
  let crouchBlend = 0;
  let aimBlend = 0;
  let deadProgress = 0;
  const hasTwoHanded = weaponKind === "rifle" || weaponKind === "sniper_rifle";
  const tmpTarget = new THREE.Vector3();
  const tmpLocal = new THREE.Vector3();

  function update(dt: number, state: HumanoidUpdateState = {}): void {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    const mode: HumanoidAnimationMode = state.mode ?? "idle";
    idleTime += safeDt;

    if (state.triggerFire) {
      recoil = 1.0;
      flashTimer = 0.065;
    }
    recoil = Math.max(0, recoil - safeDt * 7.5);
    flashTimer = Math.max(0, flashTimer - safeDt);
    if (equip) {
      equip.flash.visible = flashTimer > 0;
      if (equip.flash.visible) {
        equip.flash.rotation.z += safeDt * 40;
      }
    }

    if (mode === "dead") {
      deadProgress = Math.min(1, deadProgress + safeDt * 2.4);
      const ease = 1 - Math.pow(1 - deadProgress, 3);
      hips.position.y = THREE.MathUtils.lerp(0.94, 0.16, ease);
      hips.rotation.x = THREE.MathUtils.lerp(0, -Math.PI * 0.48, ease);
      hips.rotation.z = THREE.MathUtils.lerp(0, 0.22, ease);
      torso.rotation.set(0.1 * ease, 0, 0);
      leftLeg.hipPivot.rotation.set(0.15 * ease, 0, -0.18 * ease);
      leftLeg.kneePivot.rotation.set(0.4 * ease, 0, 0);
      rightLeg.hipPivot.rotation.set(-0.1 * ease, 0, 0.22 * ease);
      rightLeg.kneePivot.rotation.set(0.25 * ease, 0, 0);
      leftArm.shoulder.rotation.set(-0.35 * ease, 0, -0.85 * ease);
      leftArm.elbow.rotation.set(-0.3 * ease, 0, 0);
      rightArm.shoulder.rotation.set(-0.25 * ease, 0, 0.72 * ease);
      rightArm.elbow.rotation.set(-0.25 * ease, 0, 0);
      return;
    }

    // Recover smoothly if revived
    deadProgress = 0;
    hips.rotation.x = THREE.MathUtils.lerp(hips.rotation.x, 0, safeDt * 8);
    hips.rotation.z = THREE.MathUtils.lerp(hips.rotation.z, 0, safeDt * 8);

    const isMoving = mode === "walk" || mode === "run" || (mode !== "idle" && mode !== "talk" && (state.speed ?? 0) > 0.25);
    const moveSpeed = state.speed ?? (mode === "run" ? 4.4 : mode === "walk" ? 2.1 : 0);
    const isTalking = mode === "talk" || (mode === "alert" && weaponKind === "none");
    const isAiming = weaponKind !== "none" && (mode === "aim" || mode === "fire" || mode === "alert");
    const isCrouching = mode === "crouch";

    crouchBlend = THREE.MathUtils.lerp(crouchBlend, isCrouching ? 1 : 0, safeDt * 9);
    aimBlend = THREE.MathUtils.lerp(aimBlend, isAiming ? 1 : 0, safeDt * 10);

    // 1. Bipedal leg gait cycle
    if (isMoving && moveSpeed > 0.08) {
      const freq = THREE.MathUtils.clamp(moveSpeed * 2.55, 3.2, 11.5);
      walkPhase += safeDt * freq;
      const strideAmp = THREE.MathUtils.clamp(moveSpeed * 0.22, 0.28, 0.72) * (1 - crouchBlend * 0.35);
      const sL = Math.sin(walkPhase);
      const sR = Math.sin(walkPhase + Math.PI);

      // Hip swing (negative X rotates leg forward in Three.js)
      leftLeg.hipPivot.rotation.set(-sL * strideAmp - crouchBlend * 0.55, 0, 0);
      rightLeg.hipPivot.rotation.set(-sR * strideAmp - crouchBlend * 0.55, 0, 0);
      // Realistic knee bend during leg recovery/lift phase
      const kneeL = Math.max(0, Math.cos(walkPhase)) * strideAmp * 1.15 + crouchBlend * 0.95;
      const kneeR = Math.max(0, Math.cos(walkPhase + Math.PI)) * strideAmp * 1.15 + crouchBlend * 0.95;
      leftLeg.kneePivot.rotation.set(kneeL, 0, 0);
      rightLeg.kneePivot.rotation.set(kneeR, 0, 0);

      // Natural double-frequency pelvis bob & slight lateral weight shift
      const bob = Math.abs(Math.sin(walkPhase)) * 0.048 * (strideAmp / 0.55);
      hips.position.y = 0.94 - crouchBlend * 0.3 + bob;
      hips.rotation.y = Math.sin(walkPhase) * 0.08;
    } else {
      const breath = Math.sin(idleTime * 2.1) * 0.008;
      hips.position.y = THREE.MathUtils.lerp(hips.position.y, 0.94 - crouchBlend * 0.3 + breath, safeDt * 8);
      hips.rotation.y = THREE.MathUtils.lerp(hips.rotation.y, 0, safeDt * 6);
      leftLeg.hipPivot.rotation.x = THREE.MathUtils.lerp(leftLeg.hipPivot.rotation.x, -crouchBlend * 0.58, safeDt * 8);
      rightLeg.hipPivot.rotation.x = THREE.MathUtils.lerp(rightLeg.hipPivot.rotation.x, -crouchBlend * 0.58, safeDt * 8);
      leftLeg.kneePivot.rotation.x = THREE.MathUtils.lerp(leftLeg.kneePivot.rotation.x, crouchBlend * 1.05, safeDt * 8);
      rightLeg.kneePivot.rotation.x = THREE.MathUtils.lerp(rightLeg.kneePivot.rotation.x, crouchBlend * 1.05, safeDt * 8);
    }

    // 2. Torso pitch/yaw & head tracking
    let targetPitch = 0;
    let headYaw = isMoving ? Math.sin(idleTime * 0.9) * 0.14 : Math.sin(idleTime * 0.7) * 0.24;
    if (state.aimTarget) {
      tmpLocal.copy(state.aimTarget);
      root.worldToLocal(tmpLocal);
      const horiz = Math.max(0.5, Math.hypot(tmpLocal.x, tmpLocal.z));
      targetPitch = THREE.MathUtils.clamp(Math.atan2(tmpLocal.y - 1.45, horiz), -0.45, 0.45);
      headYaw = THREE.MathUtils.clamp(Math.atan2(tmpLocal.x, Math.max(0.25, tmpLocal.z)), -0.65, 0.65);
    }

    torso.rotation.x = THREE.MathUtils.lerp(
      torso.rotation.x,
      crouchBlend * 0.22 + (isMoving ? 0.06 : 0) - recoil * 0.06,
      safeDt * 9
    );
    torso.rotation.y = THREE.MathUtils.lerp(
      torso.rotation.y,
      aimBlend * (hasTwoHanded ? -0.22 : -0.1) + (isMoving && !isAiming ? -Math.sin(walkPhase) * 0.08 : 0),
      safeDt * 8
    );
    head.rotation.y = THREE.MathUtils.lerp(head.rotation.y, headYaw * 0.7, safeDt * 7);
    head.rotation.x = THREE.MathUtils.lerp(head.rotation.x, -targetPitch * 0.4, safeDt * 7);

    // 3. Articulated arms & two-handed weapon stance
    // Coordinate reminder: leftArm is at x = -0.235, rightArm is at x = +0.235.
    // Negative X rotation swings arm forward (+Z). With weaponMount.rotation.x = +PI/2,
    // shoulder.x + elbow.x = -PI/2 (-1.57) points the rifle DEAD HORIZONTAL FORWARD (+Z)!
    // For leftArm (x < 0), POSITIVE Z (+0.35) & POSITIVE Y (+0.45) pull the arm INWARD across the chest to support the handguard.
    if (hasTwoHanded) {
      // Relaxed two-handed patrol carry angled slightly downward/across chest vs level shoulder-aim firing pose
      const rShoulderX = THREE.MathUtils.lerp(-0.42, -1.18 - targetPitch, aimBlend) - recoil * 0.14;
      const rShoulderY = THREE.MathUtils.lerp(-0.18, -0.06, aimBlend);
      const rShoulderZ = THREE.MathUtils.lerp(-0.08, -0.04, aimBlend);
      const rElbowX = THREE.MathUtils.lerp(-0.92, -0.38, aimBlend) + recoil * 0.1;

      const lShoulderX = THREE.MathUtils.lerp(-0.56, -1.12 - targetPitch, aimBlend) - recoil * 0.1;
      const lShoulderY = THREE.MathUtils.lerp(0.46, 0.36, aimBlend);
      const lShoulderZ = THREE.MathUtils.lerp(0.24, 0.16, aimBlend);
      const lElbowX = THREE.MathUtils.lerp(-0.82, -0.44, aimBlend);

      rightArm.shoulder.rotation.set(rShoulderX, rShoulderY, rShoulderZ);
      rightArm.elbow.rotation.set(rElbowX, 0, 0);
      leftArm.shoulder.rotation.set(lShoulderX, lShoulderY, lShoulderZ);
      leftArm.elbow.rotation.set(lElbowX, 0, 0);
      if (equip) {
        // Patrol: angled slightly across chest (-0.42 Y, slight down pitch); Aim: straight forward at target!
        equip.group.rotation.set(
          THREE.MathUtils.lerp(0.18, 0.0, aimBlend),
          THREE.MathUtils.lerp(-0.48, -0.04, aimBlend),
          0
        );
      }
    } else if (weaponKind !== "none") {
      // One-handed pistol/flashlight/sword carry + raised horizontal aim
      const swing = isMoving ? Math.sin(walkPhase) * 0.32 * (1 - aimBlend) : 0;
      rightArm.shoulder.rotation.set(
        THREE.MathUtils.lerp(-0.3 + swing, -1.35 - targetPitch, aimBlend) - recoil * 0.2,
        0,
        -0.04
      );
      rightArm.elbow.rotation.set(THREE.MathUtils.lerp(-0.65, -0.22, aimBlend), 0, 0);
      leftArm.shoulder.rotation.set(-swing - aimBlend * 0.35, aimBlend * 0.2, aimBlend * 0.12);
      leftArm.elbow.rotation.set(-0.25 - aimBlend * 0.45, 0, 0);
    } else {
      const swing = isMoving ? Math.sin(walkPhase) * 0.45 : 0;
      if (isTalking && !isMoving) {
        const gesture = Math.sin(idleTime * 3.4) * 0.18;
        const gestureAlt = Math.cos(idleTime * 2.7) * 0.14;
        rightArm.shoulder.rotation.set(-0.32 + gesture, 0.12, 0.12);
        rightArm.elbow.rotation.set(-0.62 + gesture * 0.5, 0, 0);
        leftArm.shoulder.rotation.set(-0.22 + gestureAlt, -0.1, -0.1);
        leftArm.elbow.rotation.set(-0.48 - gestureAlt * 0.4, 0, 0);
      } else {
        rightArm.shoulder.rotation.set(swing, 0, 0.06);
        rightArm.elbow.rotation.set(-Math.max(0, -swing) * 0.5 - 0.15, 0, 0);
        leftArm.shoulder.rotation.set(-swing, 0, -0.06);
        leftArm.elbow.rotation.set(-Math.max(0, swing) * 0.5 - 0.15, 0, 0);
      }
    }
  }

  function getMuzzleWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    if (equip) {
      return equip.muzzle.getWorldPosition(target);
    }
    return rightArm.hand.getWorldPosition(target);
  }

  function getHeadWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    tmpTarget.set(0, 0.17, 0);
    return head.localToWorld(target.copy(tmpTarget));
  }

  function getTorsoWorldPosition(target = new THREE.Vector3()): THREE.Vector3 {
    root.updateMatrixWorld(true);
    tmpTarget.set(0, 0.26, 0);
    return torso.localToWorld(target.copy(tmpTarget));
  }

  function dispose(): void {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse((obj) => {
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

  // Initialize into a clean natural standing stance immediately
  update(0.016, { mode: "idle" });

  return {
    group: root,
    hips,
    torso,
    head,
    weaponGroup: equip?.group ?? null,
    update,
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
