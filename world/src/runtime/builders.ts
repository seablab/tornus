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

