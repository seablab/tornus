import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { resolveUrbanLayout, type WallEdgeRole } from "./urbanLayout.js";

export interface GeoPoint2D {
  x: number;
  z: number;
}

export interface GeoBuilding {
  id: string;
  name?: string;
  amenity?: string;
  levels: number;
  heightMeters: number;
  footprint: GeoPoint2D[];
  center: GeoPoint2D;
}

export interface GeoRoad {
  id: string;
  name?: string;
  highway: string;
  widthMeters: number;
  points: GeoPoint2D[];
}

export interface GeoLandmark {
  id: string;
  name: string;
  kind: string;
  position: GeoPoint2D;
}

export interface GeoPlaceSnapshot {
  query: string;
  displayName: string;
  centerLat: number;
  centerLon: number;
  radiusMeters: number;
  attribution: string;
  buildings: GeoBuilding[];
  roads: GeoRoad[];
  landmarks: GeoLandmark[];
  cached: boolean;
  fetchedAt: string;
}

export interface GeoTerrainSnapshot {
  centerLat: number;
  centerLon: number;
  sizeMeters: number;
  gridSize: number;
  zoom: number;
  minElevationM: number;
  maxElevationM: number;
  source: string;
  /** Base64-encoded little-endian Float32Array (gridSize * gridSize, row-major north-to-south, west-to-east). */
  elevationsBase64: string;
  cached: boolean;
  fetchedAt: string;
}

export type GeoImageryProvider = "sentinel2" | "bluemarble" | "custom";

export interface GeoImageryTileRef {
  z: number;
  x: number;
  y: number;
  col: number;
  row: number;
  url: string;
}

export interface GeoImageryManifest {
  provider: GeoImageryProvider;
  attribution: string;
  centerLat: number;
  centerLon: number;
  sizeMeters: number;
  zoom: number;
  tileSizePx: number;
  minTx: number;
  maxTx: number;
  minTy: number;
  maxTy: number;
  cols: number;
  rows: number;
  /** Exact geographic bounds covered by the stitched tile grid. */
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  /** Exact requested patch bounds (subset inside tile grid). */
  patchBounds: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  tiles: GeoImageryTileRef[];
}

export interface GeoHistoricFeature {
  id: string;
  name?: string;
  historic: string;
  isPolygon: boolean;
  points: GeoPoint2D[];
}

export interface GeoVectorSnapshot {
  centerLat: number;
  centerLon: number;
  radiusMeters: number;
  attribution: string;
  buildings: Array<GeoBuilding & { buildingType: string; roofShape?: string; edgeRoles?: WallEdgeRole[] }>;
  roads: Array<GeoRoad & { bridge: boolean; railway?: string; surface?: string }>;
  historic: GeoHistoricFeature[];
  landmarks: GeoLandmark[];
  layoutStats?: {
    droppedOverlap: number;
    droppedOnRoad: number;
    partyEdges: number;
    streetEdges: number;
  };
  cached: boolean;
  fetchedAt: string;
}

/** Convert WGS84 lat/lon to Web Mercator slippy-map fractional tile coordinate at zoom z. */
export function latLonToMercatorTile(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const n = 2 ** zoom;
  const latRad = (lat * Math.PI) / 180;
  const x = ((lon + 180) / 360) * n;
  const y = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { x, y };
}

/** Inverse Web Mercator slippy-map tile coordinate to WGS84 (lat, lon) degrees. */
export function mercatorTileToLatLon(tx: number, ty: number, zoom: number): { lat: number; lon: number } {
  const n = 2 ** zoom;
  const lon = (tx / n) * 360 - 180;
  const merc = Math.PI * (1 - (2 * ty) / n);
  const lat = (Math.atan(Math.sinh(merc)) * 180) / Math.PI;
  return { lat, lon };
}

/**
 * Zero-dependency pure-Node Mapbox Vector Tile (MVT v2 protobuf) polygon decoder for extracting
 * complete surveyed building footprints (e.g., Overture Maps / OS OpenMap Local / OSM)
 * anywhere on Earth. Returns WGS84 [lat, lon][] outer rings for every polygon in the target layer.
 */
export function decodeMvtPolygons(
  rawBuf: Buffer,
  tileZ: number,
  tileX: number,
  tileY: number,
  targetLayer = "building"
): Array<Array<{ lat: number; lon: number }>> {
  const buf = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b ? zlib.gunzipSync(rawBuf) : rawBuf;

  const readVarint = (b: Buffer, pos: number): [number, number] => {
    let val = 0;
    let mul = 1;
    while (pos < b.length) {
      const byte = b[pos++];
      val += (byte & 0x7f) * mul;
      if ((byte & 0x80) === 0) break;
      mul *= 128;
    }
    return [val, pos];
  };
  const zigzag = (n: number): number => (n & 1) === 1 ? -((n + 1) / 2) : n / 2;

  const ringsOut: Array<Array<{ lat: number; lon: number }>> = [];
  let p = 0;
  while (p < buf.length) {
    const [tag, p1] = readVarint(buf, p);
    p = p1;
    const field = tag >> 3;
    const wire = tag & 7;
    if (wire === 2) {
      const [len, p2] = readVarint(buf, p);
      const slice = buf.subarray(p2, p2 + len);
      p = p2 + len;
      if (field !== 3) continue; // Layer message = field 3

      // Parse layer name, extent, and feature slices
      let lp = 0;
      let layerName = "";
      let extent = 4096;
      const featureSlices: Buffer[] = [];
      while (lp < slice.length) {
        const [lt, lp1] = readVarint(slice, lp);
        lp = lp1;
        const lf = lt >> 3;
        const lw = lt & 7;
        if (lw === 2) {
          const [llen, lp2] = readVarint(slice, lp);
          const lsub = slice.subarray(lp2, lp2 + llen);
          lp = lp2 + llen;
          if (lf === 1) layerName = lsub.toString("utf-8");
          else if (lf === 2) featureSlices.push(lsub);
        } else if (lw === 0) {
          const [lv, lp2] = readVarint(slice, lp);
          lp = lp2;
          if (lf === 5) extent = lv || 4096;
        } else if (lw === 1) lp += 8;
        else if (lw === 5) lp += 4;
      }
      if (layerName !== targetLayer) continue;

      for (const fbuf of featureSlices) {
        let fp = 0;
        let geomType = 0;
        let geomSlice: Buffer | null = null;
        while (fp < fbuf.length) {
          const [ft, fp1] = readVarint(fbuf, fp);
          fp = fp1;
          const ff = ft >> 3;
          const fw = ft & 7;
          if (fw === 0) {
            const [fv, fp2] = readVarint(fbuf, fp);
            fp = fp2;
            if (ff === 3) geomType = fv;
          } else if (fw === 2) {
            const [flen, fp2] = readVarint(fbuf, fp);
            if (ff === 4) geomSlice = fbuf.subarray(fp2, fp2 + flen);
            fp = fp2 + flen;
          } else if (fw === 1) fp += 8;
          else if (fw === 5) fp += 4;
        }
        if (geomType !== 3 || !geomSlice) continue; // 3 = POLYGON

        // Decode packed uint32 geometry commands (MoveTo=1, LineTo=2, ClosePath=7)
        const ints: number[] = [];
        let gp = 0;
        while (gp < geomSlice.length) {
          const [iv, gp1] = readVarint(geomSlice, gp);
          ints.push(iv);
          gp = gp1;
        }
        let cx = 0;
        let cy = 0;
        let ringPx: Array<[number, number]> = [];
        let idx = 0;
        while (idx < ints.length) {
          const cmdInt = ints[idx++];
          const cmd = cmdInt & 7;
          const count = cmdInt >> 3;
          if (cmd === 1 || cmd === 2) {
            for (let k = 0; k < count && idx + 1 < ints.length; k++) {
              cx += zigzag(ints[idx++]);
              cy += zigzag(ints[idx++]);
              ringPx.push([cx, cy]);
            }
          } else if (cmd === 7) {
            if (ringPx.length >= 3) {
              // Positive shoelace area in screen-Y-down MVT coordinates = exterior ring; negative = hole (skip)
              let area = 0;
              for (let i = 0; i < ringPx.length; i++) {
                const a = ringPx[i];
                const b = ringPx[(i + 1) % ringPx.length];
                area += a[0] * b[1] - b[0] * a[1];
              }
              if (area > 0) {
                const wgsRing = ringPx.map(([px, py]) =>
                  mercatorTileToLatLon(tileX + px / extent, tileY + py / extent, tileZ)
                );
                ringsOut.push(wgsRing);
              }
            }
            ringPx = [];
          }
        }
      }
    } else if (wire === 0) {
      const [, p2] = readVarint(buf, p);
      p = p2;
    } else if (wire === 1) p += 8;
    else if (wire === 5) p += 4;
  }
  return ringsOut;
}

