/**
 * Pure-TypeScript XPBD (Extended Position-Based Dynamics) Cloth Simulation & Capsule-Collider Engine.
 *
 * Shared architecture for:
 * 1. Build-time gravity drape (Node compile step): settles skirts, tunics, cloaks, capes, and banners
 *    under real gravity against anatomical body capsule colliders before baking into `.glb` (0 ms/frame at runtime!).
 * 2. Live runtime sway (browser runtime): runs distance-budgeted lightweight cloth dynamics on the nearest
 *    hero characters & world banners without tanking integrated laptop GPUs.
 */

export type ClothVec3 = [number, number, number];

export interface CapsuleCollider {
  name: string;
  a: ClothVec3;
  b: ClothVec3;
  radius: number;
}

export interface ClothDistanceConstraint {
  i: number;
  j: number;
  restLength: number;
  compliance: number;
}

export interface XpbdClothState {
  positions: Float32Array;
  prevPositions: Float32Array;
  invMass: Float32Array;
  stretchConstraints: ClothDistanceConstraint[];
  bendConstraints: ClothDistanceConstraint[];
  /** Coincident UV-seam vertex pairs `[masterIdx, duplicateIdx]` welded tightly every substep so cylindrical cloth never splits! */
  seamWelds: Array<[number, number]>;
}

export interface XpbdStepOptions {
  dt: number;
  substeps?: number;
  gravity?: ClothVec3;
  wind?: ClothVec3;
  damping?: number;
  colliders?: readonly CapsuleCollider[];
  collisionMargin?: number;
  floorY?: number;
}

export interface ClothMeshTarget {
  pos: number[];
  norm: number[];
  indices: number[];
}

/**
 * Build an anatomical 10-capsule body collision rig directly from a morphed MakeHuman body's
 * bone positions and torso profile so draped cloth settles cleanly over shoulders, chest, waist,
 * hips, and thighs without clipping or leaving artificial cylinder shelves.
 */
export function buildBodyCapsuleColliders(params: {
  boneWorldPos: Record<string, ClothVec3>;
  torsoProfile: {
    hipRx: number;
    hipRz: number;
    waistRx: number;
    waistRz: number;
    chestRx: number;
    chestRz: number;
    shldRx: number;
  };
  sH: number;
}): CapsuleCollider[] {
  const { boneWorldPos: wp, torsoProfile: tp, sH } = params;
  const pel = wp.pelvis ?? [0, 0.94 * sH, 0];
  const sp1 = wp.spine_01 ?? [0, 1.07 * sH, 0];
  const sp2 = wp.spine_02 ?? [0, 1.24 * sH, 0];
  const sp3 = wp.spine_03 ?? [0, 1.40 * sH, 0];
  const head = wp.head ?? [0, 1.545 * sH, 0.008 * sH];
  const thL = wp.thigh_l ?? [0.095 * sH, 0.91 * sH, 0];
  const thR = wp.thigh_r ?? [-0.095 * sH, 0.91 * sH, 0];
  const caL = wp.calf_l ?? [0.095 * sH, 0.50 * sH, 0.008 * sH];
  const caR = wp.calf_r ?? [-0.095 * sH, 0.50 * sH, 0.008 * sH];
  const uaL = wp.upperarm_l ?? [0.195 * sH, 1.41 * sH, 0];
  const uaR = wp.upperarm_r ?? [-0.195 * sH, 1.41 * sH, 0];
  const laL = wp.lowerarm_l ?? [0.24 * sH, 1.13 * sH, 0.015 * sH];
  const laR = wp.lowerarm_r ?? [-0.24 * sH, 1.13 * sH, 0.015 * sH];

  // Use twin side-by-side hip/chest capsules to approximate the elliptical width of a human torso accurately!
  const chestSpanX = Math.max(0.04 * sH, tp.chestRx - tp.chestRz * 0.85);
  const hipSpanX = Math.max(0.035 * sH, tp.hipRx - tp.hipRz * 0.82);

  return [
    {
      name: "torso_chest_l",
      a: [chestSpanX, sp1[1], sp2[2]],
      b: [chestSpanX, sp3[1] + 0.02 * sH, sp3[2]],
      radius: Math.max(0.088 * sH, tp.chestRz * 0.98),
    },
    {
      name: "torso_chest_r",
      a: [-chestSpanX, sp1[1], sp2[2]],
      b: [-chestSpanX, sp3[1] + 0.02 * sH, sp3[2]],
      radius: Math.max(0.088 * sH, tp.chestRz * 0.98),
    },
    {
      name: "pelvis_hip_l",
      a: [hipSpanX, pel[1] - 0.06 * sH, pel[2]],
      b: [hipSpanX * 0.85, sp1[1], sp1[2]],
      radius: Math.max(0.095 * sH, tp.hipRz * 0.98),
    },
    {
      name: "pelvis_hip_r",
      a: [-hipSpanX, pel[1] - 0.06 * sH, pel[2]],
      b: [-hipSpanX * 0.85, sp1[1], sp1[2]],
      radius: Math.max(0.095 * sH, tp.hipRz * 0.98),
    },
    {
      name: "thigh_l",
      a: [thL[0], thL[1] - 0.02 * sH, thL[2]],
      b: [caL[0], caL[1] + 0.02 * sH, caL[2]],
      radius: 0.086 * sH,
    },
    {
      name: "thigh_r",
      a: [thR[0], thR[1] - 0.02 * sH, thR[2]],
      b: [caR[0], caR[1] + 0.02 * sH, caR[2]],
      radius: 0.086 * sH,
    },
    {
      name: "upperarm_l",
      a: [uaL[0], uaL[1], uaL[2]],
      b: [laL[0], laL[1], laL[2]],
      radius: 0.056 * sH,
    },
    {
      name: "upperarm_r",
      a: [uaR[0], uaR[1], uaR[2]],
      b: [laR[0], laR[1], laR[2]],
      radius: 0.056 * sH,
    },
    {
      name: "head",
      a: [head[0], head[1], head[2]],
      b: [head[0], head[1] + 0.14 * sH, head[2]],
      radius: 0.095 * sH,
    },
  ];
}

