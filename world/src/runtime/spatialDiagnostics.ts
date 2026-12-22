import * as THREE from "three";
import type {
  SpatialCameraSanity,
  SpatialEntityDiagnostic,
  SpatialInspectOptions,
  SpatialOverlapDiagnostic,
  SpatialSceneReport,
  SpatialScreenProjection,
  SpatialSupportKind,
} from "./types";

const AERIAL_OR_ENV_NAME_RE =
  /\b(sky|terrain|meadow|grass|water|ocean|sea|lake|reservoir|gorge|cloud|sun|moon|star|planet|orbit|comet|asteroid|bird|gull|drone|aircraft|plane|jet|heli|ship|spaceship|rocket|orb|floating|hover|mote|particle|projectile|laser|beam)\b/i;

const NON_SUPPORTER_ENV_NAME_RE =
  /\b(sky|terrain|meadow|grass|water|ocean|sea|lake|reservoir|cloud|mote|particle|fog)\b/i;

const BOX_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0, 2],
  [0, 4],
  [1, 3],
  [1, 5],
  [2, 3],
  [2, 6],
  [3, 7],
  [4, 5],
  [4, 6],
  [5, 7],
  [6, 7],
];

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function isIntangibleEffectMaterial(mat: THREE.Material | THREE.Material[] | undefined): boolean {
  if (!mat) return false;
  const list = Array.isArray(mat) ? mat : [mat];
  if (list.length === 0) return false;
  return list.every(
    (m) =>
      Boolean(m) &&
      m.transparent === true &&
      m.depthWrite === false &&
      typeof m.opacity === "number" &&
      m.opacity < 0.15
  );
}

/**
 * Compute world-space AABB strictly over visible solid `THREE.Mesh` descendants.
 * Excludes hidden (`visible === false`) subtrees, `Points`/`Line`/`Sprite`/`Light` nodes,
 * `userData.ignoreSpatialBounds === true` helpers, and intangible volumetric beam/aura shells
 * (`transparent && !depthWrite && opacity < 0.15`).
 */
export function computeVisibleSolidBounds(root: THREE.Object3D, outBox = new THREE.Box3()): THREE.Box3 {
  outBox.makeEmpty();
  if (!root.visible || root.userData?.ignoreSpatialBounds === true) {
    return outBox;
  }
  root.updateWorldMatrix(true, true);
  const scratch = new THREE.Box3();

  const visit = (node: THREE.Object3D): void => {
    if (!node.visible || node.userData?.ignoreSpatialBounds === true) return;
    const maybeSplat = node as THREE.Object3D & {
      isInitialized?: boolean;
      getBoundingBox?: (centersOnly?: boolean) => THREE.Box3;
    };
    if (
      node.userData?.isSplatMesh === true &&
      maybeSplat.isInitialized === true &&
      typeof maybeSplat.getBoundingBox === "function"
    ) {
      const splatBox = maybeSplat.getBoundingBox(false);
      if (splatBox && !splatBox.isEmpty()) {
        scratch.copy(splatBox).applyMatrix4(node.matrixWorld);
        outBox.union(scratch);
      }
      return;
    }
    const mesh = node as THREE.Mesh & {
      isInstancedMesh?: boolean;
      boundingBox?: THREE.Box3 | null;
      computeBoundingBox?: () => void;
    };
    if (mesh.isMesh && mesh.geometry && !isIntangibleEffectMaterial(mesh.material)) {
      if (mesh.isInstancedMesh && typeof mesh.computeBoundingBox === "function") {
        if (mesh.boundingBox === null || mesh.boundingBox === undefined) {
          mesh.computeBoundingBox();
        }
        if (mesh.boundingBox && !mesh.boundingBox.isEmpty()) {
          scratch.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld);
          outBox.union(scratch);
        }
      } else {
        if (mesh.geometry.boundingBox === null) {
          mesh.geometry.computeBoundingBox();
        }
        if (mesh.geometry.boundingBox && !mesh.geometry.boundingBox.isEmpty()) {
          scratch.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
          outBox.union(scratch);
        }
      }
    }
    for (let i = 0; i < node.children.length; i++) {
      visit(node.children[i]);
    }
  };

  visit(root);
  return outBox;
}