/** Pure-Node minimal PNG RGB/RGBA decoder for AWS Mapzen Terrarium elevation tiles (zero external deps). */
export function decodePngRgb(png: Buffer): { width: number; height: number; rgb: Uint8Array } {
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47) {
    throw new Error("Invalid PNG signature.");
  }
  let width = 0;
  let height = 0;
  let colorType = 2;
  const idats: Buffer[] = [];
  let pos = 8;
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > png.length) break;
    if (type === "IHDR") {
      width = png.readUInt32BE(dataStart);
      height = png.readUInt32BE(dataStart + 4);
      colorType = png[dataStart + 9];
    } else if (type === "IDAT") {
      idats.push(png.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const left = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const up = y > 0 ? recon[rowOut - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[rowOut - stride + x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + left) & 0xff;
      else if (filter === 2) out = (val + up) & 0xff;
      else if (filter === 3) out = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(left, up, upLeft)) & 0xff;
      recon[rowOut + x] = out;
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < width * height; i++, j += 3) {
    if (bpp === 1) {
      rgb[j] = rgb[j + 1] = rgb[j + 2] = recon[i];
    } else {
      rgb[j] = recon[i * bpp];
      rgb[j + 1] = recon[i * bpp + 1];
      rgb[j + 2] = recon[i * bpp + 2];
    }
  }
  return { width, height, rgb };
}

const OSM_USER_AGENT = "TornusLiveWorld/0.1 (https://github.com/seablab/tornus; interactive open-source demo)";
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Project WGS84 (lat, lon) onto a local Three.js horizontal plane in meters (+X = East, -Z = North).
 */
export function projectLatLonToMeters(
  lat: number,
  lon: number,
  centerLat: number,
  centerLon: number
): GeoPoint2D {
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const x = (lon - centerLon) * 111_320 * cosLat;
  const z = -(lat - centerLat) * 110_540;
  return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)) };
}

function estimateRoadWidth(highway: string): number {
  switch (highway) {
    case "primary":
    case "trunk":
      return 11;
    case "secondary":
      return 9;
    case "tertiary":
      return 7.5;
    case "residential":
    case "unclassified":
      return 6;
    case "service":
      return 4;
    case "footway":
    case "pedestrian":
    case "path":
    case "cycleway":
      return 2.4;
    default:
      return 5.5;
  }
}

function parseHeightMeters(tags: Record<string, string>): { levels: number; heightMeters: number } {
  const rawHeight = tags.height ?? tags["building:height"];
  const rawLevels = tags["building:levels"];
  const parsedLevels = rawLevels ? Math.max(1, Math.min(80, Math.round(Number(rawLevels)))) : NaN;
  const btype = (tags.building ?? "yes").toLowerCase();
  const isSmall = btype === "garage" || btype === "shed" || btype === "hut" || btype === "kiosk" || btype === "outbuilding";
  const isTall = btype === "industrial" || btype === "warehouse" || btype === "commercial" || btype === "retail" || btype === "church" || btype === "public";
  const defaultLevels = isSmall ? 1 : 2;
  const levels = Number.isFinite(parsedLevels) ? parsedLevels : defaultLevels;
  if (rawHeight) {
    const m = String(rawHeight).match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > 1 && val < 450) {
        return { levels, heightMeters: Number(val.toFixed(1)) };
      }
    }
  }
  // True-to-life 1:1 storey heights (2.85 m/storey residential, 3.4 m commercial/industrial) prevent toy-like oversized blocks
  const perFloor = isSmall ? 2.6 : isTall ? 3.4 : 2.85;
  return { levels, heightMeters: Number((levels * perFloor).toFixed(1)) };
}

/**
 * OpenStreetMap Nominatim + Overpass real-world geography pipeline.
 * Strictly adheres to OSM Usage Policies: identifying User-Agent, >=1.5s spacing between live
 * external calls, small bounded radius (<= 220m), local disk caching, and ODbL attribution.
 */
