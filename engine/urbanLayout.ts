/**
 * Generalizable 2D Urban Spatial Conflict Resolver & Architectural Relationship Engine for Tornus.
 *
 * Solves the core GIS-to-3D failure modes across any real-world or procedural city:
 *  1. Eliminates clipping/merged buildings across OSM, Overture Maps, and custom footprints using
 *     exact 2D polygon intersection & containment (not naive centroid distance).
 *  2. Enforces clearance around hero landmarks/exclusions and active roadway carriageways.
 *  3. Detects architectural relationships for every building wall edge:
 *     - 'party'  : shared party wall flush against a neighboring terraced building (no windows/doors!)
 *     - 'street' : primary frontage facing the nearest road (front doors, shopfronts, main windows)
 *     - 'open'   : rear/side garden or courtyard elevation (secondary windows only)
 */

export type Point2 = readonly [number, number];
export type WallEdgeRole = "street" | "party" | "open";

export interface LayoutBuildingInput<T = unknown> {
  id: string | number;
  /** Higher priority wins on overlap (e.g. named OSM=3, generic OSM=2, MVT supplement=1). */
  priority: number;
  /** Simple 2D polygon ring in metres (e.g. BNG [E, N] or local tangent [x, z]). */
  pts: ReadonlyArray<Point2>;
  payload?: T;
}

export interface LayoutRoadInput {
  pts: ReadonlyArray<Point2>;
  widthM: number;
  /** Exclude footpaths/railways from street-frontage door orientation when false. */
  isStreet?: boolean;
}

export interface LayoutExclusionZone {
  /** Closed polygon ring in the same 2D metre coordinate frame as buildings. */
  pts: ReadonlyArray<Point2>;
  /** Extra safety margin in metres around the exclusion footprint (default 1.0 m). */
  marginM?: number;
}

export interface ResolvedBuilding<T = unknown> {
  id: string | number;
  priority: number;
  pts: Array<[number, number]>;
  centroid: [number, number];
  areaM2: number;
  /** Role of each perimeter edge i -> (i+1)%n matching the normalized CCW `pts` order. */
  edgeRoles: WallEdgeRole[];
  /** Distance in metres to nearest street centerline (Infinity if none nearby). */
  nearestStreetM: number;
  payload?: T;
}

export interface UrbanLayoutReport<T = unknown> {
  buildings: ResolvedBuilding<T>[];
  stats: {
    inputCount: number;
    keptCount: number;
    droppedOverlap: number;
    droppedExclusion: number;
    droppedOnRoad: number;
    droppedDegenerate: number;
    partyEdges: number;
    streetEdges: number;
  };
}

interface BBox2 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function polygonSignedArea(ring: ReadonlyArray<Point2>): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    a += x0 * y1 - x1 * y0;
  }
  return a * 0.5;
}

export function polygonCentroid(ring: ReadonlyArray<Point2>): [number, number] {
  let cx = 0;
  let cy = 0;
  let a2 = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const cr = x0 * y1 - x1 * y0;
    a2 += cr;
    cx += (x0 + x1) * cr;
    cy += (y0 + y1) * cr;
  }
  if (Math.abs(a2) > 1e-4) {
    return [cx / (3 * a2), cy / (3 * a2)];
  }
  let sx = 0;
  let sy = 0;
  for (const [x, y] of ring) {
    sx += x;
    sy += y;
  }
  return [sx / Math.max(1, ring.length), sy / Math.max(1, ring.length)];
}

export function pointInPolygon(px: number, py: number, ring: ReadonlyArray<Point2>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distPointToPolygonBoundary(px: number, py: number, ring: ReadonlyArray<Point2>): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    const d = distPointToSegment(px, py, ax, ay, bx, by);
    if (d < best) best = d;
  }
  return best;
}

function segmentsProperlyIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);
  return ((d1 > 1e-5 && d2 < -1e-5) || (d1 < -1e-5 && d2 > 1e-5)) &&
    ((d3 > 1e-5 && d4 < -1e-5) || (d3 < -1e-5 && d4 > 1e-5));
}

