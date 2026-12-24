# Tornus Capability Playbook: Real-World GIS, Satellite Orthophotos, True-Polygon OSM & 1 m LiDAR

Use this playbook when grounding any 3D world or historical/modern temporal twin in authentic real-world elevation, satellite imagery, true building polygons, and road networks via Tornus's `GeoPipeline` and `SPxF` dataset streamer.

## 1. Global Real-World Terrain, Satellite Imagery & True-Polygon Vectors (Zero API Key)
- **Elevation DEM anywhere on Earth:** `GET /api/tornus/geo/terrain?lat=<lat>&lon=<lon>&sizeM=4000&gridSize=256`
  - Streams AWS Open Data Mapzen Terrarium elevation tiles, decodes PNG RGB heights (`R*256 + G + B/256 - 32768` m), caches under `.tornus-cache/geo/`, and returns `elevationsBase64` (little-endian `Float32Array`).
- **Satellite Orthophoto Mosaic anywhere on Earth:** `GET /api/tornus/geo/imagery?lat=<lat>&lon=<lon>&sizeM=2048&zoom=14`
  - Returns an open-licensed Sentinel-2 Cloudless (CC BY 4.0) or NASA Blue Marble (Public Domain) Web Mercator tile grid manifest + geographic bounds + CORS-free disk-cached tile URLs (`/api/tornus/geo/tile?provider=sentinel2&z=...&x=...&y=...`; or `provider=custom` with `TORNUS_GEO_IMAGERY_URL`).
  - **Shader Draping Pattern (Flight-Simulator Realism):** Pack regional + core satellite imagery into a 2- or 3-layer `texture_2d_array<f32>` (`rgba8unorm-srgb`, 1 texture slot!). Blend the satellite albedo with PBR micro-normal perturbation, screen-space crevice AO, real sun shadows, and sky bounce — NEVER output unlit flat satellite RGB. In historical eras (Roman/Medieval/Victorian), fade the modern satellite layer to `0.0` so modern asphalt, car parks, and roofs disappear cleanly onto photographed CC0 PBR turf.
- **True-Polygon OSM + Overture Maps Buildings, Roads & Historic Footprints:** `GET /api/tornus/geo/vectors?lat=<lat>&lon=<lon>&radiusM=900&maxBuildings=2500`
  - Returns **exact multi-vertex building polygons** (`footprint: [{x, z}, ...]`, `levels`, true-to-life `heightMeters`), automatically supplementing incomplete OSM residential areas with open **Overture Maps** PMTiles building polygons (CDLA-Permissive-2.0 / ODbL, zero missing neighborhoods!), plus classified roads/railways and historic footprints.
- **Whole-Planet Earth Continents & Oceans (Zero "Square Lake" Zoom-Out Artifacts):** `GET /api/tornus/geo/earth?zoom=3`
  - For planetary-scale engines (like `mote.gs`), nest **3 tiers** cleanly so zooming out from a pebble to orbit never breaks into alien desert or clipped rectangular lakes:
    - **Tier 0 (Whole-Planet Earth):** Equirectangular global DEM + ocean bathymetry + global satellite (`Terrarium z3` + `NASA Blue Marble z4`), rotated on the sphere so `(focusLat, focusLon)` sits at the zenith, with continuous planetary ocean shading wherever `altitude <= 0.15 m`.
    - **Tier 1 (Regional 48–64 km DEM + Satellite):** Covers the entire coastal region, straits, islands, and mountain massifs seamlessly (Copernicus Sentinel-2 L2A `10 m/px`).
    - **Tier 2 (Sub-Metre Core LiDAR DTM/DSM + Sentinel-2 + CC0 PBR Ground Grain):** 1 m bare-earth LiDAR + optional `DSM - DTM` exact laser building heights.