/** Build progressive Nominatim fallback queries (handles "Street A and Street B, City" intersections cleanly). */
export function buildGeocodeCandidates(cleanQuery: string): string[] {
  const candidates: string[] = [];
  const push = (q: string) => {
    const t = q.trim();
    if (t && !candidates.includes(t)) candidates.push(t);
  };

  push(cleanQuery);
  const wordToDigit = cleanQuery.replace(/\b(One|Two|Three|Four|Five)\b/gi, (w) => {
    const m: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5" };
    return m[w.toLowerCase()] ?? w;
  });
  push(wordToDigit);

  const commaParts = cleanQuery.split(",").map((s) => s.trim()).filter(Boolean);
  if (commaParts.length >= 2) {
    const tail = commaParts.slice(1).join(", ");
    const first = commaParts[0].replace(/^(downtown|central|old\s+town|intersection\s+of)\s+/i, "").trim();
    push(`${first}, ${tail}`);

    // If first segment is an intersection ("A and B", "A & B", "A at B"), try each cross-street then the city
    const interParts = first.split(/\s+(?:and|&|at)\s+/i).map((s) => s.trim()).filter(Boolean);
    if (interParts.length >= 2) {
      // Try second street first (often the shorter cross street closer to the intersection), then first street
      push(`${interParts[1]}, ${tail}`);
      push(`${interParts[0]}, ${tail}`);
    }
    push(tail);
  }
  return candidates;
}

export class GeoPipeline {
  private readonly cacheDir: string;
  private lastExternalCallMs = 0;

  constructor(repoRoot: string) {
    this.cacheDir = path.join(repoRoot, ".tornus-cache", "geo");
  }

  private async respectRateLimit(): Promise<void> {
    const gap = Date.now() - this.lastExternalCallMs;
    if (gap < 1500) {
      await new Promise((r) => setTimeout(r, 1500 - gap));
    }
    this.lastExternalCallMs = Date.now();
  }

  async fetchPlace(query: string, radiusMeters = 180): Promise<GeoPlaceSnapshot> {
    const cleanQuery = query.trim();
    if (!cleanQuery) throw new Error("Place query must be non-empty.");
    const radius = Math.max(60, Math.min(220, Math.round(radiusMeters)));
    const cachePath = path.join(this.cacheDir, `${slugify(cleanQuery)}-${radius}m.json`);

    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as GeoPlaceSnapshot;
      return { ...cached, cached: true };
    }

    const headers = {
      "User-Agent": OSM_USER_AGENT,
      Accept: "application/json",
    };

    // 1. Geocode with OpenStreetMap Nominatim (progressive fallbacks for intersections & prefixes)
    const queryCandidates = buildGeocodeCandidates(cleanQuery);

