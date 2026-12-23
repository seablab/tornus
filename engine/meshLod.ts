/**
 * Pure-Node Silhouette-Preserving Mesh LOD Decimator for Skinned glTF Primitives.
 *
 * Reduces triangle density cleanly for `mid` (~45-55% tris) and `crowd` (~20-30% tris) LOD tiers
 * directly from the REAL sculpted CC0 / MakeHuman / Tier-3 mesh — preserving UVs, dominant skinning
 * weights, material boundaries, and silhouette so `Fast` mode NEVER falls back to crude math tubes!
 */

export type CharacterLodLevel = "hero" | "mid" | "crowd";

export interface DecimatableMorphTarget {
  name: string;
  deltas: number[];
}

export interface DecimatablePrimitive {
  name: string;
  pos: number[];
  norm: number[];
  uv: number[];
  joints: number[];
  weights: number[];
  indices: number[];
  morphTargets?: DecimatableMorphTarget[];
}

/**
 * Decimate a skinned mesh primitive cleanly via spatial grid vertex clustering (weighted toward
 * preserving silhouette vertices & UV seams). `hero` is a zero-cost pass-through.
 */
export function decimatePrimitiveForLod<T extends DecimatablePrimitive>(
  prim: T,
  lod: CharacterLodLevel,
  opts?: {
    /** Bone indices whose high-detail anatomy (e.g. hands/fingers, face, toes) must NEVER be collapsed by coarse spatial grid clustering! */
    preserveBones?: ReadonlySet<number>;
  }
): T {
  if (lod === "hero") return prim;
  const vCount = Math.floor(prim.pos.length / 3);
  const tCount = Math.floor(prim.indices.length / 3);
  // Don't collapse tiny rigid props/eyes/clasps (< 320 tris) — keep their crisp details intact!
  if (vCount < 160 || tCount < 320) return prim;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let v = 0; v < vCount; v++) {
    const x = prim.pos[v * 3];
    const y = prim.pos[v * 3 + 1];
    const z = prim.pos[v * 3 + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const extent = Math.max(0.05, maxX - minX, maxY - minY, maxZ - minZ);
  // Detect open boundary vertices (edges belonging to only 1 triangle) so `mid` LOD never tears open
  // collar, wrist cuff, ankle, or armor seam boundaries when clustering interior polygons!
  const edgeUse = new Map<string, number>();
  for (let i = 0; i + 2 < prim.indices.length; i += 3) {
    const a = prim.indices[i];
    const b = prim.indices[i + 1];
    const c = prim.indices[i + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = u < v ? `${u}_${v}` : `${v}_${u}`;
      edgeUse.set(k, (edgeUse.get(k) ?? 0) + 1);
    }
  }
  const isBoundaryVert = new Uint8Array(vCount);
  for (const [k, cnt] of edgeUse.entries()) {
    if (cnt === 1) {
      const sep = k.indexOf("_");
      isBoundaryVert[Number(k.slice(0, sep))] = 1;
      isBoundaryVert[Number(k.slice(sep + 1))] = 1;
    }
  }

  // Calibrated spatial cell size: `mid` targets ~48-58% triangles with tighter seam preservation; `crowd` targets ~22-30%
  const cellSize = lod === "crowd" ? Math.max(0.018, extent / 46) : Math.max(0.007, extent / 102);
  const invCell = 1 / cellSize;
  const invBoundaryCell = 1 / (cellSize * 0.5);

  interface ClusterAccum {
    newIdx: number;
    count: number;
    px: number;
    py: number;
    pz: number;
    nx: number;
    ny: number;
    nz: number;
    u: number;
    v: number;
    boneWeights: Map<number, number>;
    morphAccum?: Float64Array[];
  }

  const morphCount = Array.isArray(prim.morphTargets) ? prim.morphTargets.length : 0;
  const clusters = new Map<string, ClusterAccum>();
  const oldToNew = new Int32Array(vCount);
  const clusterList: ClusterAccum[] = [];

  const preserveBones = lod === "mid" ? opts?.preserveBones : undefined;

  for (let v = 0; v < vCount; v++) {
    const x = prim.pos[v * 3];
    const y = prim.pos[v * 3 + 1];
    const z = prim.pos[v * 3 + 2];
    let key: string;
    let keepExact = false;
    if (preserveBones && preserveBones.size > 0) {
      let bestBone = -1;
      let bestW = 0;
      for (let k = 0; k < 4; k++) {
        const w = prim.weights[v * 4 + k] || 0;
        if (w > bestW) {
          bestW = w;
          bestBone = prim.joints[v * 4 + k] || 0;
        }
      }
      if (bestW >= 0.35 && preserveBones.has(bestBone)) {
        keepExact = true;
      }
    }
    if (keepExact) {
      key = `exact_${v}`;
    } else {
      const useInv = lod === "mid" && isBoundaryVert[v] ? invBoundaryCell : invCell;
      const gx = Math.floor((x - minX) * useInv);
      const gy = Math.floor((y - minY) * useInv);
      const gz = Math.floor((z - minZ) * useInv);
      // Bucket UV island coarsely (6 bins) and separate boundary seams from interior clusters on `mid` LOD
      const ub = Math.floor((prim.uv[v * 2] || 0) * 6);
      const vb = Math.floor((prim.uv[v * 2 + 1] || 0) * 6);
      const bFlag = lod === "mid" ? isBoundaryVert[v] : 0;
      key = `${bFlag}_${gx}_${gy}_${gz}_${ub}_${vb}`;
    }

    let acc = clusters.get(key);
    if (!acc) {
      acc = {
        newIdx: clusterList.length,
        count: 0,
        px: 0,
        py: 0,
        pz: 0,
        nx: 0,
        ny: 0,
        nz: 0,
        u: 0,
        v: 0,
        boneWeights: new Map<number, number>(),
        ...(morphCount > 0
          ? { morphAccum: Array.from({ length: morphCount }, () => new Float64Array(3)) }
          : {}),
      };
      clusters.set(key, acc);
      clusterList.push(acc);
    }
    oldToNew[v] = acc.newIdx;
    acc.count++;
    acc.px += x;
    acc.py += y;
    acc.pz += z;
    acc.nx += prim.norm[v * 3] || 0;
    acc.ny += prim.norm[v * 3 + 1] || 0;
    acc.nz += prim.norm[v * 3 + 2] || 0;
    acc.u += prim.uv[v * 2] || 0;
    acc.v += prim.uv[v * 2 + 1] || 0;
    if (morphCount > 0 && acc.morphAccum && prim.morphTargets) {
      for (let m = 0; m < morphCount; m++) {
        const md = prim.morphTargets[m].deltas;
        acc.morphAccum[m][0] += md[v * 3] || 0;
        acc.morphAccum[m][1] += md[v * 3 + 1] || 0;
        acc.morphAccum[m][2] += md[v * 3 + 2] || 0;
      }
    }
    for (let k = 0; k < 4; k++) {
      const bw = prim.weights[v * 4 + k] || 0;
      if (bw > 1e-5) {
        const bi = prim.joints[v * 4 + k] || 0;
        acc.boneWeights.set(bi, (acc.boneWeights.get(bi) ?? 0) + bw);
      }
    }
  }

  // Remap triangles and strip collapsed degenerate triangles & exact duplicate faces
  const newIndices: number[] = [];
  const faceSeen = new Set<string>();
  for (let i = 0; i + 2 < prim.indices.length; i += 3) {
    const a = oldToNew[prim.indices[i]];
    const b = oldToNew[prim.indices[i + 1]];
    const c = oldToNew[prim.indices[i + 2]];
    if (a === b || b === c || c === a) continue;
    const minI = Math.min(a, b, c);
    const maxI = Math.max(a, b, c);
    const midI = a + b + c - minI - maxI;
    const fKey = `${minI}_${midI}_${maxI}`;
    if (faceSeen.has(fKey)) continue;
    faceSeen.add(fKey);
    newIndices.push(a, b, c);
  }

  // If clustering collapsed too little or too aggressively, keep original safely
  if (newIndices.length < 36 || newIndices.length >= prim.indices.length * 0.96) {
    return prim;
  }

  // Compact only referenced clusters
  const usedMap = new Int32Array(clusterList.length).fill(-1);
  const newPos: number[] = [];
  const newNorm: number[] = [];
  const newUv: number[] = [];
  const newJoints: number[] = [];
  const newWeights: number[] = [];
  const compactedIndices: number[] = [];
  const newMorphTargets: DecimatableMorphTarget[] | undefined =
    morphCount > 0 && prim.morphTargets
      ? prim.morphTargets.map((mt) => ({ name: mt.name, deltas: [] }))
      : undefined;

  for (let i = 0; i < newIndices.length; i++) {
    const cid = newIndices[i];
    let dst = usedMap[cid];
    if (dst < 0) {
      const acc = clusterList[cid];
      dst = newPos.length / 3;
      usedMap[cid] = dst;
      const inv = 1 / acc.count;
      newPos.push(acc.px * inv, acc.py * inv, acc.pz * inv);
      const nl = Math.hypot(acc.nx, acc.ny, acc.nz) || 1;
      newNorm.push(acc.nx / nl, acc.ny / nl, acc.nz / nl);
      newUv.push(acc.u * inv, acc.v * inv);
      if (newMorphTargets && acc.morphAccum) {
        for (let m = 0; m < newMorphTargets.length; m++) {
          newMorphTargets[m].deltas.push(
            acc.morphAccum[m][0] * inv,
            acc.morphAccum[m][1] * inv,
            acc.morphAccum[m][2] * inv
          );
        }
      }

      const top4 = Array.from(acc.boneWeights.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4);
      const wSum = top4.reduce((s, [, wt]) => s + wt, 0);
      if (wSum <= 1e-6) {
        newJoints.push(0, 0, 0, 0);
        newWeights.push(1, 0, 0, 0);
      } else {
        for (let k = 0; k < 4; k++) {
          newJoints.push(k < top4.length ? top4[k][0] : 0);
          newWeights.push(k < top4.length ? top4[k][1] / wSum : 0);
        }
      }
    }
    compactedIndices.push(dst);
  }

  return {
    ...prim,
    pos: newPos,
    norm: newNorm,
    uv: newUv,
    joints: newJoints,
    weights: newWeights,
    indices: compactedIndices,
    ...(newMorphTargets ? { morphTargets: newMorphTargets } : {}),
  };
}