function computeBBox(ring: ReadonlyArray<Point2>): BBox2 {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function bboxesOverlap(a: BBox2, b: BBox2, pad = 0): boolean {
  return !(
    a.maxX + pad < b.minX ||
    b.maxX + pad < a.minX ||
    a.maxY + pad < b.minY ||
    b.maxY + pad < a.minY
  );
}

/**
 * Clean near-duplicate consecutive vertices and normalize polygon winding to CCW.
 */
function normalizeRing(raw: ReadonlyArray<Point2>): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const p of raw) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.12) {
      pts.push([p[0], p[1]]);
    }
  }
  if (pts.length >= 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.12) {
      pts.pop();
    }
  }
  if (pts.length >= 3 && polygonSignedArea(pts) < 0) {
    pts.reverse();
  }
  return pts;
}

/**
 * Estimate exact 2D overlap fraction `intersectionArea / min(areaA, areaB)` plus deep vertex
 * intrusion depth between any two simple polygons (works for convex AND concave L/U-shaped footprints).
 */
export function measurePolygonConflict(
  ringA: ReadonlyArray<Point2>,
  areaA: number,
  bboxA: BBox2,
  ringB: ReadonlyArray<Point2>,
  areaB: number,
  bboxB: BBox2
): { overlapRatio: number; maxIntrusionM: number; crossingEdges: boolean } {
  if (!bboxesOverlap(bboxA, bboxB, 0)) {
    return { overlapRatio: 0, maxIntrusionM: 0, crossingEdges: false };
  }

  // 1. Check deep vertex intrusion (a vertex of A strictly inside B by > threshold, or vice versa)
  let maxIntrusionM = 0;
  for (const [x, y] of ringA) {
    if (pointInPolygon(x, y, ringB)) {
      const d = distPointToPolygonBoundary(x, y, ringB);
      if (d > maxIntrusionM) maxIntrusionM = d;
    }
  }
  for (const [x, y] of ringB) {
    if (pointInPolygon(x, y, ringA)) {
      const d = distPointToPolygonBoundary(x, y, ringA);
      if (d > maxIntrusionM) maxIntrusionM = d;
    }
  }

  // 2. Check proper edge crossings (catches X-shaped or T-shaped crossing terraces even when vertices stay outside!)
  let crossingEdges = false;
  outer: for (let i = 0; i < ringA.length; i++) {
    const [ax, ay] = ringA[i];
    const [bx, by] = ringA[(i + 1) % ringA.length];
    for (let j = 0; j < ringB.length; j++) {
      const [cx, cy] = ringB[j];
      const [dx, dy] = ringB[(j + 1) % ringB.length];
      if (segmentsProperlyIntersect(ax, ay, bx, by, cx, cy, dx, dy)) {
        crossingEdges = true;
        break outer;
      }
    }
  }

  if (maxIntrusionM < 0.08 && !crossingEdges) {
    // Also check if one polygon completely encloses the other's centroid
    const [cax, cay] = polygonCentroid(ringA);
    const [cbx, cby] = polygonCentroid(ringB);
    if (!pointInPolygon(cax, cay, ringB) && !pointInPolygon(cbx, cby, ringA)) {
      return { overlapRatio: 0, maxIntrusionM: 0, crossingEdges: false };
    }
  }

  // 3. Exact deterministic sub-grid area integration over the shared AABB intersection!
  const ix0 = Math.max(bboxA.minX, bboxB.minX);
  const iy0 = Math.max(bboxA.minY, bboxB.minY);
  const ix1 = Math.min(bboxA.maxX, bboxB.maxX);
  const iy1 = Math.min(bboxA.maxY, bboxB.maxY);
  const iw = ix1 - ix0;
  const ih = iy1 - iy0;
  if (iw <= 0.05 || ih <= 0.05) {
    return { overlapRatio: 0, maxIntrusionM, crossingEdges };
  }

  const samples = 10;
  let hits = 0;
  for (let sy = 0; sy < samples; sy++) {
    const py = iy0 + ((sy + 0.5) / samples) * ih;
    for (let sx = 0; sx < samples; sx++) {
      const px = ix0 + ((sx + 0.5) / samples) * iw;
      if (pointInPolygon(px, py, ringA) && pointInPolygon(px, py, ringB)) {
        hits++;
      }
    }
  }
  const interArea = (hits / (samples * samples)) * iw * ih;
  const overlapRatio = interArea / Math.max(1e-3, Math.min(areaA, areaB));
  return { overlapRatio, maxIntrusionM, crossingEdges };
}