## 2. Spatial Awareness, Architectural Relationships & High-Fidelity Streetscapes (Never Clip, Never Look Like Painted Dirt!)
- **Resolve Spatial Conflicts Before Extruding (`engine/urbanLayout.ts`):** Raw OSM + Overture Maps + custom landmarks ALWAYS contain overlapping footprints and road intrusions. Always pass all buildings, roads, and hero landmark exclusion polygons through `resolveUrbanLayout()`:
  - Uses exact 2D polygon intersection & vertex-intrusion checks (not naive centroid distance) so MVT terrace blocks never clip through OSM houses, and buildings never clip into hero castles/walls or spill into road carriageways.
  - Classifies every building wall edge as **`'party'`** (flush shared terrace wall against a neighbor — suppress windows & doors so rooms never open into a neighbor's brick!), **`'street'`** (facing the nearest active road — place heritage front doors & commercial shopfronts naturally along the sidewalk!), or **`'open'`** (side/rear garden elevation — secondary windows only).
- **Extrude TRUE 2D Polygons + Procedural PBR Architectural Facades:** Never use bounding-box rectangles and never leave extruded buildings as blank windowless cardboard blocks! Triangulate exact polygons via 2D ear-clipping (with principal-axis pitched roofs calibrated to LiDAR DSM heights), and apply world-space **procedural architectural facade shading** in the fragment shader: multi-storey recessed sash windows (`2.75 m` storey pitch) with Fresnel glass reflections, frames, stone sills/lintels, ground-floor doorways (gated to `'street'` edges!), and photographed CC0 stone/brick/render/slate PBR normal maps (zero extra triangles!).
- **Snap Historic Landmarks to Surveyed OSM Polygons & Authentic Heights:** Always extract tower centroids, town-wall circuits, and fort footprints directly from OSM/Cadw polygons — never hand-estimate offsets. Verify heights against real historical surveys (e.g., curtain wall `11–13 m`, town walls `6–7 m`, residential terraces `5.5–7.5 m`), and keep architectural crenellations/windows to true meter scale (`0.5–0.9 m`).
- **Real 3D Streets, Raised Granite Curbs, Flagstone Sidewalks & Procedural Roadway PBR — NEVER Smeared Satellite Dirt or Boxy Bridge Parapets:**
  - Never leave modern city streets as raw `0.7 m/px` satellite smears on bare terrain, and never stamp discrete boxes for bridge parapets!
  - Sweep a continuous **9-vertex cross-section** (`outer skirt → outer sidewalk → raised 14 cm granite curb → asphalt gutter → crowned carriageway center → asphalt gutter → raised curb → outer sidewalk → outer skirt`) along every surveyed OSM road, sampling the **maximum terrain elevation across the full cross-section** (`+0.26 m` on streets, `+0.55 m` on bridges) so hilly LiDAR ground NEVER pokes through road or bridge decks!
  - On bridges, sweep left and right stone/iron parapet walls as **continuous welded ribbons** directly from the smooth bridge stations (zero stair-stepped crooked parapet blocks!).
  - Shade every road and sidewalk in the fragment shader with exact road-space UVs `(u_along_m, v_across_norm, width_m)`: micro-aggregate weathered asphalt grain, subtle polished tire-track bands, crisp anti-aliased UK/local dashed centerlines & kerb markings, drainage gutters, dressed granite kerbstone joints, running-bond flagstone sidewalk paving, and narrow-gauge railway ballast/sleepers/metallic steel rails!
- **Separate Modern vs. Historical Eras Cleanly:** Do not mix Victorian steam infrastructure and 2026 modern retail/satellite layers in one era; keep `Modern (Satellite + Full OSM/MVT + Asphalt Streets)` distinct from historical periods (`Roman`, `Medieval`, `Victorian`).

## 3. Sub-Metre Bare-Earth LiDAR Nesting (HTTP-Range BigTIFF COG)
For 1 m / 0.5 m bare-earth fidelity, stream tiles via HTTP `Range` requests + `node:zlib` from public Cloud Optimized GeoTIFFs (e.g., Welsh Government DataMapWales `wales_dtm_32bit_cog.tif` in native `EPSG:27700`, USGS 3DEP 1 m COGs, or UK EA LiDAR):
- Upload the wide DEM (`r32float`) and nested 1 m LiDAR core (`r32float`) as **sampled textures** (zero storage buffers).
- Blend smoothly inside the LiDAR core (`levels 15–18`) while preserving sub-metre procedural micro-terrain (`levels 19–29`).

## 4. Runtime User-Dropped GIS Datasets (`SPxF` + `/api/tornus/datasets/`)
Any `.geojson`, `.gpx`, `.kml`, `.csv`, `.prj`, or `.wkt` file dropped into Tornus's `SPxF` HUD drawer is simultaneously:
1. Indexed and hot-mounted into a disjoint frozen `SPxF` prefix bank (without invalidating Brain A's code cache).
2. Served verbatim at `/api/tornus/datasets/<bankId>/<filename>` so live app code can fetch and project every surveyed feature directly onto the terrain at runtime.
