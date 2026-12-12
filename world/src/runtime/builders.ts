import * as THREE from "three";

/**
 * Deterministic heightfield for the starter world:
 * - Radius <= 15m from origin: flat stone courtyard (y = 0)
 * - Radius > 15m: gently rolling sunlit meadow hills
 */
export function sampleTerrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const blend = THREE.MathUtils.smoothstep(r, 15, 28);
  const hills =
    Math.sin(x * 0.075) * Math.cos(z * 0.068) * 2.6 +
    Math.sin((x + z) * 0.04) * 1.8 +
    Math.cos(x * 0.16 - z * 0.13) * 0.65;
  return blend * (hills + 0.6);
}

/**
 * Create a crisp procedural canvas texture (great for stone paving, grass, wood, metal without external assets).
 */
export function createProceduralTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  repeat = 1
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  return tex;
}

export interface FloatingLabelHandle {
  sprite: THREE.Sprite;
  update(opts: { title?: string; body?: string; badge?: string; accent?: string }): void;
  dispose(): void;
}

/**
 * Create a high-DPI 3D floating label / speech bubble / Snap decision badge above any NPC or object.
 */
export function createFloatingLabel(initial: {
  title?: string;
  body?: string;
  badge?: string;
  accent?: string;
  width?: number;
}): FloatingLabelHandle {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 260;
  const ctx = canvas.getContext("2d")!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  const worldW = initial.width ?? 2.8;
  sprite.scale.set(worldW, worldW * (canvas.height / canvas.width), 1);

  function wrapLines(text: string, maxWidth: number, maxLines: number): string[] {
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const test = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
        if (lines.length >= maxLines - 1) break;
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
    return lines.slice(0, maxLines);
  }

  function render(opts: { title?: string; body?: string; badge?: string; accent?: string }) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const accent = opts.accent ?? "#63b3ed";
    const pad = 22;
    const x = 14;
    const y = 14;
    const w = canvas.width - 28;
    const h = canvas.height - 28;

    // Frosted card
    ctx.fillStyle = "rgba(13, 18, 28, 0.86)";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 24);
    ctx.fill();
    ctx.stroke();

    let cy = y + pad + 26;
    if (opts.title) {
      ctx.font = "700 30px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(opts.title, x + pad, cy);
    }

    if (opts.badge) {
      ctx.font = "600 22px ui-monospace, SFMono-Regular, Menlo, monospace";
      const bw = Math.min(340, ctx.measureText(opts.badge).width + 26);
      const bx = x + w - pad - bw;
      const by = y + pad - 2;
      ctx.fillStyle = "rgba(99, 179, 237, 0.22)";
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, 38, 12);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e6f4ff";
      ctx.fillText(opts.badge, bx + 13, by + 26, bw - 26);
    }

    cy += 38;
    if (opts.body) {
      ctx.font = "400 26px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
      ctx.fillStyle = "rgba(240, 244, 248, 0.94)";
      const lines = wrapLines(opts.body, w - pad * 2, 4);
      for (const line of lines) {
        ctx.fillText(line, x + pad, cy);
        cy += 34;
      }
    }

    texture.needsUpdate = true;
  }

  render(initial);

  return {
    sprite,
    update: render,
    dispose() {
      texture.dispose();
      material.dispose();
    },
  };
}

/**
 * Create a clean architectural building facade texture (warm brick/concrete + lit windows)
 * so extruded city buildings look crisp instead of flat monochrome blocks.
 */
export function createFacadeTexture(opts?: {
  wallColor?: string;
  windowColor?: string;
  cols?: number;
  rows?: number;
}): THREE.CanvasTexture {
  const wall = opts?.wallColor ?? "#b89f8a";
  const win = opts?.windowColor ?? "#2c3e55";
  const cols = opts?.cols ?? 6;
  const rows = opts?.rows ?? 6;
  return createProceduralTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = wall;
      ctx.fillRect(0, 0, s, s);
      const cw = s / cols;
      const rh = s / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lit = (r * 7 + c * 13) % 5 === 0;
          ctx.fillStyle = lit ? "#f6e0a3" : win;
          ctx.fillRect(c * cw + cw * 0.22, r * rh + rh * 0.22, cw * 0.56, rh * 0.54);
        }
      }
    },
    1
  );
}

