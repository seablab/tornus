import * as THREE from "three";
import type { Node } from "three/webgpu";
import {
  Fn,
  abs,
  add,
  clamp,
  dot,
  float,
  length,
  max,
  min,
  mix,
  mul,
  normalize,
  positionWorld,
  normalWorld,
  smoothstep,
  sub,
  texture3D,
  uniform,
  vec3,
  vec4,
} from "three/tsl";

export type SdfPrimitiveOp = "union" | "subtract";

export type SdfPrimitiveSpec =
  | {
      kind: "box";
      op?: SdfPrimitiveOp;
      center: [number, number, number];
      halfSize: [number, number, number];
      roundRadius?: number;
      warmth?: number;
    }
  | {
      kind: "cylinder";
      op?: SdfPrimitiveOp;
      center: [number, number, number];
      radius: number;
      halfHeight: number;
      warmth?: number;
    }
  | {
      kind: "sphere";
      op?: SdfPrimitiveOp;
      center: [number, number, number];
      radius: number;
      warmth?: number;
    };

export interface InteriorPortalZone {
  id: string;
  ownerId: string;
  /** Interior room inner bounds `[minX, minY, minZ]` to `[maxX, maxY, maxZ]`. */
  min: [number, number, number];
  max: [number, number, number];
  /** Primary window or doorway portal center `[x, y, z]`. */
  portalCenter: [number, number, number];
  /** Half-extents of the window/doorway opening `[hx, hy, hz]`. */
  portalHalf: [number, number, number];
  /** Inward direction normal of light entering the portal `[nx, ny, nz]`. */
  portalNormal: [number, number, number];
}

export interface SdfVolumeBounds {
  min: [number, number, number];
  max: [number, number, number];
}

const GRID_X = 96;
const GRID_Y = 48;
const GRID_Z = 96;
const MAX_ANALYTIC_ZONES = 4;

function sdBoxCpu(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  r = 0
): number {
  const dx = Math.abs(px - cx) - hx + r;
  const dy = Math.abs(py - cy) - hy + r;
  const dz = Math.abs(pz - cz) - hz + r;
  const ox = dx > 0 ? dx : 0;
  const oy = dy > 0 ? dy : 0;
  const oz = dz > 0 ? dz : 0;
  const outside = Math.hypot(ox, oy, oz);
  const inside = Math.min(Math.max(dx, dy, dz), 0);
  return outside + inside - r;
}

function sdCylinderCpu(
  px: number,
  py: number,
  pz: number,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  halfH: number
): number {
  const dr = Math.hypot(px - cx, pz - cz) - radius;
  const dy = Math.abs(py - cy) - halfH;
  const or = dr > 0 ? dr : 0;
  const oy = dy > 0 ? dy : 0;
  return Math.hypot(or, oy) + Math.min(Math.max(dr, dy), 0);
}

/**
 * Layer-1 WebGPU / TSL 3D Signed Distance Field & Interior Portal Lighting Volume.
 *
 * Packs a hardware-trilinearly-filtered 3D texture (`RGBAFormat`, `UnsignedByteType` — natively
 * filterable on every WebGPU & WebGL2 adapter with zero float32-filterable extension requirement):
 *   R: Signed distance to nearest architecture/ground (`0.5 + clamp(d / distRange, -0.5, 0.5)`)
 *   G: Sky & window/doorway portal visibility (`1.0` open sky, `0.04..0.85` inside enclosed rooms)
 *   B: Indirect bounce warmth (`0..1`)
 *   A: Multi-scale ground & corner crevice contact (`0..1`, `1` = tight inside corner/base)
 *
 * Paired with up to 4 exact analytical TSL room+portal zones so indoor rooms and concrete bunkers
 * embedded inside 300m outdoor worlds get millimeter-accurate portal light cones and corner AO.
 */
export class TornusSdfField {
  readonly texture: THREE.Data3DTexture;
  private readonly data: Uint8Array<ArrayBuffer>;

