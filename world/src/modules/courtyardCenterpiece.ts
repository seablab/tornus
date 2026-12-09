import * as THREE from "three";
import type { ModuleScope, TornusRuntime, WorldModule } from "../runtime/types";

let outerRing: THREE.Mesh | null = null;
let innerRing: THREE.Mesh | null = null;
let coreOrb: THREE.Mesh | null = null;

export const courtyardCenterpieceModule: WorldModule = {
  name: "courtyardCenterpiece",
  order: 20,

  mount(runtime: TornusRuntime, scope: ModuleScope) {
    const group = new THREE.Group();
    group.name = "tornus_lathe_monument";

    const stoneMat = new THREE.MeshStandardMaterial({
      color: "#cfc6b8",
      roughness: 0.72,
      metalness: 0.08,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: "#d4a857",
      roughness: 0.28,
      metalness: 0.86,
    });
    const orbMat = new THREE.MeshStandardMaterial({
      color: "#63b3ed",
      emissive: "#2b6cb0",
      emissiveIntensity: 0.65,
      roughness: 0.18,
      metalness: 0.35,
    });

    const step1 = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 2.35, 0.26, 32), stoneMat);
    step1.position.y = 0.13;
    step1.receiveShadow = true;
    step1.castShadow = true;

    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.15, 0.85, 24), stoneMat);
    plinth.position.y = 0.68;
    plinth.receiveShadow = true;
    plinth.castShadow = true;

    outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.045, 16, 64), brassMat);
    outerRing.position.y = 2.25;
    outerRing.castShadow = true;

    innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.036, 16, 48), brassMat);
    innerRing.position.y = 2.25;
    innerRing.castShadow = true;

    coreOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 2), orbMat);
    coreOrb.position.y = 2.25;
    coreOrb.castShadow = true;

    group.add(step1, plinth, outerRing, innerRing, coreOrb);
    scope.addObject(group);

    scope.onClickObject(coreOrb, () => {
      runtime.audio.playChime(["C5", "E5", "G5", "C6"]);
      runtime.emitEvent("monument_pulsed", "Player activated the central Tornus astrolabe.", coreOrb!.position);
    });
  },

  update(_dt: number, elapsed: number) {
    if (outerRing) {
      outerRing.rotation.y = elapsed * 0.42;
      outerRing.rotation.x = Math.sin(elapsed * 0.31) * 0.35;
    }
    if (innerRing) {
      innerRing.rotation.x = elapsed * 0.65;
      innerRing.rotation.z = elapsed * 0.38;
    }
    if (coreOrb) {
      coreOrb.rotation.y = -elapsed * 0.9;
      coreOrb.position.y = 2.25 + Math.sin(elapsed * 1.8) * 0.08;
    }
  },
};

export default courtyardCenterpieceModule;