/**
 * Construct an XPBD cloth simulation state directly from any indexed triangle mesh, automatically
 * generating structural edge constraints AND 2-hop opposite-wing bending constraints across shared edges.
 */
export function createXpbdClothState(params: {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  pinnedVertices: ReadonlySet<number>;
  stretchCompliance?: number;
  bendCompliance?: number;
  /** Optional per-vertex mass multiplier (defaults to 1.0 for unpinned, 0 invMass for pinned). */
  vertexMass?: ArrayLike<number>;
}): XpbdClothState {
  const vCount = Math.floor(params.positions.length / 3);
  const positions = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount * 3; i++) positions[i] = params.positions[i];
  const prevPositions = new Float32Array(positions);

  const invMass = new Float32Array(vCount);
  for (let v = 0; v < vCount; v++) {
    if (params.pinnedVertices.has(v)) {
      invMass[v] = 0;
    } else {
      const m = params.vertexMass ? Number(params.vertexMass[v]) || 1 : 1;
      invMass[v] = m > 0 ? 1 / m : 0;
    }
  }

  const stretchCompliance = params.stretchCompliance ?? 1e-4;
  const bendCompliance = params.bendCompliance ?? 2.5e-2;

  const dist = (a: number, b: number): number => {
    const dx = positions[b * 3] - positions[a * 3];
    const dy = positions[b * 3 + 1] - positions[a * 3 + 1];
    const dz = positions[b * 3 + 2] - positions[a * 3 + 2];
    return Math.hypot(dx, dy, dz);
  };

  // Deduplicate structural edges and track opposite vertices across each interior edge for isometric bending
  const edgeMap = new Map<string, [number, number, number[]]>();
  const addEdge = (a: number, b: number, opp: number) => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}_${hi}`;
    const rec = edgeMap.get(key);
    if (rec) {
      rec[2].push(opp);
    } else {
      edgeMap.set(key, [lo, hi, [opp]]);
    }
  };

  for (let i = 0; i + 2 < params.indices.length; i += 3) {
    const a = params.indices[i];
    const b = params.indices[i + 1];
    const c = params.indices[i + 2];
    addEdge(a, b, c);
    addEdge(b, c, a);
    addEdge(c, a, b);
  }

  const stretchConstraints: ClothDistanceConstraint[] = [];
  const bendConstraints: ClothDistanceConstraint[] = [];
  const bendSeen = new Set<string>();

  for (const [lo, hi, opps] of edgeMap.values()) {
    const len = dist(lo, hi);
    if (len > 1e-6) {
      stretchConstraints.push({ i: lo, j: hi, restLength: len, compliance: stretchCompliance });
    }
    if (opps.length >= 2) {
      const o0 = opps[0];
      const o1 = opps[1];
      if (o0 !== o1) {
        const bKey = o0 < o1 ? `${o0}_${o1}` : `${o1}_${o0}`;
        if (!bendSeen.has(bKey)) {
          bendSeen.add(bKey);
          const bLen = dist(o0, o1);
          if (bLen > 1e-6) {
            bendConstraints.push({ i: o0, j: o1, restLength: bLen, compliance: bendCompliance });
          }
        }
      }
    }
  }

  // Detect coincident UV-seam vertices (within 0.4 mm) so cylindrical skirts/tunics weld seamlessly without tearing!
  const seamWelds: Array<[number, number]> = [];
  const spatialHash = new Map<string, number>();
  for (let v = 0; v < vCount; v++) {
    const qx = Math.round(positions[v * 3] * 2500);
    const qy = Math.round(positions[v * 3 + 1] * 2500);
    const qz = Math.round(positions[v * 3 + 2] * 2500);
    const key = `${qx}_${qy}_${qz}`;
    const master = spatialHash.get(key);
    if (master !== undefined && master !== v) {
      seamWelds.push([master, v]);
      // If either copy is pinned, pin both copies cleanly
      if (invMass[master] === 0 || invMass[v] === 0) {
        invMass[master] = 0;
        invMass[v] = 0;
      }
    } else {
      spatialHash.set(key, v);
    }
  }

  return { positions, prevPositions, invMass, stretchConstraints, bendConstraints, seamWelds };
}

function projectPointOutOfCapsule(
  pos: Float32Array,
  idx3: number,
  cap: CapsuleCollider,
  margin: number
): void {
  const px = pos[idx3];
  const py = pos[idx3 + 1];
  const pz = pos[idx3 + 2];

  const abx = cap.b[0] - cap.a[0];
  const aby = cap.b[1] - cap.a[1];
  const abz = cap.b[2] - cap.a[2];
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (abLenSq > 1e-10) {
    t = ((px - cap.a[0]) * abx + (py - cap.a[1]) * aby + (pz - cap.a[2]) * abz) / abLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }

  const cx = cap.a[0] + abx * t;
  const cy = cap.a[1] + aby * t;
  const cz = cap.a[2] + abz * t;

  const dx = px - cx;
  const dy = py - cy;
  const dz = pz - cz;
  const dSq = dx * dx + dy * dy + dz * dz;
  const minR = cap.radius + margin;
  if (dSq >= minR * minR) return;

  const d = Math.sqrt(dSq);
  if (d > 1e-6) {
    const push = (minR - d) / d;
    pos[idx3] = px + dx * push;
    pos[idx3 + 1] = py + dy * push;
    pos[idx3 + 2] = pz + dz * push;
  } else {
    // Degenerate center coincidence: push cleanly outward along +Z
    pos[idx3 + 2] = cz + minR;
  }
}

/**
 * Advance an XPBD cloth simulation by `dt` seconds (using `substeps` Gauss-Seidel constraint sweeps).
 * Numerically unconditional stability even for stiff wool/linen fabrics and thin margins.
 */
export function stepXpbdCloth(state: XpbdClothState, opts: XpbdStepOptions): void {
  const substeps = Math.max(1, Math.min(8, Math.round(opts.substeps ?? 3)));
  const h = Math.max(1e-4, Math.min(0.05, opts.dt)) / substeps;
  const hSq = h * h;
  const grav = opts.gravity ?? [0, -9.81, 0];
  const wind = opts.wind ?? [0, 0, 0];
  const damping = opts.damping ?? 0.985;
  const colliders = opts.colliders ?? [];
  const margin = opts.collisionMargin ?? 0.008;
  const floorY = opts.floorY ?? 0.005;

  const { positions: p, prevPositions: prev, invMass: w, stretchConstraints, bendConstraints } = state;
  const vCount = w.length;

  const solveConstraints = (constraints: readonly ClothDistanceConstraint[]) => {
    for (let k = 0; k < constraints.length; k++) {
      const c = constraints[k];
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

      const err = len - c.restLength;
      const alphaTilde = c.compliance / hSq;
      const corr = err / ((wSum + alphaTilde) * len);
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
    // 1. Semi-implicit Verlet prediction under gravity + wind
    const ax = grav[0] + wind[0];
    const ay = grav[1] + wind[1];
    const az = grav[2] + wind[2];
    for (let v = 0; v < vCount; v++) {
      if (w[v] <= 0) continue;
      const v3 = v * 3;
      const vx = (p[v3] - prev[v3]) * damping;
      const vy = (p[v3 + 1] - prev[v3 + 1]) * damping;
      const vz = (p[v3 + 2] - prev[v3 + 2]) * damping;
      prev[v3] = p[v3];
      prev[v3 + 1] = p[v3 + 1];
      prev[v3 + 2] = p[v3 + 2];
      p[v3] += vx + ax * hSq;
      p[v3 + 1] += vy + ay * hSq;
      p[v3 + 2] += vz + az * hSq;
    }

    // 2. XPBD stretch + bending constraints
    solveConstraints(stretchConstraints);
    solveConstraints(bendConstraints);

    // 3. Analytic anatomical capsule + ground collision projection
    for (let v = 0; v < vCount; v++) {
      if (w[v] <= 0) continue;
      const v3 = v * 3;
      for (let c = 0; c < colliders.length; c++) {
        projectPointOutOfCapsule(p, v3, colliders[c], margin);
      }
      if (p[v3 + 1] < floorY) {
        p[v3 + 1] = floorY;
      }
    }

    // 4. Weld coincident UV-seam vertex pairs to exact midpoint so cylindrical cloth stays 100% seamless!
    for (let k = 0; k < state.seamWelds.length; k++) {
      const [a, b] = state.seamWelds[k];
      const a3 = a * 3;
      const b3 = b * 3;
      const mx = (p[a3] + p[b3]) * 0.5;
      const my = (p[a3 + 1] + p[b3 + 1]) * 0.5;
      const mz = (p[a3 + 2] + p[b3 + 2]) * 0.5;
      p[a3] = p[b3] = mx;
      p[a3 + 1] = p[b3 + 1] = my;
      p[a3 + 2] = p[b3 + 2] = mz;
    }
  }
}

/**
 * Compile-time XPBD gravity drape: settles an entire garment mesh under gravity against the character's
 * anatomical body capsule colliders for `frames` frames (default 18 frames * 3 substeps = 54 XPBD passes),
 * writing naturally draped vertex positions and smooth normals back onto the mesh (`0 ms/frame` runtime cost!).
 */
export function bakeXpbdClothOntoMesh(
  mesh: ClothMeshTarget,
  opts: {
    pinnedVertices: ReadonlySet<number>;
    /** Optional graduated `0..1` soft-anchor weights across the pin-to-free transition zone so heavy cloaks never show an artificial horizontal pin hinge. */
    softPinWeights?: ReadonlyMap<number, number>;
    colliders: readonly CapsuleCollider[];
    frames?: number;
    substepsPerFrame?: number;
    stretchCompliance?: number;
    bendCompliance?: number;
    wind?: ClothVec3;
    collisionMargin?: number;
    floorY?: number;
  }
): { maxDisplacementMeters: number; simulatedVertices: number } {
  const vCount = Math.floor(mesh.pos.length / 3);
  if (vCount < 4 || mesh.indices.length < 3) {
    return { maxDisplacementMeters: 0, simulatedVertices: 0 };
  }

  const orig = Float32Array.from(mesh.pos);
  const state = createXpbdClothState({
    positions: mesh.pos,
    indices: mesh.indices,
    pinnedVertices: opts.pinnedVertices,
    stretchCompliance: opts.stretchCompliance ?? 1.5e-4,
    bendCompliance: opts.bendCompliance ?? 3.5e-2,
  });

  const frames = Math.max(4, Math.min(48, opts.frames ?? 18));
  const substeps = opts.substepsPerFrame ?? 3;

  for (let f = 0; f < frames; f++) {
    // Gradually damp kinetic energy toward the end of the bake so fabric settles cleanly into static rest folds
    const damping = f > frames * 0.65 ? 0.90 : 0.96;
    stepXpbdCloth(state, {
      dt: 1 / 45,
      substeps,
      gravity: [0, -9.81, 0],
      wind: opts.wind ?? [0, 0, 0],
      damping,
      colliders: opts.colliders,
      collisionMargin: opts.collisionMargin ?? 0.009,
      floorY: opts.floorY ?? 0.01,
    });
    if (opts.softPinWeights && opts.softPinWeights.size > 0) {
      for (const [sv, rawW] of opts.softPinWeights.entries()) {
        if (sv < 0 || sv >= vCount || opts.pinnedVertices.has(sv)) continue;
        const tether = Math.max(0, Math.min(1, rawW)) * 0.36;
        if (tether <= 0) continue;
        const v3 = sv * 3;
        state.positions[v3] = state.positions[v3] * (1 - tether) + orig[v3] * tether;
        state.positions[v3 + 1] = state.positions[v3 + 1] * (1 - tether) + orig[v3 + 1] * tether;
        state.positions[v3 + 2] = state.positions[v3 + 2] * (1 - tether) + orig[v3 + 2] * tether;
      }
    }
  }

  let maxDisp = 0;
  let simCount = 0;
  for (let v = 0; v < vCount; v++) {
    const v3 = v * 3;
    const softW = opts.softPinWeights?.get(v) ?? 0;
    if (softW > 0 && !opts.pinnedVertices.has(v)) {
      const wClamp = Math.max(0, Math.min(1, softW));
      state.positions[v3] = state.positions[v3] * (1 - wClamp) + orig[v3] * wClamp;
      state.positions[v3 + 1] = state.positions[v3 + 1] * (1 - wClamp) + orig[v3 + 1] * wClamp;
      state.positions[v3 + 2] = state.positions[v3 + 2] * (1 - wClamp) + orig[v3 + 2] * wClamp;
    }
    const dx = state.positions[v3] - orig[v3];
    const dy = state.positions[v3 + 1] - orig[v3 + 1];
    const dz = state.positions[v3 + 2] - orig[v3 + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d > maxDisp) maxDisp = d;
    if (state.invMass[v] > 0) simCount++;
    mesh.pos[v3] = state.positions[v3];
    mesh.pos[v3 + 1] = state.positions[v3 + 1];
    mesh.pos[v3 + 2] = state.positions[v3 + 2];
  }

  // Recompute smooth vertex normals over the gravity-draped surface
  const acc = new Float32Array(vCount * 3);
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i];
    const b = mesh.indices[i + 1];
    const c = mesh.indices[i + 2];
    const ax = mesh.pos[b * 3] - mesh.pos[a * 3];
    const ay = mesh.pos[b * 3 + 1] - mesh.pos[a * 3 + 1];
    const az = mesh.pos[b * 3 + 2] - mesh.pos[a * 3 + 2];
    const bx = mesh.pos[c * 3] - mesh.pos[a * 3];
    const by = mesh.pos[c * 3 + 1] - mesh.pos[a * 3 + 1];
    const bz = mesh.pos[c * 3 + 2] - mesh.pos[a * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const idx of [a, b, c]) {
      acc[idx * 3] += nx;
      acc[idx * 3 + 1] += ny;
      acc[idx * 3 + 2] += nz;
    }
  }
  for (let v = 0; v < vCount; v++) {
    const v3 = v * 3;
    const l = Math.hypot(acc[v3], acc[v3 + 1], acc[v3 + 2]);
    if (l > 1e-6) {
      mesh.norm[v3] = acc[v3] / l;
      mesh.norm[v3 + 1] = acc[v3 + 1] / l;
      mesh.norm[v3 + 2] = acc[v3 + 2] / l;
    }
  }

  return {
    maxDisplacementMeters: Number(maxDisp.toFixed(4)),
    simulatedVertices: simCount,
  };
}
