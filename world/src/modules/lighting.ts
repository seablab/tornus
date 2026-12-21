import * as THREE from "three";
import type { CascadedSunHandle } from "../runtime/graphics";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";

export const lightingModule: WorldModule = {
  name: "lighting",
  order: 5,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    runtime.graphics.setPreset("outdoor-golden");
    runtime.scene.fog = new THREE.FogExp2("#d6e3ee", 0.0038);

    const rigGroup = new THREE.Group();
    rigGroup.name = "starter_lighting_rig";
    scope.addObject(rigGroup);

    // Subtle sky-to-limestone hemisphere fill (kept restrained so GTAO, 3D SDF crevices & PMREM probe drive contrast!)
    const hemi = new THREE.HemisphereLight("#d6e8fb", "#8e7e67", 0.46);
    hemi.position.set(0, 45, 0);
    rigGroup.add(hemi);

    const sun = new THREE.DirectionalLight("#fff0d4", 3.05);
    sun.position.set(48, 34, 42);
    sun.castShadow = true;
    rigGroup.add(sun);
    rigGroup.add(sun.target);
    sun.target.position.set(0, 0, 0);

    // 3-cascade WebGPU shadows: razor-sharp column flutes & grass contact shadows near player + hills out to 220m
    let csmHandle: CascadedSunHandle | null = null;
    try {
      csmHandle = runtime.graphics.attachCascadedShadows(sun, {
        cascades: 3,
        maxFar: 210,
        lightMargin: 120,
      });
    } catch {
      sun.shadow.mapSize.set(2048, 2048);
      const d = 55;
      sun.shadow.camera.near = 1;
      sun.shadow.camera.far = 180;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.00035;
    }

    scope.onCleanup(() => {
      csmHandle?.dispose();
    });

    runtime.shared.set("sunLight", sun);
    runtime.shared.set("hemiLight", hemi);

    const sunColorMorning = new THREE.Color("#ffd5a4");
    const sunColorNoon = new THREE.Color("#fff7e8");
    const sunColorGolden = new THREE.Color("#ffbe78");
    const fogDay = new THREE.Color("#d6e3ee");
    const fogGolden = new THREE.Color("#e4d4c0");

    let surfaceSunIntensity = sun.intensity;
    let surfaceHemiIntensity = hemi.intensity;
    let currentSunHour = 16.25;

    const applySunHour = (hour: number) => {
      currentSunHour = hour;
      // Map solar hour (6.5 .. 19.0) to realistic solar elevation & azimuth
      const t = THREE.MathUtils.clamp((hour - 6.0) / 13.0, 0.02, 0.98);
      const elevDeg = Math.max(5.5, Math.sin(t * Math.PI) * 58.0);
      const azimDeg = THREE.MathUtils.lerp(82, 258, t);

      const phi = THREE.MathUtils.degToRad(90 - elevDeg);
      const theta = THREE.MathUtils.degToRad(azimDeg);
      const dir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();
      sun.position.copy(dir).multiplyScalar(85);
      sun.updateMatrixWorld();

      const lowSun = 1 - THREE.MathUtils.smoothstep(elevDeg, 8, 34);
      if (hour < 12) {
        sun.color.copy(sunColorNoon).lerp(sunColorMorning, lowSun);
      } else {
        sun.color.copy(sunColorNoon).lerp(sunColorGolden, lowSun);
      }
      surfaceSunIntensity = THREE.MathUtils.lerp(3.35, 2.25, lowSun * 0.75);
      surfaceHemiIntensity = THREE.MathUtils.lerp(0.50, 0.34, lowSun);
      sun.intensity = surfaceSunIntensity;
      hemi.intensity = surfaceHemiIntensity;

      runtime.graphics.setPreset(lowSun > 0.45 ? "outdoor-golden" : "outdoor-daylight");
      runtime.shared.set("sunAngles", { elevDeg, azimDeg, lowSun });

      const skyUpdater = runtime.shared.get("updateStarterSky") as
        | ((elev: number, azim: number, turbidity: number) => void)
        | undefined;
      if (skyUpdater) {
        skyUpdater(elevDeg, azimDeg, THREE.MathUtils.lerp(2.3, 4.4, lowSun));
      }

      const fog = runtime.scene.fog as THREE.FogExp2 | null;
      if (fog && !runtime.isStarterSceneReplaced()) {
        fog.color.copy(fogDay).lerp(fogGolden, lowSun * 0.75);
      }
    };

    // Default late-afternoon Mediterranean golden slant (16:15) for rich raking shadows & warm stone bounce
    applySunHour(16.25);

    scope.addControl({
      id: "starter_sun_hour",
      kind: "slider",
      label: "Sun Hour",
      min: 6.5,
      max: 18.75,
      step: 0.25,
      value: 16.25,
      onChange: (hr) => applySunHour(hr),
    });

    const tmpPos = new THREE.Vector3();
    let hasDistantLight = false;
    let lastLightScan = -1;
    let inHighAltitude = false;

    scope.onUpdate((_dt, elapsed) => {
      // Yield starter sun cleanly whenever a full-world replacement (e.g. GoldenEye Dam) mounts its own DirectionalLight
      const replaced = runtime.shared.get("starterSceneReplaced") as
        | { hideSky?: boolean; hideCourtyard?: boolean }
        | undefined;
      if (replaced?.hideSky) {
        sun.visible = false;
        hemi.intensity = 0.16;
        return;
      }
      if (!sun.visible) {
        sun.visible = true;
        hemi.intensity = surfaceHemiIntensity;
        runtime.scene.fog = new THREE.FogExp2("#d6e3ee", 0.0038);
        applySunHour(currentSunHour);
      }

      const dist = runtime.camera.position.length();
      if (dist <= 115) {
        if (inHighAltitude) {
          inHighAltitude = false;
          sun.intensity = surfaceSunIntensity;
          hemi.intensity = surfaceHemiIntensity;
        }
        return;
      }

      if (!inHighAltitude) {
        inHighAltitude = true;
      }

      if (elapsed - lastLightScan > 0.35) {
        lastLightScan = elapsed;
        hasDistantLight = Boolean(runtime.shared.get("externalSpaceLight"));
        if (!hasDistantLight) {
          runtime.scene.traverse((obj) => {
            if (hasDistantLight || obj === sun || obj === hemi) return;
            if ((obj as THREE.Light).isLight && obj.visible) {
              const light = obj as THREE.Light;
              if (light.intensity > 0.2) {
                light.getWorldPosition(tmpPos);
                if (tmpPos.length() > 500) {
                  hasDistantLight = true;
                }
              }
            }
          });
        }
      }

      const spaceLeave = THREE.MathUtils.smoothstep(dist, 120, 450);
      if (hasDistantLight) {
        sun.intensity = THREE.MathUtils.lerp(surfaceSunIntensity, 0.0, spaceLeave);
        hemi.intensity = THREE.MathUtils.lerp(surfaceHemiIntensity, 0.05, spaceLeave);
      } else {
        sun.intensity = surfaceSunIntensity;
        hemi.intensity = THREE.MathUtils.lerp(surfaceHemiIntensity, Math.min(surfaceHemiIntensity, 0.28), spaceLeave);
      }
    });
  },
};

export default lightingModule;
