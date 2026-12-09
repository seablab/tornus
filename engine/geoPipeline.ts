import fs from "node:fs";
import path from "node:path";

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
  const levels = Number.isFinite(parsedLevels) ? parsedLevels : 2;
  if (rawHeight) {
    const m = String(rawHeight).match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val > 1 && val < 450) {
        return { levels, heightMeters: Number(val.toFixed(1)) };
      }
    }
  }
  return { levels, heightMeters: Number((levels * 3.6).toFixed(1)) };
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
}
