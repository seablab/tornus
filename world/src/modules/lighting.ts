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
  },
};

export default lightingModule;
