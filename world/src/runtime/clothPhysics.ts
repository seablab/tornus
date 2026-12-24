import * as THREE from "three";

export type RuntimeFidelityProfile = "performance" | "balanced" | "cinematic";

export interface LiveClothBudget {
  profile: RuntimeFidelityProfile;
  maxLiveInstances: number;
  radiusMeters: number;
  substeps: number;
}

export interface RuntimeCapsuleCollider {
  name: string;
  a: [number, number, number];
  b: [number, number, number];
  radius: number;
}

export interface DrapedBannerOptions {
  name?: string;
  width?: number;
  height?: number;
  cols?: number;
  rows?: number;
  color?: number | string;
  position?: [number, number, number];
  rotationY?: number;
  windStrength?: number;
  pinMode?: "top_edge" | "left_pole";
}

export interface ClothRegistrationOptions {
  /** Fraction of height (from top) pinned rigidly so the rest of the fabric drapes/sways naturally. */
  pinTopFraction?: number;
  /** Keep all front-of-chest/shoulder vertices static while smoothly ramping into a flowing rear cape (auto-enabled for cloaks/sagum). */
  pinFrontOfTorso?: boolean;
  /** Physical fabric weight preset (`"heavy_wool"` gives dense, high-inertia Roman wool hang without light-fabric flutter). */
  fabricWeight?: "heavy_wool" | "medium_cloth" | "light_banner";
  windStrength?: number;
  stretchCompliance?: number;
  bendCompliance?: number;
  colliders?: RuntimeCapsuleCollider[];
  floorY?: number;
}

export interface TornusClothTelemetry {
  profile: RuntimeFidelityProfile;
  registeredInstances: number;
  activeLiveInstances: number;
  maxLiveInstances: number;
  radiusMeters: number;
  lastStepMs: number;
}

interface ClothConstraint {
  i: number;
  j: number;
  restLength: number;
  compliance: number;
}

interface LocalXpbdState {
  positions: Float32Array;
  prevPositions: Float32Array;
  invMass: Float32Array;
  stretch: ClothConstraint[];
  bend: ClothConstraint[];
}

interface ManagedClothInstance {
  id: string;
  mesh: THREE.Mesh;
  state: LocalXpbdState;
  restPositions: Float32Array;
  softTether: Float32Array | null;
  damping: number;
  windStrength: number;
  colliders: RuntimeCapsuleCollider[];
  floorY: number;
  isLive: boolean;
}

const BUDGETS: Record<RuntimeFidelityProfile, LiveClothBudget> = {
  performance: { profile: "performance", maxLiveInstances: 0, radiusMeters: 0, substeps: 0 },
  balanced: { profile: "balanced", maxLiveInstances: 3, radiusMeters: 12, substeps: 2 },
  cinematic: { profile: "cinematic", maxLiveInstances: 8, radiusMeters: 24, substeps: 4 },
};