    let nomHits: Array<{ lat: string; lon: string; display_name: string }> = [];
    for (const candidate of queryCandidates) {
      await this.respectRateLimit();
      const nomUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
        candidate
      )}&format=json&limit=1`;
      const nomResp = await fetch(nomUrl, { headers, signal: AbortSignal.timeout(10_000) });
      if (!nomResp.ok) {
        throw new Error(`Nominatim geocoding failed (HTTP ${nomResp.status})`);
      }
      const parsed = (await nomResp.json()) as Array<{ lat: string; lon: string; display_name: string }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        nomHits = parsed;
        break;
      }
    }
    if (nomHits.length === 0) {
      throw new Error(`Place not found on OpenStreetMap: "${cleanQuery}"`);
    }
    const centerLat = Number(nomHits[0].lat);
    const centerLon = Number(nomHits[0].lon);
    const displayName = nomHits[0].display_name || cleanQuery;

    // 2. Fetch small bounding box (<= 180m radius) from OpenStreetMap's primary 0.6/map.json endpoint
    const dLat = radius / 110_540;
    const dLon = radius / (111_320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180)));
    const bbox = [
      (centerLon - dLon).toFixed(5),
      (centerLat - dLat).toFixed(5),
      (centerLon + dLon).toFixed(5),
      (centerLat + dLat).toFixed(5),
    ].join(",");

    let elements: any[] = [];
    let lastErr: unknown = null;
    try {
      await this.respectRateLimit();
      const mapUrl = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`;
      const mapResp = await fetch(mapUrl, { headers, signal: AbortSignal.timeout(15_000) });
      if (!mapResp.ok) {
        throw new Error(`OSM map.json HTTP ${mapResp.status}`);
      }
      const mapData = (await mapResp.json()) as { elements?: any[] };
      elements = Array.isArray(mapData?.elements) ? mapData.elements : [];
    } catch (err) {
      lastErr = err;
      // Fallback to Overpass only if map.json fails
      const overpassQuery = `[out:json][timeout:15];(way["building"](around:${radius},${centerLat},${centerLon});way["highway"](around:${radius},${centerLat},${centerLon});node["name"]["amenity"](around:${radius},${centerLat},${centerLon}););out body geom;`;
      for (const endpoint of OVERPASS_ENDPOINTS) {
        try {
          await this.respectRateLimit();
          const ovResp = await fetch(endpoint, {
            method: "POST",
            headers: {
              "User-Agent": OSM_USER_AGENT,
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: `data=${encodeURIComponent(overpassQuery)}`,
            signal: AbortSignal.timeout(15_000),
          });
          if (!ovResp.ok) continue;
          const rawTxt = await ovResp.text();
          if (!rawTxt.trim().startsWith("{")) continue;
          const ovData = JSON.parse(rawTxt) as { elements?: any[] };
          elements = Array.isArray(ovData?.elements) ? ovData.elements : [];
          lastErr = null;
          break;
        } catch (ovErr) {
          lastErr = ovErr;
        }
      }
    }

    if (lastErr && elements.length === 0) {
      throw new Error(
        `OpenStreetMap map data unavailable (${lastErr instanceof Error ? lastErr.message : String(lastErr)})`
      );
    }

    // Build node lookup table for OSM 0.6 map.json ways (`way.nodes: number[]`)
    const nodeCoords = new Map<number, { lat: number; lon: number }>();
    for (const el of elements) {
      if (el.type === "node" && typeof el.id === "number" && typeof el.lat === "number" && typeof el.lon === "number") {
        nodeCoords.set(el.id, { lat: el.lat, lon: el.lon });
      }
    }

    const buildings: GeoBuilding[] = [];
    const roads: GeoRoad[] = [];
    const landmarks: GeoLandmark[] = [];
    const seenLandmarkNames = new Set<string>();

    for (const el of elements) {
      const tags = (el.tags ?? {}) as Record<string, string>;

      if (el.type === "way") {
        let rawGeom: Array<{ lat: number; lon: number }> = [];
        if (Array.isArray(el.geometry)) {
          rawGeom = el.geometry;
        } else if (Array.isArray(el.nodes)) {
          for (const nid of el.nodes) {
            const coord = nodeCoords.get(nid);
            if (coord) rawGeom.push(coord);
          }
        }
        if (rawGeom.length < 2) continue;

        const pts: GeoPoint2D[] = rawGeom.map((g) =>
          projectLatLonToMeters(g.lat, g.lon, centerLat, centerLon)
        );

        if (tags.building && pts.length >= 3) {
          let sx = 0;
          let sz = 0;
          for (const p of pts) {
            sx += p.x;
            sz += p.z;
          }
          const center = {
            x: Number((sx / pts.length).toFixed(2)),
            z: Number((sz / pts.length).toFixed(2)),
          };
          const { levels, heightMeters } = parseHeightMeters(tags);
          buildings.push({
            id: `b_${el.id}`,
            name: tags.name,
            amenity: tags.amenity || tags.shop || tags.building,
            levels,
            heightMeters,
            footprint: pts,
            center,
          });
          if (tags.name && !seenLandmarkNames.has(tags.name)) {
            seenLandmarkNames.add(tags.name);
            landmarks.push({
              id: `lm_w_${el.id}`,
              name: tags.name,
              kind: tags.amenity || tags.shop || tags.building || "building",
              position: center,
            });
          }
        } else if (tags.highway) {
          roads.push({
            id: `r_${el.id}`,
            name: tags.name,
            highway: tags.highway,
            widthMeters: estimateRoadWidth(tags.highway),
            points: pts,
          });
        }
      } else if (el.type === "node" && typeof el.lat === "number" && typeof el.lon === "number" && tags.name) {
        if (!seenLandmarkNames.has(tags.name)) {
          seenLandmarkNames.add(tags.name);
          landmarks.push({
            id: `lm_n_${el.id}`,
            name: tags.name,
            kind: tags.amenity || tags.shop || tags.leisure || "place",
            position: projectLatLonToMeters(el.lat, el.lon, centerLat, centerLon),
          });
        }
      }
    }

    // Keep nearest buildings/roads/landmarks so Three.js rendering stays crisp at 60 FPS
    buildings.sort((a, b) => Math.hypot(a.center.x, a.center.z) - Math.hypot(b.center.x, b.center.z));
    landmarks.sort((a, b) => Math.hypot(a.position.x, a.position.z) - Math.hypot(b.position.x, b.position.z));

    const snapshot: GeoPlaceSnapshot = {
      query: cleanQuery,
      displayName,
      centerLat,
      centerLon,
      radiusMeters: radius,
      attribution: "© OpenStreetMap contributors (ODbL)",
      buildings: buildings.slice(0, 90),
      roads: roads.slice(0, 65),
      landmarks: landmarks.slice(0, 30),
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(snapshot, null, 2), "utf-8");
    return snapshot;
  }

  /**
   * Fetch a real-world Float32 elevation DEM patch anywhere on Earth from AWS Open Data Mapzen Terrarium
   * tiles (global 30m/10m/3m elevation, zero API key, disk-cached in `.tornus-cache/geo/`).
   */
  async fetchTerrainElevation(opts: {
    lat: number;
    lon: number;
    sizeMeters?: number;
    gridSize?: number;
  }): Promise<GeoTerrainSnapshot> {
    const lat = Math.max(-84, Math.min(84, Number(opts.lat)));
    const lon = Math.max(-180, Math.min(180, Number(opts.lon)));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error("Provide finite numeric 'lat' and 'lon' coordinates.");
    }
    const sizeMeters = Math.max(250, Math.min(24_000, Math.round(opts.sizeMeters ?? 2000)));
    const gridSize = Math.max(32, Math.min(512, Math.round(opts.gridSize ?? 128)));
    const zoom = sizeMeters <= 2500 ? 14 : sizeMeters <= 10_000 ? 13 : 12;

    const cacheKey = `dem-${lat.toFixed(4)}-${lon.toFixed(4)}-${sizeMeters}m-${gridSize}px-z${zoom}.json`;
    const cachePath = path.join(this.cacheDir, cacheKey);
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as GeoTerrainSnapshot;
      return { ...cached, cached: true };
    }

    const halfM = sizeMeters * 0.5;
    const dLat = halfM / 110_540;
    const dLon = halfM / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    const tl = latLonToMercatorTile(lat + dLat, lon - dLon, zoom);
    const br = latLonToMercatorTile(lat - dLat, lon + dLon, zoom);
    const minTx = Math.floor(tl.x);
    const maxTx = Math.floor(br.x);
    const minTy = Math.floor(tl.y);
    const maxTy = Math.floor(br.y);

    const tileCount = (maxTx - minTx + 1) * (maxTy - minTy + 1);
    if (tileCount > 36) {
      throw new Error(`Requested DEM spans too many tiles (${tileCount}); reduce sizeMeters.`);
    }

    const tiles = new Map<string, { width: number; height: number; rgb: Uint8Array }>();
    const tileCoords: Array<[number, number]> = [];
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        tileCoords.push([tx, ty]);
      }
    }

    await Promise.all(
      tileCoords.map(async ([tx, ty]) => {
        const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${tx}/${ty}.png`;
        const resp = await fetch(url, {
          headers: { "User-Agent": OSM_USER_AGENT },
          signal: AbortSignal.timeout(15_000),
        });
        if (!resp.ok) throw new Error(`AWS Terrarium tile HTTP ${resp.status} for z${zoom}/${tx}/${ty}`);
        const buf = Buffer.from(await resp.arrayBuffer());
        tiles.set(`${tx}:${ty}`, decodePngRgb(buf));
      })
    );

    const grid = new Float32Array(gridSize * gridSize);
    let minElev = Infinity;
    let maxElev = -Infinity;
    for (let row = 0; row < gridSize; row++) {
      const sampleLat = lat + dLat - (row / (gridSize - 1)) * (2 * dLat);
      for (let col = 0; col < gridSize; col++) {
        const sampleLon = lon - dLon + (col / (gridSize - 1)) * (2 * dLon);
        const ft = latLonToMercatorTile(sampleLat, sampleLon, zoom);
        const tx = Math.floor(ft.x);
        const ty = Math.floor(ft.y);
        const tile = tiles.get(`${tx}:${ty}`);
        let elev = 0;
        if (tile) {
          const px = Math.min(tile.width - 1, Math.max(0, Math.floor((ft.x - tx) * tile.width)));
          const py = Math.min(tile.height - 1, Math.max(0, Math.floor((ft.y - ty) * tile.height)));
          const idx = (py * tile.width + px) * 3;
          elev = tile.rgb[idx] * 256 + tile.rgb[idx + 1] + tile.rgb[idx + 2] / 256 - 32768;
        }
        grid[row * gridSize + col] = elev;
        if (elev < minElev) minElev = elev;
        if (elev > maxElev) maxElev = elev;
      }
    }

    // Despike isolated corrupt AWS Terrarium pixels (e.g. radar bridge/mast spikes) via outer-ring median without smoothing real ridges
    GeoPipeline.despikeDemGrid(grid, gridSize, gridSize, 42);
    minElev = Infinity;
    maxElev = -Infinity;
    for (let i = 0; i < grid.length; i++) {
      const v = grid[i];
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }

    const snapshot: GeoTerrainSnapshot = {
      centerLat: lat,
      centerLon: lon,
      sizeMeters,
      gridSize,
      zoom,
      minElevationM: Number(minElev.toFixed(2)),
      maxElevationM: Number(maxElev.toFixed(2)),
      source: `AWS Open Data Mapzen Terrarium z${zoom}`,
      elevationsBase64: Buffer.from(grid.buffer).toString("base64"),
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(snapshot), "utf-8");
    return snapshot;
  }

  /**
   * Build a Web Mercator satellite orthophoto tile manifest using open-licensed imagery
   * (EOX Sentinel-2 Cloudless 2016 CC BY 4.0 or NASA Blue Marble Next Generation Public Domain,
   * zero API key; optional user-configured `custom` template via `TORNUS_GEO_IMAGERY_URL`).
   */
  buildImageryManifest(opts: {
    lat: number;
    lon: number;
    sizeMeters?: number;
    zoom?: number;
    provider?: GeoImageryProvider;
  }): GeoImageryManifest {
    const lat = Math.max(-84, Math.min(84, Number(opts.lat)));
    const lon = Math.max(-180, Math.min(180, Number(opts.lon)));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error("Provide finite numeric 'lat' and 'lon' coordinates.");
    }
    const provider: GeoImageryProvider = opts.provider ?? "sentinel2";
    const sizeMeters = Math.max(200, Math.min(32_000, Math.round(opts.sizeMeters ?? 2048)));
    const maxZoomForProvider = provider === "bluemarble" ? 8 : provider === "sentinel2" ? 15 : 18;
    const autoZoom =
      provider === "bluemarble"
        ? Math.min(8, sizeMeters <= 8000 ? 8 : 7)
        : sizeMeters <= 3200
          ? 14
          : sizeMeters <= 8000
            ? 13
            : 12;
    const zoom = Math.max(0, Math.min(maxZoomForProvider, Math.round(opts.zoom ?? autoZoom)));

    const halfM = sizeMeters * 0.5;
    const dLat = halfM / 110_540;
    const dLon = halfM / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    const patchBounds = {
      minLat: lat - dLat,
      maxLat: lat + dLat,
      minLon: lon - dLon,
      maxLon: lon + dLon,
    };

    const tl = latLonToMercatorTile(patchBounds.maxLat, patchBounds.minLon, zoom);
    const br = latLonToMercatorTile(patchBounds.minLat, patchBounds.maxLon, zoom);
    const minTx = Math.floor(tl.x);
    const maxTx = Math.floor(br.x);
    const minTy = Math.floor(tl.y);
    const maxTy = Math.floor(br.y);
    const cols = maxTx - minTx + 1;
    const rows = maxTy - minTy + 1;
    if (cols * rows > 225) {
      throw new Error(`Imagery manifest spans too many tiles (${cols * rows}); lower zoom or sizeMeters.`);
    }

    const nw = mercatorTileToLatLon(minTx, minTy, zoom);
    const se = mercatorTileToLatLon(maxTx + 1, maxTy + 1, zoom);
    const tiles: GeoImageryTileRef[] = [];
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        tiles.push({
          z: zoom,
          x: tx,
          y: ty,
          col: tx - minTx,
          row: ty - minTy,
          url: `/api/tornus/geo/tile?provider=${provider}&z=${zoom}&x=${tx}&y=${ty}`,
        });
      }
    }

    const attribution =
      provider === "bluemarble"
        ? "NASA Visible Earth / Blue Marble Next Generation (Public Domain)"
        : provider === "custom"
          ? "Custom user-configured imagery tile provider (TORNUS_GEO_IMAGERY_URL)"
          : "Sentinel-2 cloudless (2016) by EOX IT Services GmbH (CC BY 4.0; contains modified Copernicus Sentinel data)";

    return {
      provider,
      attribution,
      centerLat: lat,
      centerLon: lon,
      sizeMeters,
      zoom,
      tileSizePx: 256,
      minTx,
      maxTx,
      minTy,
      maxTy,
      cols,
      rows,
      bounds: {
        minLat: se.lat,
        maxLat: nw.lat,
        minLon: nw.lon,
        maxLon: se.lon,
      },
      patchBounds,
      tiles,
    };
  }

  /**
   * Fetch & disk-cache a single satellite orthophoto tile from an allowlisted open tile server
   * (strict integer z/x/y validation, zero SSRF, zero CORS for browser WebGPU apps).
   */
  async fetchImageryTile(
    provider: GeoImageryProvider,
    z: number,
    x: number,
    y: number
  ): Promise<{ buffer: Buffer; contentType: string; cached: boolean }> {
    if (provider !== "sentinel2" && provider !== "bluemarble" && provider !== "custom") {
      throw new Error(`Unsupported imagery provider "${String(provider)}". Use "sentinel2", "bluemarble", or "custom".`);
    }
    const zi = Math.floor(z);
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const maxZoom = provider === "bluemarble" ? 8 : provider === "sentinel2" ? 15 : 18;
    const maxCoord = 2 ** zi - 1;
    if (!Number.isFinite(zi) || zi < 0 || zi > maxZoom || xi < 0 || xi > maxCoord || yi < 0 || yi > maxCoord) {
      throw new Error(`Invalid tile coordinate z=${z} x=${x} y=${y} for provider=${provider}.`);
    }

    const tileDir = path.join(this.cacheDir, "imagery", provider, String(zi));
    const cachePath = path.join(tileDir, `${yi}_${xi}.jpg`);
    if (fs.existsSync(cachePath)) {
      return { buffer: fs.readFileSync(cachePath), contentType: "image/jpeg", cached: true };
    }

    let url: string;
    if (provider === "bluemarble") {
      url = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/${zi}/${yi}/${xi}.jpeg`;
    } else if (provider === "sentinel2") {
      url = `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/${zi}/${yi}/${xi}.jpg`;
    } else {
      const tpl = (process.env.TORNUS_GEO_IMAGERY_URL ?? "").trim();
      if (!tpl || !/^https?:\/\//i.test(tpl)) {
        throw new Error("Custom imagery provider requires TORNUS_GEO_IMAGERY_URL (https://.../{z}/{x}/{y}).");
      }
      url = tpl
        .replace(/\{z\}/g, String(zi))
        .replace(/\{x\}/g, String(xi))
        .replace(/\{y\}/g, String(yi));
    }

    const resp = await fetch(url, {
      headers: { "User-Agent": OSM_USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      throw new Error(`Open imagery tile (${provider}) HTTP ${resp.status} for ${zi}/${yi}/${xi}`);
    }
    const buffer = Buffer.from(await resp.arrayBuffer());
    fs.mkdirSync(tileDir, { recursive: true });
    fs.writeFileSync(cachePath, buffer);
    return { buffer, contentType: resp.headers.get("content-type") || "image/jpeg", cached: false };
  }

  /**
   * Fetch true multi-vertex OpenStreetMap building polygons (up to 3,000 buildings, never bounding boxes),
   * classified roads/railways, and historic footprints for any lat/lon radius on Earth.
   */
  async fetchVectors(opts: {
    lat: number;
    lon: number;
    radiusMeters?: number;
    maxBuildings?: number;
    maxRoads?: number;
  }): Promise<GeoVectorSnapshot> {
    const centerLat = Math.max(-84, Math.min(84, Number(opts.lat)));
    const centerLon = Math.max(-180, Math.min(180, Number(opts.lon)));
    if (!Number.isFinite(centerLat) || !Number.isFinite(centerLon)) {
      throw new Error("Provide finite numeric 'lat' and 'lon' coordinates.");
    }
    const radius = Math.max(100, Math.min(1200, Math.round(opts.radiusMeters ?? 650)));
    const maxBuildings = Math.max(50, Math.min(3000, Math.round(opts.maxBuildings ?? 1800)));
    const maxRoads = Math.max(20, Math.min(800, Math.round(opts.maxRoads ?? 400)));
    const cacheKey = `vectors-${centerLat.toFixed(4)}-${centerLon.toFixed(4)}-${radius}m-${maxBuildings}b.json`;
    const cachePath = path.join(this.cacheDir, cacheKey);

    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf-8")) as GeoVectorSnapshot;
      return { ...cached, cached: true };
    }

    const dLat = radius / 110_540;
    const dLon = radius / (111_320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180)));
    const bbox = [
      (centerLon - dLon).toFixed(5),
      (centerLat - dLat).toFixed(5),
      (centerLon + dLon).toFixed(5),
      (centerLat + dLat).toFixed(5),
    ].join(",");

    let elements: any[] = [];
    let lastErr: unknown = null;
    try {
      await this.respectRateLimit();
      const mapUrl = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${bbox}`;
      const mapResp = await fetch(mapUrl, {
        headers: { "User-Agent": OSM_USER_AGENT, Accept: "application/json" },
        signal: AbortSignal.timeout(25_000),
      });
      if (!mapResp.ok) throw new Error(`OSM map.json HTTP ${mapResp.status}`);
      const mapData = (await mapResp.json()) as { elements?: any[] };
      elements = Array.isArray(mapData?.elements) ? mapData.elements : [];
    } catch (err) {
      lastErr = err;
      const s = (centerLat - dLat).toFixed(5);
      const w = (centerLon - dLon).toFixed(5);
      const n = (centerLat + dLat).toFixed(5);
      const e = (centerLon + dLon).toFixed(5);
      const q = `[out:json][timeout:25];(way["building"](${s},${w},${n},${e});way["highway"](${s},${w},${n},${e});way["railway"](${s},${w},${n},${e});way["historic"](${s},${w},${n},${e}););out body geom;`;
      for (const endpoint of OVERPASS_ENDPOINTS) {
        try {
          await this.respectRateLimit();
          const ovResp = await fetch(endpoint, {
            method: "POST",
            headers: {
              "User-Agent": OSM_USER_AGENT,
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: `data=${encodeURIComponent(q)}`,
            signal: AbortSignal.timeout(25_000),
          });
          if (!ovResp.ok) continue;
          const rawTxt = await ovResp.text();
          if (!rawTxt.trim().startsWith("{")) continue;
          const ovData = JSON.parse(rawTxt) as { elements?: any[] };
          elements = Array.isArray(ovData?.elements) ? ovData.elements : [];
          lastErr = null;
          break;
        } catch (ovErr) {
          lastErr = ovErr;
        }
      }
    }

    if (lastErr && elements.length === 0) {
      throw new Error(
        `OpenStreetMap vector query failed (${lastErr instanceof Error ? lastErr.message : String(lastErr)})`
      );
    }

    const nodeCoords = new Map<number, { lat: number; lon: number }>();
    for (const el of elements) {
      if (el.type === "node" && typeof el.id === "number" && typeof el.lat === "number" && typeof el.lon === "number") {
        nodeCoords.set(el.id, { lat: el.lat, lon: el.lon });
      }
    }

    const buildings: GeoVectorSnapshot["buildings"] = [];
    const roads: GeoVectorSnapshot["roads"] = [];
    const historic: GeoHistoricFeature[] = [];
    const landmarks: GeoLandmark[] = [];
    const seenNames = new Set<string>();

    for (const el of elements) {
      const tags = (el.tags ?? {}) as Record<string, string>;
      if (el.type !== "way") continue;
      let rawGeom: Array<{ lat: number; lon: number }> = [];
      if (Array.isArray(el.geometry)) {
        rawGeom = el.geometry;
      } else if (Array.isArray(el.nodes)) {
        for (const nid of el.nodes) {
          const coord = nodeCoords.get(nid);
          if (coord) rawGeom.push(coord);
        }
      }
      if (rawGeom.length < 2) continue;

      const pts = rawGeom.map((g) => projectLatLonToMeters(g.lat, g.lon, centerLat, centerLon));
      const isClosed =
        pts.length >= 4 &&
        Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].z - pts[pts.length - 1].z) < 0.8;

      if (tags.historic) {
        historic.push({
          id: `h_${el.id}`,
          name: tags.name,
          historic: tags.historic,
          isPolygon: isClosed,
          points: isClosed ? pts.slice(0, -1) : pts,
        });
      }

      if (tags.building && pts.length >= 3) {
        const ring = isClosed ? pts.slice(0, -1) : pts;
        if (ring.length < 3) continue;
        let sx = 0;
        let sz = 0;
        for (const p of ring) {
          sx += p.x;
          sz += p.z;
        }
        const center = {
          x: Number((sx / ring.length).toFixed(2)),
          z: Number((sz / ring.length).toFixed(2)),
        };
        const { levels, heightMeters } = parseHeightMeters(tags);
        buildings.push({
          id: `b_${el.id}`,
          name: tags.name,
          amenity: tags.amenity || tags.shop,
          buildingType: tags.building,
          roofShape: tags["roof:shape"],
          levels,
          heightMeters,
          footprint: ring,
          center,
        });
        if (tags.name && !seenNames.has(tags.name)) {
          seenNames.add(tags.name);
          landmarks.push({
            id: `lm_${el.id}`,
            name: tags.name,
            kind: tags.amenity || tags.shop || tags.building,
            position: center,
          });
        }
      } else if (tags.highway || tags.railway) {
        roads.push({
          id: `r_${el.id}`,
          name: tags.name || tags.ref,
          highway: tags.highway || `railway:${tags.railway}`,
          widthMeters: tags.railway ? 2.6 : estimateRoadWidth(tags.highway),
          bridge: Boolean(tags.bridge && tags.bridge !== "no"),
          railway: tags.railway,
          surface: tags.surface,
          points: pts,
        });
      }
    }

    // Supplement incomplete OSM residential blocks with open Overture Maps z14 PMTiles building footprints (CDLA-Permissive-2.0 / ODbL)!
    try {
      const mvtZ = 14;
      const tl = latLonToMercatorTile(centerLat + dLat, centerLon - dLon, mvtZ);
      const br = latLonToMercatorTile(centerLat - dLat, centerLon + dLon, mvtZ);
      const minTx = Math.floor(tl.x);
      const maxTx = Math.floor(br.x);
      const minTy = Math.floor(tl.y);
      const maxTy = Math.floor(br.y);
      const tileCount = (maxTx - minTx + 1) * (maxTy - minTy + 1);
      if (tileCount <= 36) {
        const osmCells = new Set<string>();
        for (const b of buildings) {
          const gx = Math.floor(b.center.x / 6);
          const gz = Math.floor(b.center.z / 6);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) osmCells.add(`${gx + dx}:${gz + dz}`);
          }
        }
        const mvtDir = path.join(this.cacheDir, "overture-mvt", String(mvtZ));
        fs.mkdirSync(mvtDir, { recursive: true });
        let pmUrl = "https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/2026-12-16.0/buildings.pmtiles";
        try {
          const catResp = await fetch("https://stac.overturemaps.org/catalog.json", {
            headers: { "User-Agent": OSM_USER_AGENT },
            signal: AbortSignal.timeout(6_000),
          });
          if (catResp.ok) {
            const cat = (await catResp.json()) as { latest?: string };
            if (cat.latest && /^\d{4}-\d{2}-\d{2}\.\d+$/.test(cat.latest)) {
              pmUrl = `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${cat.latest}/buildings.pmtiles`;
            }
          }
        } catch {
          // Use fallback release
        }
        const fetchPmTile = createOverturePmTileFetcher(pmUrl);
        let mvtId = 1;
        for (let ty = minTy; ty <= maxTy; ty++) {
          for (let tx = minTx; tx <= maxTx; tx++) {
            const tileFile = path.join(mvtDir, `${ty}_${tx}.pbf`);
            let buf: Buffer | null = null;
            if (fs.existsSync(tileFile)) {
              buf = fs.readFileSync(tileFile);
            } else {
              buf = await fetchPmTile(mvtZ, tx, ty);
              if (buf && buf.length > 0) fs.writeFileSync(tileFile, buf);
            }
            if (!buf) continue;
            const rings = decodeMvtPolygons(buf, mvtZ, tx, ty, "building");
            for (const wgsRing of rings) {
              const pts = wgsRing.map((g) => projectLatLonToMeters(g.lat, g.lon, centerLat, centerLon));
              if (pts.length < 3) continue;
              let sx = 0, sz = 0;
              for (const p of pts) { sx += p.x; sz += p.z; }
              const cx = Number((sx / pts.length).toFixed(2));
              const cz = Number((sz / pts.length).toFixed(2));
              if (Math.hypot(cx, cz) > radius) continue;
              const cell = `${Math.floor(cx / 6)}:${Math.floor(cz / 6)}`;
              if (osmCells.has(cell)) continue;
              osmCells.add(cell);
              buildings.push({
                id: `overture_${mvtId++}`,
                buildingType: "house",
                levels: 2,
                heightMeters: 5.7,
                footprint: pts,
                center: { x: cx, z: cz },
              });
            }
          }
        }
      }
    } catch {
      // Overture Maps supplement is best-effort; OSM base vectors remain valid
    }

    // Resolve exact 2D polygon overlaps (OSM vs Overture + self-overlaps), road carriageway collisions,
    // and classify every surviving perimeter wall as 'party' (shared terrace wall), 'street' (frontage), or 'open'!
    const resolvedLayout = resolveUrbanLayout(
      buildings.map((b) => ({
        id: b.id,
        priority: b.id.startsWith("overture_") ? 1 : b.name || b.amenity ? 3 : 2,
        pts: b.footprint.map((p) => [p.x, p.z] as const),
        payload: b,
      })),
      roads.map((r) => ({
        pts: r.points.map((p) => [p.x, p.z] as const),
        widthM: r.widthMeters,
        isStreet: !r.railway && r.highway !== "footway" && r.highway !== "steps" && r.highway !== "path",
      }))
    );

    const cleanedBuildings = resolvedLayout.buildings
      .map((rb) => ({
        ...rb.payload!,
        footprint: rb.pts.map(([x, z]) => ({ x: Number(x.toFixed(2)), z: Number(z.toFixed(2)) })),
        center: { x: Number(rb.centroid[0].toFixed(2)), z: Number(rb.centroid[1].toFixed(2)) },
        edgeRoles: rb.edgeRoles,
      }))
      .sort((a, b) => Math.hypot(a.center.x, a.center.z) - Math.hypot(b.center.x, b.center.z));

    const snapshot: GeoVectorSnapshot = {
      centerLat,
      centerLon,
      radiusMeters: radius,
      attribution: "© OpenStreetMap contributors (ODbL) & Overture Maps Foundation (CDLA-Permissive-2.0 / ODbL)",
      buildings: cleanedBuildings.slice(0, maxBuildings),
      roads: roads.slice(0, maxRoads),
      historic,
      landmarks: landmarks.slice(0, 60),
      layoutStats: {
        droppedOverlap: resolvedLayout.stats.droppedOverlap,
        droppedOnRoad: resolvedLayout.stats.droppedOnRoad,
        partyEdges: resolvedLayout.stats.partyEdges,
        streetEdges: resolvedLayout.stats.streetEdges,
      },
      cached: false,
      fetchedAt: new Date().toISOString(),
    };

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(snapshot), "utf-8");
    return snapshot;
  }

  /** Multi-pass outer-ring median despiker for raw DEM grids (removes isolated Terrarium/SRTM spikes without blunting real peaks). */
  static despikeDemGrid(grid: Float32Array, width: number, height: number, thresholdM = 42): number {
    let totalFixed = 0;
    const ring = new Float32Array(24);
    for (let pass = 0; pass < 3; pass++) {
      const copy = new Float32Array(grid);
      let fixed = 0;
      for (let y = 3; y < height - 3; y++) {
        for (let x = 3; x < width - 3; x++) {
          const v = copy[y * width + x];
          const avg4 =
            0.25 *
            (copy[y * width + x - 1] +
              copy[y * width + x + 1] +
              copy[(y - 1) * width + x] +
              copy[(y + 1) * width + x]);
          if (Math.abs(v - avg4) < thresholdM * 0.45) continue;
          let k = 0;
          for (let dx = -3; dx <= 3; dx++) {
            ring[k++] = copy[(y - 3) * width + (x + dx)];
            ring[k++] = copy[(y + 3) * width + (x + dx)];
          }
          for (let dy = -2; dy <= 2; dy++) {
            ring[k++] = copy[(y + dy) * width + (x - 3)];
            ring[k++] = copy[(y + dy) * width + (x + 3)];
          }
          ring.sort();
          const med = 0.5 * (ring[11] + ring[12]);
          if (Math.abs(v - med) > thresholdM) {
            grid[y * width + x] = med;
            fixed++;
          }
        }
      }
      totalFixed += fixed;
      if (fixed === 0) break;
    }
    return totalFixed;
  }

  /**
   * Whole-planet Earth tile manifest (AWS Terrarium global topography + NASA Blue Marble Next
   * Generation Public Domain global imagery) so planetary-scale 3D engines can render authentic
   * continents, oceans & coastlines seamlessly all the way from street level out to orbit.
   */
  buildEarthGlobalManifest(zoom = 3): {
    zoom: number;
    tilesPerAxis: number;
    totalTiles: number;
    elevationTileTemplate: string;
    imageryTileTemplate: string;
    attribution: string;
  } {
    const z = Math.max(2, Math.min(5, Math.round(zoom)));
    const tilesPerAxis = 2 ** z;
    return {
      zoom: z,
      tilesPerAxis,
      totalTiles: tilesPerAxis * tilesPerAxis,
      elevationTileTemplate: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/{x}/{y}.png`,
      imageryTileTemplate: `/api/tornus/geo/tile?provider=bluemarble&z=${z}&x={x}&y={y}`,
      attribution: "AWS Open Data Mapzen Terrarium & NASA Blue Marble Next Generation (Public Domain)",
    };
  }
}