/**
 * Project a world-space AABB into normalized `[0..1] x [0..1]` viewport bounds (`(0,0)` = top-left,
 * `(1,1)` = bottom-right) with exact 12-edge camera near-plane clipping in view space so boxes
 * extending behind the camera never sign-flip NDC coordinates.
 */
export function projectBoxToScreen(box: THREE.Box3, camera: THREE.Camera): SpatialScreenProjection {
  if (box.isEmpty()) {
    return {
      inFrustum: false,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      insideFraction: 0,
      viewportCoverage: 0,
      distance: 0,
    };
  }

  camera.updateMatrixWorld();
  const camWithProj = camera as THREE.PerspectiveCamera & { near?: number };
  const near = Math.max(1e-3, typeof camWithProj.near === "number" ? camWithProj.near : 0.1);

  const projScreenMatrix = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse
  );
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreenMatrix);
  const inFrustum = frustum.intersectsBox(box);

  const center = box.getCenter(new THREE.Vector3());
  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const distance = round2(camPos.distanceTo(center));

  const viewCorners: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) {
    const x = (i & 1) === 0 ? box.min.x : box.max.x;
    const y = (i & 2) === 0 ? box.min.y : box.max.y;
    const z = (i & 4) === 0 ? box.min.z : box.max.z;
    viewCorners.push(new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
  }

  // In Three.js camera view space, forward is -Z; points in front of the near plane satisfy z <= -near.
  const zClip = -near;
  const clippedPoints: THREE.Vector3[] = [];
  for (let i = 0; i < 8; i++) {
    if (viewCorners[i].z <= zClip) {
      clippedPoints.push(viewCorners[i]);
    }
  }
  for (const [ia, ib] of BOX_EDGES) {
    const a = viewCorners[ia];
    const b = viewCorners[ib];
    const aIn = a.z <= zClip;
    const bIn = b.z <= zClip;
    if (aIn !== bIn) {
      const denom = b.z - a.z;
      if (Math.abs(denom) > 1e-9) {
        const t = (zClip - a.z) / denom;
        clippedPoints.push(new THREE.Vector3().lerpVectors(a, b, t));
      }
    }
  }

  if (clippedPoints.length === 0) {
    return {
      inFrustum: false,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      insideFraction: 0,
      viewportCoverage: 0,
      distance,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ndc = new THREE.Vector3();

  for (const vp of clippedPoints) {
    ndc.copy(vp).applyMatrix4(camera.projectionMatrix);
    if (!Number.isFinite(ndc.x) || !Number.isFinite(ndc.y)) continue;
    const sx = (ndc.x + 1) * 0.5;
    const sy = (1 - ndc.y) * 0.5;
    if (sx < minX) minX = sx;
    if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy;
    if (sy > maxY) maxY = sy;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return {
      inFrustum: false,
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0,
      insideFraction: 0,
      viewportCoverage: 0,
      distance,
    };
  }

  const cx0 = Math.max(0, Math.min(1, minX));
  const cx1 = Math.max(0, Math.min(1, maxX));
  const cy0 = Math.max(0, Math.min(1, minY));
  const cy1 = Math.max(0, Math.min(1, maxY));

  const clampedArea = Math.max(0, cx1 - cx0) * Math.max(0, cy1 - cy0);
  const projArea = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
  const insideFraction =
    projArea > 1e-6 ? Math.max(0, Math.min(1, clampedArea / projArea)) : inFrustum ? 1 : 0;
  const effectiveInFrustum = inFrustum && clampedArea > 0;

  return {
    inFrustum: effectiveInFrustum,
    minX: round3(minX),
    minY: round3(minY),
    maxX: round3(maxX),
    maxY: round3(maxY),
    insideFraction: round3(effectiveInFrustum ? insideFraction : 0),
    viewportCoverage: round3(Math.max(0, Math.min(1, clampedArea))),
    distance,
  };
}

export function createEmptySpatialReport(): SpatialSceneReport {
  return {
    entityCount: 0,
    inFrustumCount: 0,
    floatingEntities: [],
    sunkenEntities: [],
    occludedFocusEntities: [],
    cameraSanity: {
      nearRadiusMeters: 0.15,
      clearanceMeters: 5,
      nearPlaneClear: true,
    },
    overlaps: [],
    entities: [],
    warnings: [],
  };
}

export interface SpatialSceneEntryInput {
  moduleId: string;
  object: THREE.Object3D;
  mountOrder?: number;
}

interface EvaluatedCandidate {
  name: string;
  moduleId: string;
  mountOrder: number;
  type: string;
  object: THREE.Object3D;
  box: THREE.Box3;
  size: THREE.Vector3;
  center: THREE.Vector3;
  volume: number;
  terrainCenterY: number;
  terrainMinY: number;
  terrainMaxY: number;
  terrainClearance: number;
  isAerialOrEnv: boolean;
  canActAsSupporter: boolean;
  isDiscreteOverlapCandidate: boolean;
  support: SpatialSupportKind;
  supportedBy?: string;
  sightlineClear?: boolean;
  occludedBy?: string;
  screen: SpatialScreenProjection;
}

function isDescendantOf(node: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
}

function computeCameraNearRadius(camera: THREE.Camera): number {
  const persp = camera as THREE.PerspectiveCamera;
  if (persp.isPerspectiveCamera) {
    const near = Math.max(0.02, Number.isFinite(persp.near) ? persp.near : 0.15);
    const fovRad = THREE.MathUtils.degToRad(Number.isFinite(persp.fov) ? persp.fov : 54);
    const aspect = Math.max(0.25, Math.min(4, Number.isFinite(persp.aspect) ? persp.aspect : 16 / 9));
    const tanHalf = Math.tan(fovRad * 0.5);
    return round3(near * Math.sqrt(1 + tanHalf * tanHalf * (1 + aspect * aspect)));
  }
  const ortho = camera as THREE.OrthographicCamera;
  const near = Math.max(0.02, Number.isFinite(ortho.near) ? ortho.near : 0.1);
  return round3(near);
}

function safeSampleTerrain(fn: (x: number, z: number) => number, x: number, z: number): number {
  try {
    const v = fn(x, z);
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/**
 * Zero-render CPU spatial, ground-contact, structural-support, overlap, and camera-frustum inspector
 * inspired by `vork ask` (`bounds`, `screen`, and contact clearance), adapted for Tornus's live 3D scene graph.
 */
export function inspectSpatialScene(params: {
  entries: SpatialSceneEntryInput[];
  camera: THREE.Camera;
  getTerrainHeight: (x: number, z: number) => number;
  options?: SpatialInspectOptions;
}): SpatialSceneReport {
  const { entries, camera, getTerrainHeight, options } = params;
  const maxEntities = Math.max(1, Math.min(120, options?.maxEntities ?? 24));
  const filterModuleId = options?.moduleId?.trim();
  const filterNames =
    options?.names && options.names.length > 0
      ? new Set(options.names.map((n) => n.trim()).filter(Boolean))
      : null;
  const focusNames =
    options?.focusNames && options.focusNames.length > 0
      ? new Set(options.focusNames.map((n) => n.trim()).filter(Boolean))
      : null;

  const candidates: EvaluatedCandidate[] = [];
  let unnamedSeq = 1;

  for (const item of entries) {
    const obj = item.object;
    if (!obj || !obj.visible) continue;
    const box = computeVisibleSolidBounds(obj);
    if (box.isEmpty()) continue;

    const size = box.getSize(new THREE.Vector3());
    if (
      !Number.isFinite(size.x) ||
      !Number.isFinite(size.y) ||
      !Number.isFinite(size.z) ||
      Math.max(size.x, size.y, size.z) > 25_000
    ) {
      continue;
    }

    const center = box.getCenter(new THREE.Vector3());
    const name = obj.name?.trim() || `${item.moduleId}_${obj.type.toLowerCase()}_${unnamedSeq++}`;

    const hCenter = safeSampleTerrain(getTerrainHeight, center.x, center.z);
    const h00 = safeSampleTerrain(getTerrainHeight, box.min.x, box.min.z);
    const h01 = safeSampleTerrain(getTerrainHeight, box.min.x, box.max.z);
    const h10 = safeSampleTerrain(getTerrainHeight, box.max.x, box.min.z);
    const h11 = safeSampleTerrain(getTerrainHeight, box.max.x, box.max.z);
    const terrainMinY = Math.min(hCenter, h00, h01, h10, h11);
    const terrainMaxY = Math.max(hCenter, h00, h01, h10, h11);
    const terrainClearance = box.min.y - hCenter;

    const maxDim = Math.max(size.x, size.y, size.z);
    const minDim = Math.min(size.x, size.y, size.z);
    const isGiantEnvelope = maxDim >= 80 || minDim >= 40;
    const isAerialOrEnv =
      Boolean(obj.userData?.allowFloating) ||
      isGiantEnvelope ||
      AERIAL_OR_ENV_NAME_RE.test(name);

    // Sky domes (giant in all 3 dimensions) and terrain/grass/water sheets must not count as elevated structural tables/pillars.
    const isSkyVolume = minDim >= 60;
    const canActAsSupporter = !isSkyVolume && !NON_SUPPORTER_ENV_NAME_RE.test(name);
    const volume = Math.max(0, size.x) * Math.max(0, size.y) * Math.max(0, size.z);
    const isDiscreteOverlapCandidate =
      !isAerialOrEnv &&
      Math.max(size.x, size.z) <= 14 &&
      size.y <= 18 &&
      volume >= 0.02;

    const screen = projectBoxToScreen(box, camera);

    candidates.push({
      name,
      moduleId: item.moduleId,
      mountOrder: item.mountOrder ?? 0,
      type: obj.type,
      object: obj,
      box,
      size,
      center,
      volume,
      terrainCenterY: hCenter,
      terrainMinY,
      terrainMaxY,
      terrainClearance,
      isAerialOrEnv,
      canActAsSupporter,
      isDiscreteOverlapCandidate,
      support: "ground",
      screen,
    });
  }

  const GROUND_TOLERANCE_M = 0.35;
  const SUPPORT_MARGIN_M = 0.25;

  // Pass 1: Classify ground contact vs. structural support vs. floating vs. sunken
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (c.isAerialOrEnv) {
      c.support = "aerial_or_env";
      continue;
    }

    const minY = c.box.min.y;
    const maxY = c.box.max.y;

    // 1a. Flush with terrain across flat or sloped footprint
    if (minY >= c.terrainMinY - GROUND_TOLERANCE_M && minY <= c.terrainMaxY + GROUND_TOLERANCE_M) {
      c.support = "ground";
      continue;
    }

    // 1b. Below terrain: distinguish rooted foundations/columns embedded slightly into uneven terrain from buried props
    if (minY < c.terrainMinY - GROUND_TOLERANCE_M) {
      const buriedDepth = c.terrainMinY - minY;
      const height = Math.max(1e-3, c.size.y);
      const isRootedStructure = height >= 2.2 && maxY > c.terrainMaxY + 0.5 && buriedDepth <= height * 0.45;
      c.support = isRootedStructure ? "ground" : "sunken";
      continue;
    }

    // 1c. Above terrain (`minY > terrainMaxY + 0.35`): look for a supporting solid structure underneath or enclosing it
    let bestSupporter: EvaluatedCandidate | null = null;
    let bestScore = Infinity;

    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      const sup = candidates[j];
      if (!sup.canActAsSupporter) continue;

      const xzOverlaps =
        c.box.min.x <= sup.box.max.x + SUPPORT_MARGIN_M &&
        c.box.max.x >= sup.box.min.x - SUPPORT_MARGIN_M &&
        c.box.min.z <= sup.box.max.z + SUPPORT_MARGIN_M &&
        c.box.max.z >= sup.box.min.z - SUPPORT_MARGIN_M;
      if (!xzOverlaps) continue;

      // Valid if resting on top of `sup` (`sup.max.y ≈ c.min.y`) OR mounted inside/against an architectural structure (`sup` spans across `c.min.y`)
      if (sup.box.min.y <= minY + SUPPORT_MARGIN_M && sup.box.max.y >= minY - SUPPORT_MARGIN_M) {
        const topGap = Math.abs(sup.box.max.y - minY);
        const score = topGap + sup.volume * 1e-5;
        if (score < bestScore) {
          bestScore = score;
          bestSupporter = sup;
        }
      }
    }

    if (bestSupporter) {
      c.support = "object";
      c.supportedBy = bestSupporter.name;
    } else {
      c.support = "floating";
    }
  }

  const matchesFilter = (c: EvaluatedCandidate): boolean => {
    if (filterModuleId && c.moduleId !== filterModuleId) return false;
    if (filterNames && !filterNames.has(c.name)) return false;
    return true;
  };

  // Pass 2: Pairwise discrete solid entity interpenetration check (>35% of smaller entity's volume, >0.15m on all 3 axes)
  const overlaps: SpatialOverlapDiagnostic[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (!a.isDiscreteOverlapCandidate) continue;
    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (!b.isDiscreteOverlapCandidate) continue;
      if (!matchesFilter(a) && !matchesFilter(b)) continue;
      if (a.supportedBy === b.name || b.supportedBy === a.name) continue;

      const ox = Math.min(a.box.max.x, b.box.max.x) - Math.max(a.box.min.x, b.box.min.x);
      const oy = Math.min(a.box.max.y, b.box.max.y) - Math.max(a.box.min.y, b.box.min.y);
      const oz = Math.min(a.box.max.z, b.box.max.z) - Math.max(a.box.min.z, b.box.min.z);
      if (ox <= 0.15 || oy <= 0.15 || oz <= 0.15) continue;

      const interVol = ox * oy * oz;
      const minVol = Math.min(a.volume, b.volume);
      if (minVol <= 1e-6) continue;
      const ratio = interVol / minVol;
      if (ratio > 0.35) {
        overlaps.push({
          entityA: a.name,
          moduleA: a.moduleId,
          entityB: b.name,
          moduleB: b.moduleId,
          overlapRatio: round3(Math.min(1, ratio)),
          overlapMeters: { x: round2(ox), y: round2(oy), z: round2(oz) },
        });
      }
    }
  }
  overlaps.sort((x, y) => y.overlapRatio - x.overlapRatio);
  const topOverlaps = overlaps.slice(0, 8);

  // Pass 3: Camera near-plane clearance & focal-entity sightline raycast audit
  camera.updateMatrixWorld();
  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const nearRadiusMeters = computeCameraNearRadius(camera);
  let minClearance = 5.0;
  let nearClipperName: string | undefined;

  const solidOccluderMeshes: Array<{ mesh: THREE.Mesh; candidateIdx: number; leafBox: THREE.Box3 }> = [];
  const scratchLeafBox = new THREE.Box3();

  for (let ci = 0; ci < candidates.length; ci++) {
    const c = candidates[ci];
    if (!c.canActAsSupporter || c.object.userData?.ignoreCameraClip === true) continue;
    if (isDescendantOf(c.object, camera)) continue;

    c.object.traverse((node) => {
      if (!node.visible || node.userData?.ignoreSpatialBounds === true || node.userData?.ignoreCameraClip === true) {
        return;
      }
      if (isDescendantOf(node, camera)) return;
      const mesh = node as THREE.Mesh & { isInstancedMesh?: boolean };
      if (!mesh.isMesh || mesh.isInstancedMesh || !mesh.geometry) return;
      if (isIntangibleEffectMaterial(mesh.material)) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (mats.some((m) => m && m.transparent && typeof m.opacity === "number" && m.opacity < 0.45)) return;

      if (mesh.geometry.boundingBox === null) {
        mesh.geometry.computeBoundingBox();
      }
      if (!mesh.geometry.boundingBox || mesh.geometry.boundingBox.isEmpty()) return;
      scratchLeafBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      const ls = scratchLeafBox.getSize(new THREE.Vector3());
      // Exclude oversized room/terrain shells (e.g. hollow courtyard floor slabs > 24m) from box-point clipping
      const isRoomShell = Math.max(ls.x, ls.z) > 22 && ls.y > 2.0;
      const leafCopy = scratchLeafBox.clone();
      solidOccluderMeshes.push({ mesh, candidateIdx: ci, leafBox: leafCopy });

      if (!isRoomShell) {
        // Ignore flat floor slabs directly beneath feet (`camPos.y - leafCopy.max.y > 0.35`)
        const d = leafCopy.distanceToPoint(camPos);
        if (d < minClearance) {
          minClearance = d;
          if (d < nearRadiusMeters) {
            nearClipperName = c.name;
          }
        }
      }
    });
  }

  const nearPlaneClear = minClearance >= nearRadiusMeters || !nearClipperName;
  const cameraSanity: SpatialCameraSanity = {
    nearRadiusMeters,
    clearanceMeters: round3(minClearance),
    nearPlaneClear,
    ...(nearPlaneClear || !nearClipperName ? {} : { nearPlaneClipper: nearClipperName }),
  };

  // Sightline occlusion check for explicit `focusNames` plus top visible non-base discrete entities within 90m
  const BASE_MODULES = new Set(["environment", "lighting"]);
  const sightRaycaster = new THREE.Raycaster();
  const rayDir = new THREE.Vector3();
  const focalPt = new THREE.Vector3();
  const occludedFocusEntities: string[] = [];

  const sightTargets = candidates.filter((c) => {
    if (isDescendantOf(c.object, camera)) return false;
    if (focusNames?.has(c.name)) return true;
    if (c.object.userData?.isFocalSubject === true) return true;
    return !c.isAerialOrEnv && !BASE_MODULES.has(c.moduleId) && c.screen.inFrustum && c.screen.distance <= 90;
  });

  for (const target of sightTargets.slice(0, 10)) {
    focalPt.set(target.center.x, target.box.min.y + target.size.y * 0.62, target.center.z);
    const distToFocal = camPos.distanceTo(focalPt);
    if (distToFocal <= nearRadiusMeters + 0.25) {
      target.sightlineClear = true;
      continue;
    }
    rayDir.subVectors(focalPt, camPos).normalize();
    const frontAllowance = Math.max(0.22, 0.55 * Math.hypot(target.size.x, target.size.z));
    const maxBlockerDist = Math.max(0.1, distToFocal - frontAllowance);
    sightRaycaster.set(camPos, rayDir);
    sightRaycaster.near = 0.05;
    sightRaycaster.far = maxBlockerDist;

    let closestHitDist = Infinity;
    let blockerName: string | undefined;

    for (const occ of solidOccluderMeshes) {
      const occCand = candidates[occ.candidateIdx];
      if (occCand === target) continue;
      if (isDescendantOf(occ.mesh, target.object) || isDescendantOf(target.object, occCand.object)) continue;
      if (!sightRaycaster.ray.intersectsBox(occ.leafBox)) continue;

      const hits = sightRaycaster.intersectObject(occ.mesh, false);
      if (hits.length > 0 && hits[0].distance < closestHitDist) {
        closestHitDist = hits[0].distance;
        blockerName = occCand.name;
      }
    }

    if (blockerName && closestHitDist < maxBlockerDist) {
      target.sightlineClear = false;
      target.occludedBy = blockerName;
      if (focusNames?.has(target.name) || target.object.userData?.isFocalSubject === true) {
        occludedFocusEntities.push(target.name);
      }
    } else {
      target.sightlineClear = true;
    }
  }

  const filtered = candidates.filter(matchesFilter);
  const floatingEntities = filtered.filter((c) => c.support === "floating").map((c) => c.name);
  const sunkenEntities = filtered.filter((c) => c.support === "sunken").map((c) => c.name);
  const inFrustumCount = filtered.filter((c) => c.screen.inFrustum).length;

  const warnings: string[] = [];
  if (!cameraSanity.nearPlaneClear && cameraSanity.nearPlaneClipper) {
    warnings.push(
      `Camera near-plane clips solid object "${cameraSanity.nearPlaneClipper}" (clearance=${cameraSanity.clearanceMeters}m < nearRadius=${cameraSanity.nearRadiusMeters}m)`
    );
  }
  for (const c of filtered) {
    if (c.sightlineClear === false && c.occludedBy && (focusNames?.has(c.name) || c.object.userData?.isFocalSubject === true)) {
      warnings.push(`Camera sightline to focal object "${c.name}" (${c.moduleId}) is occluded by "${c.occludedBy}"`);
    }
  }
  for (const c of filtered) {
    if (c.support === "floating") {
      warnings.push(
        `Floating object "${c.name}" (${c.moduleId}): min.y=${round2(c.box.min.y)}m is +${round2(
          c.box.min.y - c.terrainMaxY
        )}m above terrain (y=${round2(c.terrainMaxY)}m) with no supporting surface`
      );
    } else if (c.support === "sunken") {
      warnings.push(
        `Sunken object "${c.name}" (${c.moduleId}): min.y=${round2(c.box.min.y)}m sits ${round2(
          c.box.min.y - c.terrainMinY
        )}m below terrain (y=${round2(c.terrainMinY)}m)`
      );
    }
  }
  for (const ov of topOverlaps) {
    warnings.push(
      `Spatial overlap: "${ov.entityA}" (${ov.moduleA}) intersects "${ov.entityB}" (${ov.moduleB}) (${Math.round(
        ov.overlapRatio * 100
      )}% of smaller bounds)`
    );
  }

  // Prioritize anomalous entities (floating/sunken), then newer user modules over base starter environment, then closer to camera
  const ordered = [...filtered].sort((a, b) => {
    const aAnom = a.support === "floating" || a.support === "sunken" ? 1 : 0;
    const bAnom = b.support === "floating" || b.support === "sunken" ? 1 : 0;
    if (aAnom !== bAnom) return bAnom - aAnom;

    const aBase = BASE_MODULES.has(a.moduleId) ? 1 : 0;
    const bBase = BASE_MODULES.has(b.moduleId) ? 1 : 0;
    if (aBase !== bBase) return aBase - bBase;

    if (a.mountOrder !== b.mountOrder) return b.mountOrder - a.mountOrder;
    return a.screen.distance - b.screen.distance;
  });

  const entities: SpatialEntityDiagnostic[] = ordered.slice(0, maxEntities).map((c) => ({
    name: c.name,
    moduleId: c.moduleId,
    type: c.type,
    bounds: {
      min: { x: round2(c.box.min.x), y: round2(c.box.min.y), z: round2(c.box.min.z) },
      max: { x: round2(c.box.max.x), y: round2(c.box.max.y), z: round2(c.box.max.z) },
      size: { x: round2(c.size.x), y: round2(c.size.y), z: round2(c.size.z) },
      center: { x: round2(c.center.x), y: round2(c.center.y), z: round2(c.center.z) },
    },
    terrainY: round2(c.terrainCenterY),
    terrainClearance: round2(c.terrainClearance),
    support: c.support,
    ...(c.supportedBy ? { supportedBy: c.supportedBy } : {}),
    ...(c.sightlineClear !== undefined ? { sightlineClear: c.sightlineClear } : {}),
    ...(c.occludedBy ? { occludedBy: c.occludedBy } : {}),
    screen: c.screen,
  }));

  return {
    entityCount: filtered.length,
    inFrustumCount,
    floatingEntities,
    sunkenEntities,
    occludedFocusEntities,
    cameraSanity,
    overlaps: topOverlaps,
    entities,
    warnings: warnings.slice(0, 8),
  };
}