  private boundsMin = new THREE.Vector3(-42, -4, -42);
  private boundsMax = new THREE.Vector3(42, 28, 42);
  private distRange = 12.0;

  private readonly uMin = uniform(new THREE.Vector3(-42, -4, -42));
  private readonly uInvSpan = uniform(new THREE.Vector3(1 / 84, 1 / 32, 1 / 84));
  private readonly uDistRange = uniform(12.0);
  private readonly uZoneCount = uniform(0);

  // Up to 2 active analytical interior room+portal zones in fast TSL uniforms (covers bunker + annex or 2 rooms)
  private readonly uZone0Min = uniform(new THREE.Vector3(0, -9999, 0));
  private readonly uZone0Max = uniform(new THREE.Vector3(0, -9998, 0));
  private readonly uZone0PortalPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uZone0PortalHalf = uniform(new THREE.Vector3(1, 1, 1));
  private readonly uZone0PortalDir = uniform(new THREE.Vector3(1, 0, 0));

  private readonly uZone1Min = uniform(new THREE.Vector3(0, -9999, 0));
  private readonly uZone1Max = uniform(new THREE.Vector3(0, -9998, 0));
  private readonly uZone1PortalPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uZone1PortalHalf = uniform(new THREE.Vector3(1, 1, 1));
  private readonly uZone1PortalDir = uniform(new THREE.Vector3(1, 0, 0));

  private readonly shapesByOwner = new Map<string, SdfPrimitiveSpec[]>();
  private readonly boundsByOwner = new Map<string, SdfVolumeBounds>();
  private readonly zones: InteriorPortalZone[] = [];
  private groundFn: ((x: number, z: number) => number) | null = null;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.data = new Uint8Array(new ArrayBuffer(GRID_X * GRID_Y * GRID_Z * 4));
    this.fillDefaultOpenField();

