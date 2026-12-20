# Tornus Capability Playbook: Real-World GIS, Satellite Orthophotos, True-Polygon OSM & 1 m LiDAR

Use this playbook when grounding any 3D world or historical/modern temporal twin in authentic real-world elevation, satellite imagery, true building polygons, and road networks via Tornus's `GeoPipeline` and `SPxF` dataset streamer.

## 1. Global Real-World Terrain, Satellite Imagery & True-Polygon Vectors (Zero API Key)
- **Elevation DEM anywhere on Earth:** `GET /api/tornus/geo/terrain?lat=<lat>&lon=<lon>&sizeM=4000&gridSize=256`
  - Streams AWS Open Data Mapzen Terrarium elevation tiles, decodes PNG RGB heights (`R*256 + G + B/256 - 32768` m), caches under `.tornus-cache/geo/`, and returns `elevationsBase64` (little-endian `Float32Array`).
- **Satellite Orthophoto Mosaic anywhere on Earth:** `GET /api/tornus/geo/imagery?lat=<lat>&lon=<lon>&sizeM=2048&zoom=16`
  - Returns an Esri World Imagery Web Mercator tile grid manifest + geographic bounds + CORS-free disk-cached tile URLs (`/api/tornus/geo/tile?provider=esri&z=...&x=...&y=...`).
  - **Shader Draping Pattern (Flight-Simulator Realism):** Pack regional + high-res core orthophotos into a 2-layer `texture_2d_array<f32>` (`rgba8unorm-srgb`, 1 texture slot!). Blend the satellite albedo with PBR micro-normal perturbation, screen-space crevice AO, real sun shadows, and sky bounce — NEVER output unlit flat satellite RGB. In historical eras (Roman/Medieval/Victorian), fade the modern satellite layer to `0.0` so modern asphalt, car parks, and roofs disappear cleanly onto photographed CC0 PBR turf.
- **True-Polygon OSM + Esri MVT Buildings, Roads & Historic Footprints:** `GET /api/tornus/geo/vectors?lat=<lat>&lon=<lon>&radiusM=900&maxBuildings=2500`
  - Returns **exact multi-vertex building polygons** (`footprint: [{x, z}, ...]`, `levels`, true-to-life `heightMeters`), automatically supplementing incomplete OSM residential areas with surveyed **Esri World Basemap v2 MVT building polygons** (zero missing neighborhoods!), plus classified roads/railways and historic footprints.
- **Whole-Planet Earth Continents & Oceans (Zero "Square Lake" Zoom-Out Artifacts):** `GET /api/tornus/geo/earth?zoom=3`
  - For planetary-scale engines (like `mote.gs`), nest **3 tiers** cleanly so zooming out from a pebble to orbit never breaks into alien desert or clipped rectangular lakes:
    - **Tier 0 (Whole-Planet Earth):** Equirectangular global DEM + ocean bathymetry + global satellite (`Terrarium z3/z4` + `Esri z3/z4`), rotated on the sphere so `(focusLat, focusLon)` sits at the zenith, with continuous planetary ocean shading wherever `altitude <= 0.15 m`.
    - **Tier 1 (Regional 48–64 km DEM + Satellite):** Covers the entire coastal region, straits, islands, and mountain massifs seamlessly.
    - **Tier 2 (Sub-Metre Core LiDAR DTM/DSM + `~0.7 m/px` Satellite):** 1 m bare-earth LiDAR + optional `DSM - DTM` exact laser building heights.

## 2. True 1:1 Scale, Architectural Facades & Geometry Rules (Never Look Like a Toy!)
- **Extrude TRUE 2D Polygons + Procedural PBR Architectural Facades:** Never use bounding-box rectangles and never leave extruded buildings as blank windowless cardboard blocks! Triangulate exact polygons via 2D ear-clipping (with principal-axis pitched roofs on residential blocks), and apply world-space **procedural architectural facade shading** in the fragment shader: multi-storey recessed sash windows (`2.75 m` storey pitch) with Fresnel glass reflections, frames, stone sills/lintels, ground-floor doorways, and photographed CC0 stone/brick/render/slate PBR normal maps (zero extra triangles!).
- **Snap Historic Landmarks to Surveyed OSM Polygons & Authentic Heights:** Always extract tower centroids, town-wall circuits, and fort footprints directly from OSM/Cadw polygons — never hand-estimate offsets. Verify heights against real historical surveys (e.g., curtain wall `11–13 m`, town walls `6–7 m`, residential terraces `5.5–7.5 m`), and keep architectural crenellations/windows to true meter scale (`0.5–0.9 m`).
- **Smooth Continuous Terrain-Draped Ribbon Roads — NEVER Discrete Boxes:** Stamping `5 m` boxes along a road causes stair-stepping on slopes. Instead, resample every polyline at `1.5–2.0 m` intervals, smooth vertical elevation gently above local LiDAR (`+0.08..0.14 m`), and sweep a continuous 4-point cross-section (buried outer-left embankment skirt → left road edge → crowned center → right road edge → buried outer-right skirt) so roads hug hills seamlessly with zero blocky steps.
- **Separate Modern vs. Historical Eras Cleanly:** Do not mix Victorian steam infrastructure and 2026 modern retail/satellite layers in one era; keep `Modern (Satellite + Full OSM)` distinct from historical periods (`Roman`, `Medieval`, `Victorian`).

## 3. Sub-Metre Bare-Earth LiDAR Nesting (HTTP-Range BigTIFF COG)
For 1 m / 0.5 m bare-earth fidelity, stream tiles via HTTP `Range` requests + `node:zlib` from public Cloud Optimized GeoTIFFs (e.g., Welsh Government DataMapWales `wales_dtm_32bit_cog.tif` in native `EPSG:27700`, USGS 3DEP 1 m COGs, or UK EA LiDAR):
- Upload the wide DEM (`r32float`) and nested 1 m LiDAR core (`r32float`) as **sampled textures** (zero storage buffers).
- Blend smoothly inside the LiDAR core (`levels 15–18`) while preserving sub-metre procedural micro-terrain (`levels 19–29`).

## 4. Runtime User-Dropped GIS Datasets (`SPxF` + `/api/tornus/datasets/`)
Any `.geojson`, `.gpx`, `.kml`, `.csv`, `.prj`, or `.wkt` file dropped into Tornus's `SPxF` HUD drawer is simultaneously:
1. Indexed and hot-mounted into a disjoint frozen `SPxF` prefix bank (without invalidating Brain A's code cache).
2. Served verbatim at `/api/tornus/datasets/<bankId>/<filename>` so live app code can fetch and project every surveyed feature directly onto the terrain at runtime.