interface PmDirEntry {
  tileId: bigint;
  offset: number;
  length: number;
  runLength: number;
}

function zxyToPmTileId(z: number, x: number, y: number): bigint {
  let acc = 0n;
  for (let i = 0; i < z; i++) acc += 1n << BigInt(i * 2);
  const n = 1 << z;
  let d = 0n;
  let tx = x;
  let ty = y;
  for (let s = n >> 1; s > 0; s >>= 1) {
    const rx = (tx & s) > 0 ? 1 : 0;
    const ry = (ty & s) > 0 ? 1 : 0;
    d += BigInt(s) * BigInt(s) * BigInt((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        tx = n - 1 - tx;
        ty = n - 1 - ty;
      }
      const tmp = tx;
      tx = ty;
      ty = tmp;
    }
  }
  return acc + d;
}

function readVarintBig(buf: Buffer, pos: number): [bigint, number] {
  let val = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return [val, pos];
}

function parsePmDirectory(raw: Buffer, compressed: boolean): PmDirEntry[] {
  const buf = compressed ? zlib.gunzipSync(raw) : raw;
  let p = 0;
  const [numBig, p0] = readVarintBig(buf, p);
  p = p0;
  const n = Number(numBig);
  const tileIds: bigint[] = new Array(n);
  const runLengths: number[] = new Array(n);
  const lengths: number[] = new Array(n);
  const offsets: number[] = new Array(n);

  let lastId = 0n;
  for (let i = 0; i < n; i++) {
    const [d, np] = readVarintBig(buf, p);
    p = np;
    lastId += d;
    tileIds[i] = lastId;
  }
  for (let i = 0; i < n; i++) {
    const [v, np] = readVarintBig(buf, p);
    p = np;
    runLengths[i] = Number(v);
  }
  for (let i = 0; i < n; i++) {
    const [v, np] = readVarintBig(buf, p);
    p = np;
    lengths[i] = Number(v);
  }
  for (let i = 0; i < n; i++) {
    const [v, np] = readVarintBig(buf, p);
    p = np;
    offsets[i] = v === 0n && i > 0 ? offsets[i - 1] + lengths[i - 1] : Number(v - 1n);
  }
  const entries: PmDirEntry[] = new Array(n);
  for (let i = 0; i < n; i++) {
    entries[i] = { tileId: tileIds[i], offset: offsets[i], length: lengths[i], runLength: runLengths[i] };
  }
  return entries;
}

