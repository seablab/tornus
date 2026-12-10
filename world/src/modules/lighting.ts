import * as THREE from "three";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";

export const lightingModule: WorldModule = {
  name: "lighting",
  order: 5,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    runtime.scene.fog = new THREE.FogExp2("#cde0ef", 0.0085);

    const hemi = new THREE.HemisphereLight("#d8ecff", "#6e7d5a", 0.85);
    hemi.position.set(0, 40, 0);
    scope.addObject(hemi);

    const sun = new THREE.DirectionalLight("#fff4dd", 2.2);
    sun.position.set(26, 36, 18);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 110;
    const d = 32;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0004;
    scope.addObject(sun);

    runtime.shared.set("sunLight", sun);
    runtime.shared.set("hemiLight", hemi);

    // Automatically cross-fade Earth-surface courtyard lighting down in space whenever a distant space light
    // (e.g. a real Sun PointLight >500m away) is present, so planets show crisp sunlit day/night hemispheres
    // while courtyard surface lighting restores smoothly on descent.
    const tmpPos = new THREE.Vector3();
    let hasDistantLight = false;
    let lastLightScan = -1;
    let inHighAltitude = false;
    let surfaceSunIntensity = sun.intensity;
    let surfaceHemiIntensity = hemi.intensity;

    scope.onUpdate((_dt, elapsed) => {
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
        surfaceSunIntensity = sun.intensity;
        surfaceHemiIntensity = hemi.intensity;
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
        hemi.intensity = THREE.MathUtils.lerp(surfaceHemiIntensity, 0.06, spaceLeave);
      } else {
        sun.intensity = surfaceSunIntensity;
        hemi.intensity = THREE.MathUtils.lerp(surfaceHemiIntensity, Math.min(surfaceHemiIntensity, 0.35), spaceLeave);
      }
    });
  },
};

export default lightingModule;