function buildXpbdState(
  posArr: ArrayLike<number>,
  idxArr: ArrayLike<number>,
  pinned: ReadonlySet<number>,
  stretchCompliance = 1e-4,
  bendCompliance = 2.5e-2
): LocalXpbdState {
  const vCount = Math.floor(posArr.length / 3);
  const positions = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount * 3; i++) positions[i] = posArr[i];
  const prevPositions = new Float32Array(positions);
  const invMass = new Float32Array(vCount);
  for (let v = 0; v < vCount; v++) invMass[v] = pinned.has(v) ? 0 : 1;

  const dist = (a: number, b: number) =>
    Math.hypot(
      positions[b * 3] - positions[a * 3],
      positions[b * 3 + 1] - positions[a * 3 + 1],
      positions[b * 3 + 2] - positions[a * 3 + 2]
    );
  const edgeMap = new Map<string, [number, number, number[]]>();
  const addEdge = (a: number, b: number, opp: number) => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}_${hi}`;
    const rec = edgeMap.get(key);
    if (rec) rec[2].push(opp);
    else edgeMap.set(key, [lo, hi, [opp]]);
  };
  for (let i = 0; i + 2 < idxArr.length; i += 3) {
    const a = idxArr[i];
    const b = idxArr[i + 1];
    const c = idxArr[i + 2];
    addEdge(a, b, c);
    addEdge(b, c, a);
    addEdge(c, a, b);
  }
  const stretch: ClothConstraint[] = [];
  const bend: ClothConstraint[] = [];
  const bendSeen = new Set<string>();
  for (const [lo, hi, opps] of edgeMap.values()) {
    const len = dist(lo, hi);
    if (len > 1e-6) stretch.push({ i: lo, j: hi, restLength: len, compliance: stretchCompliance });
    if (opps.length >= 2 && opps[0] !== opps[1]) {
      const bk = opps[0] < opps[1] ? `${opps[0]}_${opps[1]}` : `${opps[1]}_${opps[0]}`;
      if (!bendSeen.has(bk)) {
        bendSeen.add(bk);
        const bl = dist(opps[0], opps[1]);
        if (bl > 1e-6) bend.push({ i: opps[0], j: opps[1], restLength: bl, compliance: bendCompliance });
      }
    }
  }
  return { positions, prevPositions, invMass, stretch, bend };
}

function stepLocalXpbd(
  state: LocalXpbdState,
  dt: number,
  substeps: number,
  wind: [number, number, number],
  damping: number,
  colliders: readonly RuntimeCapsuleCollider[],
  floorY: number
): void {
  const h = Math.max(1e-4, Math.min(0.05, dt)) / Math.max(1, substeps);
  const hSq = h * h;
  const { positions: p, prevPositions: prev, invMass: w, stretch, bend } = state;
  const vCount = w.length;

  const solve = (list: readonly ClothConstraint[]) => {
    for (let k = 0; k < list.length; k++) {
      const c = list[k];
      const wi = w[c.i];
      const wj = w[c.j];
      const wSum = wi + wj;
      if (wSum <= 0) continue;
      const i3 = c.i * 3;
      const j3 = c.j * 3;
      const dx = p[j3] - p[i3];
      const dy = p[j3 + 1] - p[i3 + 1];
      const dz = p[j3 + 2] - p[i3 + 2];
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-7) continue;
      const corr = (len - c.restLength) / ((wSum + c.compliance / hSq) * len);
      if (wi > 0) {
        p[i3] += dx * corr * wi;
        p[i3 + 1] += dy * corr * wi;
        p[i3 + 2] += dz * corr * wi;
      }
      if (wj > 0) {
        p[j3] -= dx * corr * wj;
        p[j3 + 1] -= dy * corr * wj;
        p[j3 + 2] -= dz * corr * wj;
      }
    }
  };

  for (let s = 0; s < substeps; s++) {
    for (let v = 0; v < vCount; v++) {
      if (w[v] <= 0) continue;
      const v3 = v * 3;
      const vx = (p[v3] - prev[v3]) * damping;
      const vy = (p[v3 + 1] - prev[v3 + 1]) * damping;
      const vz = (p[v3 + 2] - prev[v3 + 2]) * damping;
      prev[v3] = p[v3];
      prev[v3 + 1] = p[v3 + 1];
      prev[v3 + 2] = p[v3 + 2];
      p[v3] += vx + wind[0] * hSq;
      p[v3 + 1] += vy + (-9.81 + wind[1]) * hSq;
      p[v3 + 2] += vz + wind[2] * hSq;
    }
    solve(stretch);
    solve(bend);
    for (let v = 0; v < vCount; v++) {
      if (w[v] <= 0) continue;
      const v3 = v * 3;
      for (let c = 0; c < colliders.length; c++) {
        const cap = colliders[c];
        const abx = cap.b[0] - cap.a[0];
        const aby = cap.b[1] - cap.a[1];
        const abz = cap.b[2] - cap.a[2];
        const abSq = abx * abx + aby * aby + abz * abz;
        const t = abSq > 1e-10 ? Math.max(0, Math.min(1, ((p[v3] - cap.a[0]) * abx + (p[v3 + 1] - cap.a[1]) * aby + (p[v3 + 2] - cap.a[2]) * abz) / abSq)) : 0;
        const dx = p[v3] - (cap.a[0] + abx * t);
        const dy = p[v3 + 1] - (cap.a[1] + aby * t);
        const dz = p[v3 + 2] - (cap.a[2] + abz * t);
        const dSq = dx * dx + dy * dy + dz * dz;
        const minR = cap.radius + 0.008;
        if (dSq < minR * minR && dSq > 1e-10) {
          const d = Math.sqrt(dSq);
          const push = (minR - d) / d;
          p[v3] += dx * push;
          p[v3 + 1] += dy * push;
          p[v3 + 2] += dz * push;
        }
      }
      if (p[v3 + 1] < floorY) p[v3 + 1] = floorY;
    }
  }
}

/**
 * Self-contained Distance-Budgeted Live XPBD Cloth Physics Controller for Tornus Runtime
 * (zero cross-package imports so standalone HTML exports bundle cleanly!).
 */
export class TornusClothController {
  private profile: RuntimeFidelityProfile = "balanced";
  private instances = new Map<string, ManagedClothInstance>();
  private seq = 1;
  private elapsed = 0;
  private lastStepMs = 0;
  private activeLiveCount = 0;
  private readonly tmpWorld = new THREE.Vector3();

  setFidelityProfile(profile: RuntimeFidelityProfile): void {
    this.profile = profile === "performance" || profile === "cinematic" ? profile : "balanced";
    if (this.profile === "performance") {
      for (const inst of this.instances.values()) {
        if (inst.isLive) {
          this.restoreRestPose(inst);
          inst.isLive = false;
        }
      }
      this.activeLiveCount = 0;
      this.lastStepMs = 0;
    }
  }

  getBudget(): LiveClothBudget {
    return BUDGETS[this.profile];
  }

  createDrapedBanner(opts: DrapedBannerOptions = {}): THREE.Mesh {
    const width = opts.width ?? 0.9;
    const height = opts.height ?? 1.65;
    const cols = Math.max(4, Math.min(24, opts.cols ?? 10));
    const rows = Math.max(4, Math.min(28, opts.rows ?? 14));
    const pinMode = opts.pinMode ?? "top_edge";

    const geom = new THREE.PlaneGeometry(width, height, cols, rows);
    geom.translate(0, -height * 0.5, 0);

    const posAttr = geom.getAttribute("position") as THREE.BufferAttribute;
    const idxAttr = geom.getIndex();
    const pinned = new Set<number>();
    const stride = cols + 1;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const vi = r * stride + c;
        if (pinMode === "top_edge" && r === 0) pinned.add(vi);
        else if (pinMode === "left_pole" && c === 0) pinned.add(vi);
      }
    }

    const mat = new THREE.MeshStandardMaterial({
      color: opts.color ?? 0x8a2222,
      roughness: 0.88,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = opts.name ?? `draped_cloth_${this.seq}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (opts.position) mesh.position.set(opts.position[0], opts.position[1], opts.position[2]);
    if (opts.rotationY) mesh.rotation.y = opts.rotationY;
    mesh.userData.tornusCloth = true;

    const state = buildXpbdState(
      posAttr.array as Float32Array,
      idxAttr ? (idxAttr.array as Uint16Array | Uint32Array) : [],
      pinned,
      1e-4,
      2e-2
    );

    for (let i = 0; i < 16; i++) {
      stepLocalXpbd(state, 1 / 45, 2, [0.45, 0, 0.9], 0.94, [], -height - 1);
    }
    this.applyStateToMesh(mesh, state);

    this.instances.set(`cloth_${this.seq++}`, {
      id: mesh.name,
      mesh,
      state,
      restPositions: new Float32Array(state.positions),
      softTether: null,
      damping: 0.975,
      windStrength: opts.windStrength ?? 1.4,
      colliders: [],
      floorY: -height - 1,
      isLive: false,
    });
    return mesh;
  }

  registerClothMesh(mesh: THREE.Mesh, opts: ClothRegistrationOptions = {}): () => void {
    const geom = mesh.geometry;
    const posAttr = geom.getAttribute("position") as THREE.BufferAttribute | undefined;
    const idxAttr = geom.getIndex();
    if (!posAttr || !idxAttr) return () => {};

    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const isCloakName = /cloak|cape|sagum|paludamentum/i.test(mesh.name || "");
    const pinFront = opts.pinFrontOfTorso ?? isCloakName;
    const weight = opts.fabricWeight ?? (isCloakName ? "heavy_wool" : "medium_cloth");
    const spanY = Math.max(0.05, maxY - minY);
    const pinThresh = maxY - Math.max(0.02, spanY * (opts.pinTopFraction ?? 0.22));
    const softSpan = spanY * 0.16;
    const midZ = (minZ + maxZ) * 0.5;
    const pinned = new Set<number>();
    const softTether = new Float32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      if (y >= pinThresh || (pinFront && z > midZ - 0.015)) {
        pinned.add(i);
        softTether[i] = 1;
      } else if (softSpan > 1e-4 && y >= pinThresh - softSpan) {
        const t = (y - (pinThresh - softSpan)) / softSpan;
        softTether[i] = t * t * (3 - 2 * t);
      }
    }

    const defaultStretch = weight === "heavy_wool" ? 8e-5 : weight === "light_banner" ? 2.2e-4 : 1.5e-4;
    const defaultBend = weight === "heavy_wool" ? 1.1e-2 : weight === "light_banner" ? 4.5e-2 : 3.0e-2;
    const defaultWind = weight === "heavy_wool" ? 0.46 : weight === "light_banner" ? 1.35 : 1.0;
    const damping = weight === "heavy_wool" ? 0.945 : 0.975;

    const state = buildXpbdState(
      posAttr.array as Float32Array,
      idxAttr.array as Uint16Array | Uint32Array,
      pinned,
      opts.stretchCompliance ?? defaultStretch,
      opts.bendCompliance ?? defaultBend
    );

    const key = `cloth_${this.seq++}`;
    mesh.userData.tornusCloth = true;
    this.instances.set(key, {
      id: key,
      mesh,
      state,
      restPositions: new Float32Array(state.positions),
      softTether,
      damping,
      windStrength: opts.windStrength ?? defaultWind,
      colliders: opts.colliders ?? [],
      floorY: opts.floorY ?? 0.01,
      isLive: false,
    });
    return () => {
      this.instances.delete(key);
    };
  }

  private applyStateToMesh(mesh: THREE.Mesh, state: LocalXpbdState): void {
    const posAttr = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    (posAttr.array as Float32Array).set(state.positions);
    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  private restoreRestPose(inst: ManagedClothInstance): void {
    inst.state.positions.set(inst.restPositions);
    inst.state.prevPositions.set(inst.restPositions);
    this.applyStateToMesh(inst.mesh, inst.state);
  }

  step(dt: number, cameraPos: THREE.Vector3): void {
    const budget = BUDGETS[this.profile];
    if (budget.maxLiveInstances <= 0 || this.instances.size === 0) {
      this.activeLiveCount = 0;
      this.lastStepMs = 0;
      return;
    }

    const t0 = performance.now();
    this.elapsed += dt;

    const ranked: Array<{ inst: ManagedClothInstance; distSq: number }> = [];
    const maxDistSq = budget.radiusMeters * budget.radiusMeters;
    for (const [key, inst] of this.instances.entries()) {
      if (!inst.mesh.parent) {
        this.instances.delete(key);
        continue;
      }
      inst.mesh.getWorldPosition(this.tmpWorld);
      const distSq = this.tmpWorld.distanceToSquared(cameraPos);
      if (distSq <= maxDistSq) {
        ranked.push({ inst, distSq });
      } else if (inst.isLive) {
        this.restoreRestPose(inst);
        inst.isLive = false;
      }
    }

    ranked.sort((a, b) => a.distSq - b.distSq);
    const activeSet = new Set<ManagedClothInstance>();
    for (let i = 0; i < Math.min(budget.maxLiveInstances, ranked.length); i++) {
      activeSet.add(ranked[i].inst);
    }

    for (const { inst } of ranked) {
      if (!activeSet.has(inst)) {
        if (inst.isLive) {
          this.restoreRestPose(inst);
          inst.isLive = false;
        }
        continue;
      }
      const gust = Math.sin(this.elapsed * 1.9) * 0.65 + Math.cos(this.elapsed * 3.1) * 0.35;
      const w = inst.windStrength;
      stepLocalXpbd(
        inst.state,
        Math.min(0.033, Math.max(0.004, dt)),
        budget.substeps,
        [w * (0.5 + 0.5 * gust), 0, w * (0.9 + 0.6 * Math.sin(this.elapsed * 1.3))],
        inst.damping,
        inst.colliders,
        inst.floorY
      );
      if (inst.softTether) {
        const p = inst.state.positions;
        const r = inst.restPositions;
        const st = inst.softTether;
        for (let i = 0; i < st.length; i++) {
          const tw = st[i];
          if (tw <= 0 || tw >= 1) continue;
          const k = tw * 0.28;
          const i3 = i * 3;
          p[i3] = p[i3] * (1 - k) + r[i3] * k;
          p[i3 + 1] = p[i3 + 1] * (1 - k) + r[i3 + 1] * k;
          p[i3 + 2] = p[i3 + 2] * (1 - k) + r[i3 + 2] * k;
        }
      }
      this.applyStateToMesh(inst.mesh, inst.state);
      inst.isLive = true;
    }

    this.activeLiveCount = activeSet.size;
    this.lastStepMs = Number((performance.now() - t0).toFixed(2));
  }

  getTelemetry(): TornusClothTelemetry {
    const b = BUDGETS[this.profile];
    return {
      profile: this.profile,
      registeredInstances: this.instances.size,
      activeLiveInstances: this.activeLiveCount,
      maxLiveInstances: b.maxLiveInstances,
      radiusMeters: b.radiusMeters,
      lastStepMs: this.lastStepMs,
    };
  }
}

export function createTornusCloth(): TornusClothController {
  return new TornusClothController();
}