/**
 * Ground-accurate 3D extrusion from local (x, z) meters polygon (e.g. OpenStreetMap building footprint).
 * Handles Three.js Shape/ExtrudeGeometry orientation cleanly so buildings sit flush at y = baseY rising upward to baseY + heightMeters.
 */
export function extrudeFootprint(
  footprint: Array<{ x: number; z: number }>,
  heightMeters: number,
  baseY = 0
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  if (footprint.length >= 3) {
    shape.moveTo(footprint[0].x, -footprint[0].z);
    for (let i = 1; i < footprint.length; i++) {
      shape.lineTo(footprint[i].x, -footprint[i].z);
    }
    shape.closePath();
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(1.5, heightMeters),
    bevelEnabled: false,
  });
  geo.rotateX(-Math.PI / 2);
  if (baseY !== 0) geo.translate(0, baseY, 0);
  // Normalize UVs into clean architectural repeats (~1 tile per 8m)
  const uv = geo.attributes.uv;
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * 0.12, uv.getY(i) * 0.12);
    }
    uv.needsUpdate = true;
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Create a color-accurate, fog-immune procedural cloudy sky dome (`SRGBColorSpace`, `toneMapped: false`)
 * so brooding twilight, overcast alpine, sunset, or stormy skies always render at their true target palette
 * without raw-ShaderMaterial linear-vs-sRGB blackout bugs. Follow camera via `dome.position.copy(runtime.camera.position)`.
 */
export function createCloudySkyDome(opts?: {
  topColor?: string;
  horizonColor?: string;
  bottomColor?: string;
  cloudColor?: string;
  cloudOpacity?: number;
  radius?: number;
}): THREE.Mesh {
  const top = opts?.topColor ?? "#263f66";
  const horizon = opts?.horizonColor ?? "#4e6785";
  const bottom = opts?.bottomColor ?? "#1d2a3a";
  const cloud = opts?.cloudColor ?? "#9ab0c9";
  const cloudOpacity = opts?.cloudOpacity ?? 0.34;
  const radius = opts?.radius ?? 880;

  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;

  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0.0, top);
  grad.addColorStop(0.46, horizon);
  grad.addColorStop(0.54, horizon);
  grad.addColorStop(1.0, bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Soft layered atmospheric cloud streaks in upper hemisphere
  ctx.save();
  ctx.globalAlpha = cloudOpacity;
  for (let i = 0; i < 64; i++) {
    const cx = ((i * 197) % 1024);
    const cy = 28 + ((i * 83) % 210);
    const rx = 70 + ((i * 53) % 165);
    const ry = 10 + ((i * 29) % 26);
    const rg = ctx.createRadialGradient(cx, cy, ry * 0.15, cx, cy, rx);
    rg.addColorStop(0, cloud);
    rg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, ((i % 5) - 2) * 0.04, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), mat);
  mesh.name = "tornus_cloudy_sky_dome";
  mesh.renderOrder = -10;
  return mesh;
}

/**
 * Create crisp industrial hazard-stripe texture (red/white or yellow/black diagonal stripes)
 * for concrete checkpoints, bunkers, doors, and barriers.
 */
export function createHazardStripeTexture(opts?: {
  primary?: string;
  secondary?: string;
  stripes?: number;
  repeat?: number;
}): THREE.CanvasTexture {
  const primary = opts?.primary ?? "#9e3333";
  const secondary = opts?.secondary ?? "#b8bcbf";
  const stripes = opts?.stripes ?? 6;
  return createProceduralTexture(
    256,
    (ctx, s) => {
      ctx.fillStyle = secondary;
      ctx.fillRect(0, 0, s, s);
      ctx.fillStyle = primary;
      const step = s / stripes;
      for (let i = -stripes; i < stripes * 2; i++) {
        ctx.beginPath();
        ctx.moveTo(i * step, 0);
        ctx.lineTo((i + 0.48) * step, 0);
        ctx.lineTo((i - 0.52) * step, s);
        ctx.lineTo((i - 1.0) * step, s);
        ctx.closePath();
        ctx.fill();
      }
      // Subtle weathered concrete grime overlay
      ctx.fillStyle = "rgba(25, 28, 32, 0.22)";
      for (let k = 0; k < 220; k++) {
        ctx.fillRect((k * 73) % s, (k * 137) % s, 3, 2);
      }
    },
    opts?.repeat ?? 1
  );
}

