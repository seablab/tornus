import * as THREE from "three";
import * as CANNON from "cannon-es";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";
import { createProceduralTexture, sampleTerrainHeight } from "../runtime/builders";

function makeStoneTexture(): THREE.CanvasTexture {
  return createProceduralTexture(
    512,
    (ctx, s) => {
      ctx.fillStyle = "#c9c1b2";
      ctx.fillRect(0, 0, s, s);
      const tile = s / 4;
      for (let gx = 0; gx < 4; gx++) {
        for (let gy = 0; gy < 4; gy++) {
          const shade = 186 + ((gx * 37 + gy * 53) % 24);
          ctx.fillStyle = `rgb(${shade}, ${shade - 6}, ${shade - 16})`;
          ctx.fillRect(gx * tile + 3, gy * tile + 3, tile - 6, tile - 6);
        }
      }
      for (let i = 0; i < 1800; i++) {
        const x = (i * 193) % s;
        const y = (i * 317) % s;
        ctx.fillStyle = i % 2 === 0 ? "rgba(70,64,54,0.08)" : "rgba(255,250,240,0.08)";
        ctx.fillRect(x, y, 2, 2);
      }
    },
    10
  );
}

function makeGrassTexture(): THREE.CanvasTexture {
  return createProceduralTexture(
    512,
    (ctx, s) => {
      ctx.fillStyle = "#5c7d48";
      ctx.fillRect(0, 0, s, s);
      for (let i = 0; i < 5000; i++) {
        const x = (i * 173 + (i >> 3) * 29) % s;
        const y = (i * 257 + (i >> 2) * 41) % s;
        const h = 4 + (i % 7);
        ctx.fillStyle = i % 3 === 0 ? "#6f9354" : i % 3 === 1 ? "#4c6a3b" : "#7b9d5c";
        ctx.fillRect(x, y, 2, h);
      }
    },
    22
  );
}

let motes: THREE.Points | null = null;
let skyDomeRef: THREE.Mesh | null = null;
let skyMatRef: THREE.ShaderMaterial | null = null;
const DAY_BG = new THREE.Color("#b7d4ec");
const SPACE_BG = new THREE.Color("#02040a");
const DAY_FOG = new THREE.Color("#cde0ef");