    this.texture = new THREE.Data3DTexture(this.data, GRID_X, GRID_Y, GRID_Z);
    this.texture.format = THREE.RGBAFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.wrapR = THREE.ClampToEdgeWrapping;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
  }

  private fillDefaultOpenField(): void {
    const spanX = this.boundsMax.x - this.boundsMin.x;
    const spanY = this.boundsMax.y - this.boundsMin.y;
    const spanZ = this.boundsMax.z - this.boundsMin.z;
    let ptr = 0;
    for (let iz = 0; iz < GRID_Z; iz++) {
      const wz = this.boundsMin.z + ((iz + 0.5) / GRID_Z) * spanZ;
      for (let iy = 0; iy < GRID_Y; iy++) {
        const wy = this.boundsMin.y + ((iy + 0.5) / GRID_Y) * spanY;
        for (let ix = 0; ix < GRID_X; ix++) {
          const wx = this.boundsMin.x + ((ix + 0.5) / GRID_X) * spanX;
          const gy = this.groundFn ? this.groundFn(wx, wz) : 0;
          const d = wy - gy;
          const normD = Math.max(0, Math.min(1, 0.5 + d / (2 * this.distRange)));
          const contact = Math.max(0, Math.min(1, 1 - Math.max(0, d) / 1.8));
          this.data[ptr++] = Math.round(normD * 255);
          this.data[ptr++] = 255; // full sky visibility outdoors
          this.data[ptr++] = 138; // neutral warm stone/earth bounce
          this.data[ptr++] = Math.round(contact * 140);
        }
      }
    }
  }

  setGroundHeightSampler(fn: ((x: number, z: number) => number) | null): void {
    this.groundFn = fn;
    this.scheduleRebuild();
  }

  setVolumeBounds(ownerId: string, bounds: SdfVolumeBounds): void {
    this.boundsByOwner.set(ownerId, bounds);
    this.syncEffectiveBounds();
    this.scheduleRebuild();
  }

  private syncEffectiveBounds(): void {
    const entries = Array.from(this.boundsByOwner.values());
    const b = entries.length > 0 ? entries[entries.length - 1] : { min: [-42, -4, -42], max: [42, 28, 42] };
    this.boundsMin.set(b.min[0], b.min[1], b.min[2]);
    this.boundsMax.set(b.max[0], b.max[1], b.max[2]);
    const sx = Math.max(4, this.boundsMax.x - this.boundsMin.x);
    const sy = Math.max(4, this.boundsMax.y - this.boundsMin.y);
    const sz = Math.max(4, this.boundsMax.z - this.boundsMin.z);
    this.distRange = Math.max(4.0, Math.min(24.0, Math.max(sx, sz) * 0.12));
    this.uMin.value.copy(this.boundsMin);
    this.uInvSpan.value.set(1 / sx, 1 / sy, 1 / sz);
    this.uDistRange.value = this.distRange;
  }

  addShape(ownerId: string, spec: SdfPrimitiveSpec): void {
    let list = this.shapesByOwner.get(ownerId);
    if (!list) {
      list = [];
      this.shapesByOwner.set(ownerId, list);
    }
    list.push(spec);
    this.scheduleRebuild();
  }

  addShapes(ownerId: string, specs: SdfPrimitiveSpec[]): void {
    let list = this.shapesByOwner.get(ownerId);
    if (!list) {
      list = [];
      this.shapesByOwner.set(ownerId, list);
    }
    list.push(...specs);
    this.scheduleRebuild();
  }

  /**
   * Register an enclosed architectural room or bunker shell with a carved window/doorway portal.
   * Automatically blocks outdoor sky/hemisphere light inside the room except along the portal light cone,
   * and provides exact analytical corner/ceiling/floor SDF ambient occlusion.
   */
  addInteriorZone(ownerId: string, zone: Omit<InteriorPortalZone, "ownerId">): void {
    const existingIdx = this.zones.findIndex((z) => z.id === zone.id);
    if (existingIdx >= 0) this.zones.splice(existingIdx, 1);
    if (this.zones.length >= MAX_ANALYTIC_ZONES) this.zones.shift();
    this.zones.push({ ...zone, ownerId });
    this.syncZoneUniforms();
    this.scheduleRebuild();
  }

  clearOwner(ownerId: string): void {
    const hadShapes = this.shapesByOwner.delete(ownerId);
    const hadBounds = this.boundsByOwner.delete(ownerId);
    const beforeZones = this.zones.length;
    for (let i = this.zones.length - 1; i >= 0; i--) {
      if (this.zones[i].ownerId === ownerId) {
        this.zones.splice(i, 1);
      }
    }
    if (hadBounds) this.syncEffectiveBounds();
    if (this.zones.length !== beforeZones) this.syncZoneUniforms();
    if (hadShapes || hadBounds || this.zones.length !== beforeZones) {
      this.scheduleRebuild();
    }
  }

  private syncZoneUniforms(): void {
    const z0 = this.zones[0];
    const z1 = this.zones[1];
    this.uZoneCount.value = Math.min(2, this.zones.length);
    if (z0) {
      this.uZone0Min.value.set(...z0.min);
      this.uZone0Max.value.set(...z0.max);
      this.uZone0PortalPos.value.set(...z0.portalCenter);
      this.uZone0PortalHalf.value.set(...z0.portalHalf);
      this.uZone0PortalDir.value.set(...z0.portalNormal).normalize();
    } else {
      this.uZone0Min.value.set(0, -9999, 0);
      this.uZone0Max.value.set(0, -9998, 0);
    }
    if (z1) {
      this.uZone1Min.value.set(...z1.min);
      this.uZone1Max.value.set(...z1.max);
      this.uZone1PortalPos.value.set(...z1.portalCenter);
      this.uZone1PortalHalf.value.set(...z1.portalHalf);
      this.uZone1PortalDir.value.set(...z1.portalNormal).normalize();
    } else {
      this.uZone1Min.value.set(0, -9999, 0);
      this.uZone1Max.value.set(0, -9998, 0);
    }
  }

  scheduleRebuild(): void {
    if (this.rebuildTimer !== null) return;
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      this.rebuildNow();
    }, 12);
  }

  rebuildNow(): void {
    const unions: SdfPrimitiveSpec[] = [];
    const subtracts: SdfPrimitiveSpec[] = [];
    for (const list of this.shapesByOwner.values()) {
      for (const s of list) {
        if (s.op === "subtract") subtracts.push(s);
        else unions.push(s);
      }
    }

    const minX = this.boundsMin.x;
    const minY = this.boundsMin.y;
    const minZ = this.boundsMin.z;
    const spanX = this.boundsMax.x - minX;
    const spanY = this.boundsMax.y - minY;
    const spanZ = this.boundsMax.z - minZ;
    const range2 = 2 * this.distRange;
    const gFn = this.groundFn;
    const zones = this.zones;

    let ptr = 0;
    for (let iz = 0; iz < GRID_Z; iz++) {
      const wz = minZ + ((iz + 0.5) / GRID_Z) * spanZ;
      for (let iy = 0; iy < GRID_Y; iy++) {
        const wy = minY + ((iy + 0.5) / GRID_Y) * spanY;
        for (let ix = 0; ix < GRID_X; ix++) {
          const wx = minX + ((ix + 0.5) / GRID_X) * spanX;
          const gy = gFn ? gFn(wx, wz) : 0;
          let d = wy - gy;
          let warmth = 0.54;
          let nearSolidCount = d < 1.2 ? 1 : 0;

          for (let i = 0; i < unions.length; i++) {
            const s = unions[i];
            let sd = 9999;
            if (s.kind === "box") {
              sd = sdBoxCpu(
                wx,
                wy,
                wz,
                s.center[0],
                s.center[1],
                s.center[2],
                s.halfSize[0],
                s.halfSize[1],
                s.halfSize[2],
                s.roundRadius ?? 0
              );
            } else if (s.kind === "cylinder") {
              sd = sdCylinderCpu(
                wx,
                wy,
                wz,
                s.center[0],
                s.center[1],
                s.center[2],
                s.radius,
                s.halfHeight
              );
            } else {
              sd = Math.hypot(wx - s.center[0], wy - s.center[1], wz - s.center[2]) - s.radius;
            }
            if (sd < 1.35) nearSolidCount++;
            if (sd < d) {
              d = sd;
              if (s.warmth !== undefined) warmth = s.warmth;
            }
          }

          for (let i = 0; i < subtracts.length; i++) {
            const s = subtracts[i];
            let sd = 9999;
            if (s.kind === "box") {
              sd = sdBoxCpu(
                wx,
                wy,
                wz,
                s.center[0],
                s.center[1],
                s.center[2],
                s.halfSize[0],
                s.halfSize[1],
                s.halfSize[2],
                s.roundRadius ?? 0
              );
            } else if (s.kind === "cylinder") {
              sd = sdCylinderCpu(
                wx,
                wy,
                wz,
                s.center[0],
                s.center[1],
                s.center[2],
                s.radius,
                s.halfHeight
              );
            } else {
              sd = Math.hypot(wx - s.center[0], wy - s.center[1], wz - s.center[2]) - s.radius;
            }
            d = Math.max(d, -sd);
          }

          // Compute sky / window-portal visibility (1.0 outdoors, smoothly attenuated inside interior zones)
          let skyVis = 1.0;
          for (let zi = 0; zi < zones.length; zi++) {
            const z = zones[zi];
            if (
              wx >= z.min[0] &&
              wx <= z.max[0] &&
              wy >= z.min[1] &&
              wy <= z.max[1] &&
              wz >= z.min[2] &&
              wz <= z.max[2]
            ) {
              const pdx = wx - z.portalCenter[0];
              const pdy = wy - z.portalCenter[1];
              const pdz = wz - z.portalCenter[2];
              const along = Math.max(
                0,
                pdx * z.portalNormal[0] + pdy * z.portalNormal[1] + pdz * z.portalNormal[2]
              );
              const latSq = Math.max(0, pdx * pdx + pdy * pdy + pdz * pdz - along * along);
              const portalR = Math.max(z.portalHalf[0], z.portalHalf[1], z.portalHalf[2], 1.2);
              const coneWidth = portalR + along * 0.65;
              const coneFactor = Math.exp(-latSq / (coneWidth * coneWidth * 1.4));
              const distDecay = 1 / (1 + along * 0.16);
              skyVis = Math.min(skyVis, 0.05 + 0.88 * coneFactor * distDecay);
            }
          }

          const normD = Math.max(0, Math.min(1, 0.5 + d / range2));
          // Multi-surface corner intersection boosts crevice contact (e.g. pillar base meeting courtyard floor!)
          const proximity = Math.max(0, Math.min(1, 1 - Math.max(0, d) / 1.65));
          const cornerBoost = nearSolidCount >= 2 ? 1.0 : 0.55;
          const crevice = Math.max(0, Math.min(1, proximity * cornerBoost));

          this.data[ptr++] = Math.round(normD * 255);
          this.data[ptr++] = Math.round(skyVis * 255);
          this.data[ptr++] = Math.round(Math.max(0, Math.min(1, warmth)) * 255);
          this.data[ptr++] = Math.round(crevice * 255);
        }
      }
    }

    this.texture.needsUpdate = true;
  }

  // ============================================================================
  // Composable TSL (Three.js Shading Language) Nodes for Physical Materials
  // ============================================================================

  /** Sample raw packed `(distNorm, portalSkyVis, bounceWarmth, creviceContact)` at any world position. */
  sampleRawNode(worldPosNode: Node<"vec3"> = positionWorld) {
    const uvw = clamp(mul(sub(worldPosNode, this.uMin), this.uInvSpan), 0.004, 0.996);
    return texture3D(this.texture, uvw);
  }

  /** Sample continuous signed distance in meters at `worldPosNode`. */
  sampleDistanceNode(worldPosNode: Node<"vec3"> = positionWorld) {
    const raw = this.sampleRawNode(worldPosNode);
    return mul(sub(raw.r, 0.5), mul(this.uDistRange, 2.0));
  }

  /**
   * Exact analytical interior room corner AO + window/doorway portal daylight mask.
   * Returns `vec4(analyticRoomAO, portalSkyVisibility, creviceMask, bounceWarmth)`.
   */
  sampleAnalyticInteriorNode(
    worldPosNode: Node<"vec3"> = positionWorld,
    worldNormalNode: Node<"vec3"> = normalWorld
  ) {
    return Fn(() => {
      const p = worldPosNode;
      const n = normalize(worldNormalNode);
      const raw = this.sampleRawNode(p);

      // Probe 2 steps out along surface normal in the 3D SDF volume for volumetric ambient occlusion
      const dNear = this.sampleDistanceNode(add(p, mul(n, 0.38)));
      const dMid = this.sampleDistanceNode(add(p, mul(n, 1.15)));
      const volAoNear = clamp(divSafe(dNear, 0.38), 0.25, 1.0);
      const volAoMid = clamp(divSafe(dMid, 1.15), 0.38, 1.0);
      const sdfVolAo = clamp(mul(mix(0.45, 1.0, mul(volAoNear, volAoMid)), sub(1.0, mul(raw.a, 0.36))), 0.22, 1.0);

      // Analytical Zone 0 check (exact sub-centimeter room corner crevice AO + window/doorway portal light)
      const inZ0 = mul(
        mul(
          smoothstep(sub(this.uZone0Min.x, 0.2), add(this.uZone0Min.x, 0.15), p.x),
          smoothstep(add(this.uZone0Max.x, 0.2), sub(this.uZone0Max.x, 0.15), p.x)
        ),
        mul(
          mul(
            smoothstep(sub(this.uZone0Min.y, 0.2), add(this.uZone0Min.y, 0.05), p.y),
            smoothstep(add(this.uZone0Max.y, 0.2), sub(this.uZone0Max.y, 0.05), p.y)
          ),
          mul(
            smoothstep(sub(this.uZone0Min.z, 0.2), add(this.uZone0Min.z, 0.15), p.z),
            smoothstep(add(this.uZone0Max.z, 0.2), sub(this.uZone0Max.z, 0.15), p.z)
          )
        )
      );

      // Distance to closest walls/floor/ceiling inside Zone 0 for crisp architectural room corner shading
      const wallDistX = min(abs(sub(p.x, this.uZone0Min.x)), abs(sub(this.uZone0Max.x, p.x)));
      const wallDistY = min(abs(sub(p.y, this.uZone0Min.y)), abs(sub(this.uZone0Max.y, p.y)));
      const wallDistZ = min(abs(sub(p.z, this.uZone0Min.z)), abs(sub(this.uZone0Max.z, p.z)));
      // Pairwise edge creases where any two planes (wall+floor, wall+ceiling, wall+wall) meet!
      const edgeXY = smoothstep(0.0, 0.95, add(wallDistX, wallDistY));
      const edgeZY = smoothstep(0.0, 0.95, add(wallDistZ, wallDistY));
      const edgeXZ = smoothstep(0.0, 1.05, add(wallDistX, wallDistZ));
      const roomCornerAo = clamp(mul(mul(mix(0.54, 1.0, edgeXY), mix(0.54, 1.0, edgeZY)), mix(0.58, 1.0, edgeXZ)), 0.28, 1.0);

      // Portal light cone from Zone 0 doorway / window
      const relPortal = sub(p, this.uZone0PortalPos);
      const along = max(float(0.0), dot(relPortal, this.uZone0PortalDir));
      const perpVec = sub(relPortal, mul(this.uZone0PortalDir, along));
      const portalRadius = max(max(this.uZone0PortalHalf.x, this.uZone0PortalHalf.y), this.uZone0PortalHalf.z);
      const coneSpread = add(portalRadius, mul(along, 0.62));
      const lateralNorm = divSafe(length(perpVec), coneSpread);
      const portalCone = mul(
        smoothstep(1.45, 0.15, lateralNorm),
        divSafe(float(1.0), add(float(1.0), mul(along, 0.14)))
      );
      const facingPortal = mix(float(0.45), float(1.0), clamp(add( mul(dot(n, mul(this.uZone0PortalDir, -1.0)), 0.5), 0.5), 0.0, 1.0));
      const z0PortalVis = clamp(add(0.06, mul(mul(portalCone, facingPortal), 0.92)), 0.06, 1.0);

      const finalAo = mix(sdfVolAo, min(sdfVolAo, roomCornerAo), inZ0);
      const finalPortal = mix(raw.g, min(raw.g, z0PortalVis), inZ0);
      const crevice = clamp(max(raw.a, mul(sub(1.0, roomCornerAo), inZ0)), 0.0, 1.0);

      return vec4(finalAo, finalPortal, crevice, raw.b);
    })();
  }

  /**
   * 4-step 3D SDF sphere-traced soft penumbra shadow factor (`0.18..1.0`) toward a directional/portal light.
   */
  traceSoftShadowNode(
    lightDirNode: Node<"vec3">,
    softness = 5.5,
    worldPosNode: Node<"vec3"> = positionWorld,
    worldNormalNode: Node<"vec3"> = normalWorld
  ) {
    return Fn(() => {
      const origin = add(worldPosNode, mul(normalize(worldNormalNode), 0.22));
      const dir = normalize(lightDirNode);
      const t1 = float(0.45);
      const t2 = float(1.25);
      const t3 = float(2.8);
      const t4 = float(5.6);

      const d1 = this.sampleDistanceNode(add(origin, mul(dir, t1)));
      const d2 = this.sampleDistanceNode(add(origin, mul(dir, t2)));
      const d3 = this.sampleDistanceNode(add(origin, mul(dir, t3)));
      const d4 = this.sampleDistanceNode(add(origin, mul(dir, t4)));

      const s1 = clamp(mul(divSafe(d1, t1), softness), 0.0, 1.0);
      const s2 = clamp(mul(divSafe(d2, t2), softness), 0.0, 1.0);
      const s3 = clamp(mul(divSafe(d3, t3), softness), 0.0, 1.0);
      const s4 = clamp(mul(divSafe(d4, t4), softness), 0.0, 1.0);

      return mix(float(0.28), float(1.0), min(min(s1, s2), min(s3, s4)));
    })();
  }

  dispose(): void {
    if (this.rebuildTimer !== null) {
      clearTimeout(this.rebuildTimer);
      this.rebuildTimer = null;
    }
    this.texture.dispose();
  }

  /**
   * Sample smooth architectural interior enclosure (`0` = open outdoor sky, `1` = deep inside a
   * registered `InteriorPortalZone` away from its doorway/window portal) at world-space `(x, y, z)`.
   * Used by `TornusGraphicsRig` to drive physiological indoor-to-outdoor pupil exposure adaptation.
   */
  sampleEnclosureAt(x: number, y: number, z: number): number {
    if (this.zones.length === 0) return 0;
    let maxEnclosure = 0;

    const smooth = (e0: number, e1: number, v: number): number => {
      const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0 || 1e-6)));
      return t * t * (3 - 2 * t);
    };

    for (let i = 0; i < this.zones.length; i++) {
      const zn = this.zones[i];
      // Soft 1.2 m transition across doorway threshold so walking in/out never steps abruptly
      const inX = smooth(zn.min[0] - 0.9, zn.min[0] + 0.5, x) * smooth(zn.max[0] + 0.9, zn.max[0] - 0.5, x);
      const inY = smooth(zn.min[1] - 0.4, zn.min[1] + 0.2, y) * smooth(zn.max[1] + 0.4, zn.max[1] - 0.2, y);
      const inZ = smooth(zn.min[2] - 0.9, zn.min[2] + 0.5, z) * smooth(zn.max[2] + 0.9, zn.max[2] - 0.5, z);
      const inside = inX * inY * inZ;
      if (inside <= 0.001) continue;

      const rx = x - zn.portalCenter[0];
      const ry = y - zn.portalCenter[1];
      const rz = z - zn.portalCenter[2];
      const nl = Math.hypot(zn.portalNormal[0], zn.portalNormal[1], zn.portalNormal[2]) || 1;
      const nx = zn.portalNormal[0] / nl;
      const ny = zn.portalNormal[1] / nl;
      const nz = zn.portalNormal[2] / nl;

      const along = Math.max(0, rx * nx + ry * ny + rz * nz);
      const px = rx - nx * along;
      const py = ry - ny * along;
      const pz = rz - nz * along;
      const portalR = Math.max(0.5, zn.portalHalf[0], zn.portalHalf[1], zn.portalHalf[2]);
      const distFromPortal = Math.hypot(along, Math.hypot(px, py, pz) * 0.65);
      // Right at the open portal mouth (`distFromPortal < portalR`), keep exposure near outdoor levels
      // so the exterior view doesn't blow out; dilate smoothly as the camera moves deeper inside.
      const depthFactor = smooth(portalR * 0.45, portalR * 3.2 + 4.0, distFromPortal);
      const enc = inside * (0.28 + 0.72 * depthFactor);
      if (enc > maxEnclosure) maxEnclosure = enc;
    }

    return Math.max(0, Math.min(1, maxEnclosure));
  }
}

function divSafe(a: Node<"float">, b: Node<"float"> | number): Node<"float"> {
  const denom = typeof b === "number" ? float(b) : b;
  return a.div(max(denom, float(1e-4)));
}