function createOverturePmTileFetcher(pmUrl: string): (z: number, x: number, y: number) => Promise<Buffer | null> {
  let rootEntries: PmDirEntry[] | null = null;
  let leafOff = 0;
  let tileDataOff = 0;
  let internalGzip = true;
  const leafCache = new Map<string, PmDirEntry[]>();

  const fetchBytes = async (start: number, length: number): Promise<Buffer> => {
    const r = await fetch(pmUrl, {
      headers: { Range: `bytes=${start}-${start + length - 1}`, "User-Agent": OSM_USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok && r.status !== 206) throw new Error(`PMTiles HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };

  const findEntry = (entries: PmDirEntry[], tileId: bigint): PmDirEntry | null => {
    let lo = 0;
    let hi = entries.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const e = entries[mid];
      if (e.tileId <= tileId) {
        if (mid === entries.length - 1 || entries[mid + 1].tileId > tileId) return e;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return null;
  };

  return async (z: number, x: number, y: number): Promise<Buffer | null> => {
    if (!rootEntries) {
      const head = await fetchBytes(0, 16384);
      if (head.toString("ascii", 0, 7) !== "PMTiles" || head[7] !== 3) return null;
      const rootOff = Number(head.readBigUInt64LE(8));
      const rootLen = Number(head.readBigUInt64LE(16));
      leafOff = Number(head.readBigUInt64LE(40));
      tileDataOff = Number(head.readBigUInt64LE(56));
      internalGzip = head[97] === 2;
      const rootSlice =
        rootOff + rootLen <= head.length ? head.subarray(rootOff, rootOff + rootLen) : await fetchBytes(rootOff, rootLen);
      rootEntries = parsePmDirectory(rootSlice, internalGzip);
    }
    const tileId = zxyToPmTileId(z, x, y);
    let dir = rootEntries;
    for (let depth = 0; depth < 4; depth++) {
      const e = findEntry(dir, tileId);
      if (!e) return null;
      if (e.runLength > 0) {
        return tileId < e.tileId + BigInt(e.runLength) ? fetchBytes(tileDataOff + e.offset, e.length) : null;
      }
      const key = `${e.offset}:${e.length}`;
      let leaf = leafCache.get(key);
      if (!leaf) {
        leaf = parsePmDirectory(await fetchBytes(leafOff + e.offset, e.length), internalGzip);
        leafCache.set(key, leaf);
      }
      dir = leaf;
    }
    return null;
  };
}