export const environmentModule: WorldModule = {
  name: "environment",
  order: 10,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    // Rolling meadow terrain
    const terrainGeo = new THREE.PlaneGeometry(180, 180, 96, 96);
    terrainGeo.rotateX(-Math.PI / 2);
    const pos = terrainGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, sampleTerrainHeight(x, z) - 0.02);
    }
    terrainGeo.computeVertexNormals();
    const terrainMat = new THREE.MeshStandardMaterial({
      map: makeGrassTexture(),
      roughness: 0.94,
      metalness: 0.02,
    });
    const terrain = new THREE.Mesh(terrainGeo, terrainMat);
    terrain.receiveShadow = true;
    terrain.name = "meadow_terrain";
    scope.addObject(terrain);
    runtime.shared.set("meadowTerrain", terrain);

    // Flat circular stone courtyard (radius 15m)
    const courtyardGeo = new THREE.CylinderGeometry(15.2, 15.6, 0.24, 64);
    const courtyardMat = new THREE.MeshStandardMaterial({
      map: makeStoneTexture(),
      roughness: 0.85,
      metalness: 0.05,
    });
    const courtyard = new THREE.Mesh(courtyardGeo, courtyardMat);
    courtyard.position.set(0, -0.11, 0);
    courtyard.receiveShadow = true;
    courtyard.name = "stone_courtyard";
    scope.addObject(courtyard);
    runtime.shared.set("courtyardMesh", courtyard);

    // Subtle stone perimeter ring with 8 architectural columns around the courtyard edge
    const pillarMat = new THREE.MeshStandardMaterial({
      color: "#d4cbbd",
      roughness: 0.78,
      metalness: 0.06,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: "#bfb4a3",
      roughness: 0.7,
      metalness: 0.1,
    });
    const pillarRefs: THREE.Group[] = [];
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.cos(angle) * 13.8;
      const pz = Math.sin(angle) * 13.8;

      const pillarGroup = new THREE.Group();
      pillarGroup.name = `courtyard_pillar_${i + 1}`;
      pillarGroup.position.set(px, 0, pz);

      const base = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.4, 1.15), capMat);
      base.position.y = 0.2;
      base.castShadow = true;
      base.receiveShadow = true;

      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.44, 3.6, 16), pillarMat);
      shaft.position.y = 2.2;
      shaft.castShadow = true;
      shaft.receiveShadow = true;

      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.32, 1.1), capMat);
      cap.position.y = 4.16;
      cap.castShadow = true;
      cap.receiveShadow = true;

      pillarGroup.add(base, shaft, cap);
      scope.addObject(pillarGroup);
      pillarRefs.push(pillarGroup);

      // Static physics collider for each pillar
      const body = new CANNON.Body({
        type: CANNON.Body.STATIC,
        shape: new CANNON.Box(new CANNON.Vec3(0.55, 2.2, 0.55)),
        position: new CANNON.Vec3(px, 2.2, pz),
      });
      scope.addBody(body);
    }
    runtime.shared.set("courtyardPillars", pillarRefs);

    // Atmospheric sunlit sky dome (tracks camera near surface and fades cleanly into deep space above 80m altitude)
    const skyGeo = new THREE.SphereGeometry(260, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      transparent: true,
      uniforms: {
        topColor: { value: new THREE.Color("#4f8bd6") },
        horizonColor: { value: new THREE.Color("#d9eaf7") },
        bottomColor: { value: new THREE.Color("#9ab69c") },
        opacity: { value: 1.0 },
      },
      vertexShader: `
        varying vec3 vLocalDir;
        void main() {
          vLocalDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 bottomColor;
        uniform float opacity;
        varying vec3 vLocalDir;
        void main() {
          float h = vLocalDir.y;
          vec3 col = h >= 0.0
            ? mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.65))
            : mix(horizonColor, bottomColor, clamp(-h * 4.0, 0.0, 1.0));
          gl_FragColor = vec4(col, opacity);
        }
      `,
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    skyDome.name = "starter_sky_dome";
    skyDome.renderOrder = -10;
    scope.addObject(skyDome);
    skyDomeRef = skyDome;
    skyMatRef = skyMat;
    runtime.shared.set("skyDome", skyDome);

    // Subtle floating sunlit air motes
    const moteCount = 140;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const a = (i * 2.39996) % (Math.PI * 2);
      const r = 3 + ((i * 7.13) % 24);
      motePos[i * 3] = Math.cos(a) * r;
      motePos[i * 3 + 1] = 0.8 + ((i * 1.37) % 5.5);
      motePos[i * 3 + 2] = Math.sin(a) * r;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({
      color: "#fff8e7",
      size: 0.07,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    motes = new THREE.Points(moteGeo, moteMat);
    motes.name = "ambient_motes";
    scope.addObject(motes);
  },

  update(_dt: number, elapsed: number, runtime: TornusRuntime) {
    const replaced = runtime.shared.get("starterSceneReplaced") as
      | { hideCourtyard?: boolean; hideMeadow?: boolean; hideSky?: boolean }
      | undefined;

    if (motes) {
      motes.visible = !replaced?.hideCourtyard;
      if (motes.visible) {
        motes.rotation.y = elapsed * 0.02;
        motes.position.y = Math.sin(elapsed * 0.45) * 0.12;
      }
    }

    // Seamless atmosphere-to-deep-space transition based on camera distance from courtyard (disabled when a full-world replacement owns atmosphere)
    const dist = runtime.camera.position.length();
    const spaceBlend = replaced ? 0 : THREE.MathUtils.smoothstep(dist, 75, 340);
    runtime.shared.set("spaceBlend", spaceBlend);
    const customSky = Boolean(
      replaced?.hideSky ||
        runtime.shared.get("customAtmosphere") ||
        runtime.scene.userData?.__tornusCustomHdriBg ||
        runtime.scene.background instanceof THREE.Texture
    );
    if (skyDomeRef && skyMatRef) {
      skyDomeRef.position.copy(runtime.camera.position);
      skyMatRef.uniforms.opacity.value = 1 - spaceBlend;
      skyDomeRef.visible = !customSky && spaceBlend < 0.99;
    }
    if (!customSky) {
      const fog = runtime.scene.fog as THREE.FogExp2 | null;
      if (fog) {
        fog.density = 0.0085 * (1 - spaceBlend);
        fog.color.copy(DAY_FOG).lerp(SPACE_BG, spaceBlend);
      }
      if (runtime.scene.background instanceof THREE.Color) {
        runtime.scene.background.copy(DAY_BG).lerp(SPACE_BG, spaceBlend);
      }
    }
    // Hide the flat 180m meadow patch cleanly when replaced or as the camera ascends into low orbit
    const meadow = runtime.shared.get("meadowTerrain") as THREE.Mesh | undefined;
    if (meadow) {
      meadow.visible = !replaced?.hideMeadow && dist < 240;
    }
  },
};

export default environmentModule;