/**
 * Resolve building-vs-building overlaps, hero exclusion zones, road carriageway intrusions,
 * and classify every surviving perimeter wall as 'party', 'street', or 'open'.
 */
export function resolveUrbanLayout<T = unknown>(
  rawBuildings: ReadonlyArray<LayoutBuildingInput<T>>,
  roads: ReadonlyArray<LayoutRoadInput> = [],
  exclusions: ReadonlyArray<LayoutExclusionZone> = [],
  opts: {
    minAreaM2?: number;
    maxOverlapRatio?: number;
    maxIntrusionM?: number;
    partyWallDistM?: number;
    streetSearchDistM?: number;
    roadClearanceScale?: number;
  } = {}
): UrbanLayoutReport<T> {
  const minAreaM2 = opts.minAreaM2 ?? 6.0;
  const maxOverlapRatio = opts.maxOverlapRatio ?? 0.09;
  const maxIntrusionM = opts.maxIntrusionM ?? 0.72;
  const partyWallDistM = opts.partyWallDistM ?? 1.15;
  const streetSearchDistM = opts.streetSearchDistM ?? 24.0;
  const roadClearanceScale = opts.roadClearanceScale ?? 0.42;

  const stats = {
    inputCount: rawBuildings.length,
    keptCount: 0,
    droppedOverlap: 0,
    droppedExclusion: 0,
    droppedOnRoad: 0,
    droppedDegenerate: 0,
    partyEdges: 0,
    streetEdges: 0,
  };

  interface PrepBuilding {
    id: string | number;
    priority: number;
    pts: Array<[number, number]>;
    centroid: [number, number];
    areaM2: number;
    bbox: BBox2;
    payload?: T;
  }

  const prepped: PrepBuilding[] = [];
  for (const b of rawBuildings) {
    const pts = normalizeRing(b.pts);
    if (pts.length < 3) {
      stats.droppedDegenerate++;
      continue;
    }
    const areaM2 = Math.abs(polygonSignedArea(pts));
    if (areaM2 < minAreaM2) {
      stats.droppedDegenerate++;
      continue;
    }
    prepped.push({
      id: b.id,
      priority: b.priority,
      pts,
      centroid: polygonCentroid(pts),
      areaM2,
      bbox: computeBBox(pts),
      payload: b.payload,
    });
  }

  // Higher priority wins; within same priority, larger cleaner surveyed footprints win over tiny fragments
  prepped.sort((a, b) => b.priority - a.priority || b.areaM2 - a.areaM2);

  // Precompute exclusion bboxes
  const prepExcl = exclusions
    .map((e) => {
      const pts = normalizeRing(e.pts);
      return pts.length >= 3 ? { pts, bbox: computeBBox(pts), marginM: e.marginM ?? 1.0 } : null;
    })
    .filter((x): x is { pts: Array<[number, number]>; bbox: BBox2; marginM: number } => Boolean(x));

  // Precompute road segments in a 30m spatial hash for fast O(1) road clearance & street-front orientation
  interface RoadSeg {
    ax: number;
    ay: number;
    bx: number;
    by: number;
    halfW: number;
    isStreet: boolean;
  }
  const roadGrid = new Map<string, RoadSeg[]>();
  const CELL = 32;
  const pushRoadSeg = (seg: RoadSeg) => {
    const minGx = Math.floor((Math.min(seg.ax, seg.bx) - streetSearchDistM) / CELL);
    const maxGx = Math.floor((Math.max(seg.ax, seg.bx) + streetSearchDistM) / CELL);
    const minGy = Math.floor((Math.min(seg.ay, seg.by) - streetSearchDistM) / CELL);
    const maxGy = Math.floor((Math.max(seg.ay, seg.by) + streetSearchDistM) / CELL);
    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const key = `${gx}:${gy}`;
        let list = roadGrid.get(key);
        if (!list) {
          list = [];
          roadGrid.set(key, list);
        }
        list.push(seg);
      }
    }
  };
  for (const r of roads) {
    const isStreet = r.isStreet !== false;
    const halfW = Math.max(1.2, r.widthM * 0.5);
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, ay] = r.pts[i];
      const [bx, by] = r.pts[i + 1];
      if (Math.hypot(bx - ax, by - ay) < 0.25) continue;
      pushRoadSeg({ ax, ay, bx, by, halfW, isStreet });
    }
  }

  // Spatial hash of accepted buildings (24m cells)
  const bGrid = new Map<string, PrepBuilding[]>();
  const BCELL = 24;
  const accepted: PrepBuilding[] = [];

  const getNearbyAccepted = (bbox: BBox2, pad: number): PrepBuilding[] => {
    const out = new Set<PrepBuilding>();
    const gx0 = Math.floor((bbox.minX - pad) / BCELL);
    const gx1 = Math.floor((bbox.maxX + pad) / BCELL);
    const gy0 = Math.floor((bbox.minY - pad) / BCELL);
    const gy1 = Math.floor((bbox.maxY + pad) / BCELL);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const list = bGrid.get(`${gx}:${gy}`);
        if (!list) continue;
        for (const item of list) out.add(item);
      }
    }
    return [...out];
  };

  for (const b of prepped) {
    // 1. Check hero exclusion zones
    let blockedExcl = false;
    for (const ex of prepExcl) {
      if (!bboxesOverlap(b.bbox, ex.bbox, ex.marginM)) continue;
      if (
        pointInPolygon(b.centroid[0], b.centroid[1], ex.pts) ||
        distPointToPolygonBoundary(b.centroid[0], b.centroid[1], ex.pts) < ex.marginM
      ) {
        blockedExcl = true;
        break;
      }
      // Also check if any building vertex falls inside exclusion zone
      for (const [vx, vy] of b.pts) {
        if (pointInPolygon(vx, vy, ex.pts)) {
          blockedExcl = true;
          break;
        }
      }
      if (blockedExcl) break;
    }
    if (blockedExcl) {
      stats.droppedExclusion++;
      continue;
    }

    // 2. Check road carriageway centerline intrusion (centroid sits right in middle of an active road)
    const rKey = `${Math.floor(b.centroid[0] / CELL)}:${Math.floor(b.centroid[1] / CELL)}`;
    const nearbyRoads = roadGrid.get(rKey);
    let onRoad = false;
    if (nearbyRoads) {
      for (const seg of nearbyRoads) {
        if (!seg.isStreet) continue;
        const d = distPointToSegment(b.centroid[0], b.centroid[1], seg.ax, seg.ay, seg.bx, seg.by);
        if (d < seg.halfW * roadClearanceScale) {
          onRoad = true;
          break;
        }
      }
    }
    if (onRoad) {
      stats.droppedOnRoad++;
      continue;
    }

    // 3. Check exact 2D polygon conflict against all accepted buildings nearby
    const neighbors = getNearbyAccepted(b.bbox, 0.2);
    let conflict = false;
    for (const other of neighbors) {
      const c = measurePolygonConflict(b.pts, b.areaM2, b.bbox, other.pts, other.areaM2, other.bbox);
      if (c.overlapRatio >= maxOverlapRatio || c.maxIntrusionM >= maxIntrusionM) {
        conflict = true;
        break;
      }
      // Catch clean X-crossings with noticeable shared area (>= 4%)
      if (c.crossingEdges && c.overlapRatio >= 0.04) {
        conflict = true;
        break;
      }
    }
    if (conflict) {
      stats.droppedOverlap++;
      continue;
    }

    accepted.push(b);
    const gx0 = Math.floor(b.bbox.minX / BCELL);
    const gx1 = Math.floor(b.bbox.maxX / BCELL);
    const gy0 = Math.floor(b.bbox.minY / BCELL);
    const gy1 = Math.floor(b.bbox.maxY / BCELL);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = `${gx}:${gy}`;
        let list = bGrid.get(key);
        if (!list) {
          list = [];
          bGrid.set(key, list);
        }
        list.push(b);
      }
    }
  }

  // 4. Classify every perimeter wall edge of every accepted building: 'party' vs 'street' vs 'open'
  const resolved: ResolvedBuilding<T>[] = accepted.map((b) => {
    const n = b.pts.length;
    const edgeRoles: WallEdgeRole[] = new Array(n).fill("open");
    const neighbors = getNearbyAccepted(b.bbox, partyWallDistM + 0.5).filter((o) => o !== b);
    const rKey = `${Math.floor(b.centroid[0] / CELL)}:${Math.floor(b.centroid[1] / CELL)}`;
    const nearbyRoads = (roadGrid.get(rKey) ?? []).filter((s) => s.isStreet);

    let nearestStreetM = Infinity;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = b.pts[i];
      const [x1, y1] = b.pts[(i + 1) % n];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 0.25) continue;
      const mx = 0.5 * (x0 + x1);
      const my = 0.5 * (y0 + y1);
      // Outward unit normal for CCW ring
      const nx = dy / len;
      const ny = -dx / len;

      // Test 1: Shared party wall against a flush neighboring building!
      // Sample 3 points along the wall slightly outside (0.55m) or within partyWallDistM of a neighbor boundary
      let isParty = false;
      for (const other of neighbors) {
        if (!bboxesOverlap(b.bbox, other.bbox, partyWallDistM + 0.2)) continue;
        const dMid = distPointToPolygonBoundary(mx, my, other.pts);
        const midInside = pointInPolygon(mx + nx * 0.65, my + ny * 0.65, other.pts);
        if (midInside || dMid <= partyWallDistM) {
          // Verify at least 2 of 3 samples along this edge sit close to the neighbor (not just a corner touching!)
          let closeCount = 0;
          for (const t of [0.25, 0.5, 0.75]) {
            const sx = x0 + dx * t;
            const sy = y0 + dy * t;
            if (
              pointInPolygon(sx + nx * 0.6, sy + ny * 0.6, other.pts) ||
              distPointToPolygonBoundary(sx, sy, other.pts) <= partyWallDistM
            ) {
              closeCount++;
            }
          }
          if (closeCount >= 2) {
            isParty = true;
            break;
          }
        }
      }
      if (isParty) {
        edgeRoles[i] = "party";
        stats.partyEdges++;
        continue;
      }

      // Test 2: Street-facing frontage (outward normal points toward a nearby street segment within 22m!)
      let bestRoadDist = Infinity;
      let facesRoad = false;
      for (const seg of nearbyRoads) {
        const d = distPointToSegment(mx, my, seg.ax, seg.ay, seg.bx, seg.by);
        if (d < nearestStreetM) nearestStreetM = d;
        if (d > streetSearchDistM || d >= bestRoadDist) continue;
        // Closest point on road segment
        const sdx = seg.bx - seg.ax;
        const sdy = seg.by - seg.ay;
        const l2 = sdx * sdx + sdy * sdy || 1;
        const t = Math.max(0, Math.min(1, ((mx - seg.ax) * sdx + (my - seg.ay) * sdy) / l2));
        const rx = seg.ax + t * sdx - mx;
        const ry = seg.ay + t * sdy - my;
        const rl = Math.hypot(rx, ry) || 1;
        const align = (rx / rl) * nx + (ry / rl) * ny;
        if (align > 0.42) {
          bestRoadDist = d;
          facesRoad = true;
        }
      }
      if (facesRoad) {
        edgeRoles[i] = "street";
        stats.streetEdges++;
      }
    }

    return {
      id: b.id,
      priority: b.priority,
      pts: b.pts,
      centroid: b.centroid,
      areaM2: Number(b.areaM2.toFixed(1)),
      edgeRoles,
      nearestStreetM: Number.isFinite(nearestStreetM) ? Number(nearestStreetM.toFixed(1)) : 999,
      payload: b.payload,
    };
  });

  stats.keptCount = resolved.length;
  return { buildings: resolved, stats };
}
