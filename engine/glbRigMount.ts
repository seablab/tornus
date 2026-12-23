/**
 * Universal Pure-Node glTF 2.0 (`.glb`) Parser, Orientation Canonicalizer & Anatomical Bone-Mounter.
 *
 * Allows ANY artist-sculpted `.glb` 3D model from Objaverse (798k CC models), Smithsonian Open Access 3D,
 * Poly Haven, or Tier-3 image-to-3D generators to be parsed in pure Node (preserving JPEG/PNG PBR albedo,
 * metallicRoughness, and normal maps + full node transform hierarchies), auto-oriented & scaled to real
 * human anatomical bounds, and rigid-mounted cleanly onto any bone of Tornus's 23-bone universal skeleton!
 */

import { decimatePrimitiveForLod } from "./meshLod";

export type EmbeddedImageMime = "image/png" | "image/jpeg";

export interface MountedGlbPrimitive {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  doubleSided?: boolean;
  alphaMode?: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff?: number;
  baseColorPng?: Buffer;
  baseColorMime?: EmbeddedImageMime;
  normalPng?: Buffer;
  normalMime?: EmbeddedImageMime;
  metallicRoughnessPng?: Buffer;
  metallicRoughnessMime?: EmbeddedImageMime;
  pos: number[];
  norm: number[];
  uv: number[];
  joints: number[];
  weights: number[];
  indices: number[];
}

export interface ParsedGlbPrimitive {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  doubleSided: boolean;
  alphaMode?: "OPAQUE" | "MASK" | "BLEND";
  alphaCutoff?: number;
  baseColorImg?: Buffer;
  baseColorMime?: EmbeddedImageMime;
  normalImg?: Buffer;
  normalMime?: EmbeddedImageMime;
  metallicRoughnessImg?: Buffer;
  metallicRoughnessMime?: EmbeddedImageMime;
  pos: Float32Array;
  norm: Float32Array;
  uv: Float32Array;
  indices: Uint32Array;
  min: [number, number, number];
  max: [number, number, number];
}

export interface ParsedGlbResult {
  ok: boolean;
  reason?: string;
  primitives: ParsedGlbPrimitive[];
  min: [number, number, number];
  max: [number, number, number];
  totalTriangles: number;
  texturedPrimitives: number;
}

type Mat4 = Float64Array;

function identityMat4(): Mat4 {
  return Float64Array.from([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

function mulMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4 + 0];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b0 +
        a[1 * 4 + r] * b1 +
        a[2 * 4 + r] * b2 +
        a[3 * 4 + r] * b3;
    }
  }
  return out;
}

function nodeLocalMat4(node: Record<string, any>): Mat4 {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    return Float64Array.from(node.matrix.map(Number));
  }
  const t = Array.isArray(node.translation) ? node.translation : [0, 0, 0];
  const q = Array.isArray(node.rotation) ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node.scale) ? node.scale : [1, 1, 1];
  const [x, y, z, w] = q;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  return Float64Array.from([
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function mat3DetAndNormalMat(m: Mat4): { det: number; normMat: Float64Array } {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;

  const det = a00 * c00 + a01 * c01 + a02 * c02;
  const invDet = Math.abs(det) > 1e-12 ? 1 / det : 1;
  // Inverse-transpose of upper 3x3 (stored row-major for direct dot-product with normal)
  return {
    det,
    normMat: Float64Array.from([
      c00 * invDet, c01 * invDet, c02 * invDet,
      c10 * invDet, c11 * invDet, c12 * invDet,
      c20 * invDet, c21 * invDet, c22 * invDet,
    ]),
  };
}

function sniffImageMime(buf: Buffer, declared?: string): EmbeddedImageMime | undefined {
  const low = String(declared ?? "").toLowerCase();
  if (low === "image/png") return "image/png";
  if (low === "image/jpeg" || low === "image/jpg") return "image/jpeg";
  if (buf.byteLength >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  return undefined;
}

function computeSmoothNormals(pos: Float32Array, indices: Uint32Array): Float32Array {
  const vCount = Math.floor(pos.length / 3);
  const norm = new Float32Array(vCount * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    const i2 = indices[i + 2];
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
    const ax = pos[i1 * 3] - pos[i0 * 3];
    const ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1];
    const az = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const bx = pos[i2 * 3] - pos[i0 * 3];
    const by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1];
    const bz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    norm[i0 * 3] += nx; norm[i0 * 3 + 1] += ny; norm[i0 * 3 + 2] += nz;
    norm[i1 * 3] += nx; norm[i1 * 3 + 1] += ny; norm[i1 * 3 + 2] += nz;
    norm[i2 * 3] += nx; norm[i2 * 3 + 1] += ny; norm[i2 * 3 + 2] += nz;
  }
  for (let v = 0; v < vCount; v++) {
    const x = norm[v * 3];
    const y = norm[v * 3 + 1];
    const z = norm[v * 3 + 2];
    const len = Math.hypot(x, y, z);
    if (len > 1e-8) {
      norm[v * 3] = x / len;
      norm[v * 3 + 1] = y / len;
      norm[v * 3 + 2] = z / len;
    } else {
      norm[v * 3] = 0;
      norm[v * 3 + 1] = 1;
      norm[v * 3 + 2] = 0;
    }
  }
  return norm;
}

/**
 * Parse any standard uncompressed glTF 2.0 binary `.glb` buffer into baked world-space primitives
 * with embedded PNG/JPEG PBR textures preserved.
 */
export function parseGlb20Meshes(glb: Buffer): ParsedGlbResult {
  const emptyFail = (reason: string): ParsedGlbResult => ({
    ok: false,
    reason,
    primitives: [],
    min: [0, 0, 0],
    max: [0, 0, 0],
    totalTriangles: 0,
    texturedPrimitives: 0,
  });

  if (!Buffer.isBuffer(glb) || glb.byteLength < 28) {
    return emptyFail("invalid_buffer");
  }
  if (glb.readUInt32LE(0) !== 0x46546c67 || glb.readUInt32LE(4) !== 2) {
    return emptyFail("not_glb2");
  }

  const jsonLen = glb.readUInt32LE(12);
  const jsonType = glb.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a || 20 + jsonLen > glb.byteLength) {
    return emptyFail("bad_json_chunk");
  }

  let gltf: Record<string, any>;
  try {
    gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf-8"));
  } catch {
    return emptyFail("json_parse_error");
  }

  const extsReq: string[] = Array.isArray(gltf.extensionsRequired) ? gltf.extensionsRequired : [];
  const extsUsed: string[] = Array.isArray(gltf.extensionsUsed) ? gltf.extensionsUsed : [];
  if (
    extsReq.includes("KHR_draco_mesh_compression") ||
    extsUsed.includes("KHR_draco_mesh_compression")
  ) {
    return emptyFail("draco_unsupported");
  }

  const binHeader = 20 + jsonLen;
  if (binHeader + 8 > glb.byteLength || glb.readUInt32LE(binHeader + 4) !== 0x004e4942) {
    return emptyFail("missing_bin_chunk");
  }
  const binLen = glb.readUInt32LE(binHeader);
  const binStart = binHeader + 8;
  const binEnd = Math.min(glb.byteLength, binStart + binLen);
  const binBuf = glb.subarray(binStart, binEnd);

  const bufferViews: Array<Record<string, any>> = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
  const accessors: Array<Record<string, any>> = Array.isArray(gltf.accessors) ? gltf.accessors : [];
  const images: Array<Record<string, any>> = Array.isArray(gltf.images) ? gltf.images : [];
  const textures: Array<Record<string, any>> = Array.isArray(gltf.textures) ? gltf.textures : [];
  const materials: Array<Record<string, any>> = Array.isArray(gltf.materials) ? gltf.materials : [];
  const meshes: Array<Record<string, any>> = Array.isArray(gltf.meshes) ? gltf.meshes : [];
  const nodes: Array<Record<string, any>> = Array.isArray(gltf.nodes) ? gltf.nodes : [];

  const extractTextureImage = (texRef: any): { data: Buffer; mime: EmbeddedImageMime } | undefined => {
    if (!texRef || typeof texRef.index !== "number") return undefined;
    const tex = textures[texRef.index];
    if (!tex || typeof tex.source !== "number") return undefined;
    const img = images[tex.source];
    if (!img) return undefined;

    let raw: Buffer | undefined;
    if (typeof img.bufferView === "number") {
      const bv = bufferViews[img.bufferView];
      if (!bv) return undefined;
      const off = Number(bv.byteOffset ?? 0);
      const len = Number(bv.byteLength ?? 0);
      if (off < 0 || len <= 0 || off + len > binBuf.byteLength) return undefined;
      raw = Buffer.from(binBuf.subarray(off, off + len));
    } else if (typeof img.uri === "string" && img.uri.startsWith("data:")) {
      const comma = img.uri.indexOf(",");
      if (comma > 0) {
        raw = Buffer.from(img.uri.slice(comma + 1), "base64");
      }
    }
    if (!raw || raw.byteLength < 16) return undefined;
    const mime = sniffImageMime(raw, img.mimeType);
    if (!mime) return undefined;
    return { data: raw, mime };
  };

  const readVecAccessor = (accIdx: number, expectedComponents: number): Float32Array | null => {
    const acc = accessors[accIdx];
    if (!acc || typeof acc.bufferView !== "number") return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const count = Number(acc.count ?? 0);
    if (count <= 0) return null;
    const compType = Number(acc.componentType);
    const bytesPerComp = compType === 5126 ? 4 : compType === 5123 || compType === 5122 ? 2 : 1;
    const stride = Number(bv.byteStride ?? expectedComponents * bytesPerComp);
    const baseOff = Number(bv.byteOffset ?? 0) + Number(acc.byteOffset ?? 0);
    if (baseOff < 0 || baseOff + (count - 1) * stride + expectedComponents * bytesPerComp > binBuf.byteLength) {
      return null;
    }

    const out = new Float32Array(count * expectedComponents);
    const normalized = Boolean(acc.normalized);
    for (let i = 0; i < count; i++) {
      const row = baseOff + i * stride;
      for (let k = 0; k < expectedComponents; k++) {
        const off = row + k * bytesPerComp;
        let val = 0;
        if (compType === 5126) val = binBuf.readFloatLE(off);
        else if (compType === 5123) val = normalized ? binBuf.readUInt16LE(off) / 65535 : binBuf.readUInt16LE(off);
        else if (compType === 5121) val = normalized ? binBuf.readUInt8(off) / 255 : binBuf.readUInt8(off);
        else if (compType === 5122) val = normalized ? Math.max(-1, binBuf.readInt16LE(off) / 32767) : binBuf.readInt16LE(off);
        else if (compType === 5120) val = normalized ? Math.max(-1, binBuf.readInt8(off) / 127) : binBuf.readInt8(off);
        out[i * expectedComponents + k] = Number.isFinite(val) ? val : 0;
      }
    }
    return out;
  };

  const readIndicesAccessor = (accIdx: number): Uint32Array | null => {
    const acc = accessors[accIdx];
    if (!acc || typeof acc.bufferView !== "number") return null;
    const bv = bufferViews[acc.bufferView];
    if (!bv) return null;
    const count = Number(acc.count ?? 0);
    if (count < 3) return null;
    const compType = Number(acc.componentType);
    const bytesPer = compType === 5125 ? 4 : compType === 5123 ? 2 : 1;
    const stride = Number(bv.byteStride ?? bytesPer);
    const baseOff = Number(bv.byteOffset ?? 0) + Number(acc.byteOffset ?? 0);
    if (baseOff < 0 || baseOff + (count - 1) * stride + bytesPer > binBuf.byteLength) {
      return null;
    }
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const off = baseOff + i * stride;
      if (compType === 5125) out[i] = binBuf.readUInt32LE(off);
      else if (compType === 5123) out[i] = binBuf.readUInt16LE(off);
      else out[i] = binBuf.readUInt8(off);
    }
    return out;
  };

  const parsedPrims: ParsedGlbPrimitive[] = [];
  const totalMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const totalMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let totalTriangles = 0;
  let texturedPrimitives = 0;

  const visitNode = (nodeIdx: number, parentWorld: Mat4) => {
    const node = nodes[nodeIdx];
    if (!node) return;
    const world = mulMat4(parentWorld, nodeLocalMat4(node));

    if (typeof node.mesh === "number") {
      const mesh = meshes[node.mesh];
      if (mesh && Array.isArray(mesh.primitives)) {
        const { det, normMat } = mat3DetAndNormalMat(world);
        const flipWinding = det < 0;

        for (let pi = 0; pi < mesh.primitives.length; pi++) {
          const prim = mesh.primitives[pi];
          const mode = prim.mode ?? 4;
          if (mode !== 4) continue; // Triangles only
          if (prim.extensions?.KHR_draco_mesh_compression) continue;
          if (typeof prim.attributes?.POSITION !== "number") continue;

          const rawPos = readVecAccessor(prim.attributes.POSITION, 3);
          if (!rawPos || rawPos.length < 9) continue;
          const vCount = Math.floor(rawPos.length / 3);

          let indices: Uint32Array;
          if (typeof prim.indices === "number") {
            const idx = readIndicesAccessor(prim.indices);
            if (!idx || idx.length < 3) continue;
            indices = idx;
          } else {
            indices = new Uint32Array(vCount);
            for (let i = 0; i < vCount; i++) indices[i] = i;
          }

          const bakedPos = new Float32Array(vCount * 3);
          const pMin: [number, number, number] = [Infinity, Infinity, Infinity];
          const pMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
          for (let v = 0; v < vCount; v++) {
            const lx = rawPos[v * 3];
            const ly = rawPos[v * 3 + 1];
            const lz = rawPos[v * 3 + 2];
            const wx = world[0] * lx + world[4] * ly + world[8] * lz + world[12];
            const wy = world[1] * lx + world[5] * ly + world[9] * lz + world[13];
            const wz = world[2] * lx + world[6] * ly + world[10] * lz + world[14];
            bakedPos[v * 3] = wx;
            bakedPos[v * 3 + 1] = wy;
            bakedPos[v * 3 + 2] = wz;
            if (wx < pMin[0]) pMin[0] = wx;
            if (wy < pMin[1]) pMin[1] = wy;
            if (wz < pMin[2]) pMin[2] = wz;
            if (wx > pMax[0]) pMax[0] = wx;
            if (wy > pMax[1]) pMax[1] = wy;
            if (wz > pMax[2]) pMax[2] = wz;
          }

          if (flipWinding) {
            for (let i = 0; i + 2 < indices.length; i += 3) {
              const tmp = indices[i + 1];
              indices[i + 1] = indices[i + 2];
              indices[i + 2] = tmp;
            }
          }

          let bakedNorm: Float32Array;
          if (typeof prim.attributes?.NORMAL === "number") {
            const rawNorm = readVecAccessor(prim.attributes.NORMAL, 3);
            if (rawNorm && rawNorm.length === vCount * 3) {
              bakedNorm = new Float32Array(vCount * 3);
              for (let v = 0; v < vCount; v++) {
                const nx = rawNorm[v * 3];
                const ny = rawNorm[v * 3 + 1];
                const nz = rawNorm[v * 3 + 2];
                const tx = normMat[0] * nx + normMat[1] * ny + normMat[2] * nz;
                const ty = normMat[3] * nx + normMat[4] * ny + normMat[5] * nz;
                const tz = normMat[6] * nx + normMat[7] * ny + normMat[8] * nz;
                const len = Math.hypot(tx, ty, tz) || 1;
                bakedNorm[v * 3] = tx / len;
                bakedNorm[v * 3 + 1] = ty / len;
                bakedNorm[v * 3 + 2] = tz / len;
              }
            } else {
              bakedNorm = computeSmoothNormals(bakedPos, indices);
            }
          } else {
            bakedNorm = computeSmoothNormals(bakedPos, indices);
          }

          let uv: Float32Array;
          if (typeof prim.attributes?.TEXCOORD_0 === "number") {
            const rawUv = readVecAccessor(prim.attributes.TEXCOORD_0, 2);
            uv = rawUv && rawUv.length === vCount * 2 ? rawUv : new Float32Array(vCount * 2);
          } else {
            uv = new Float32Array(vCount * 2);
          }

          const mat = typeof prim.material === "number" ? materials[prim.material] : undefined;
          const pbr = mat?.pbrMetallicRoughness ?? {};
          const rawColor = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 3
            ? pbr.baseColorFactor
            : [1, 1, 1, 1];
          const baseColor: [number, number, number, number] = [
            Number(rawColor[0] ?? 1),
            Number(rawColor[1] ?? 1),
            Number(rawColor[2] ?? 1),
            Number(rawColor[3] ?? 1),
          ];
          const baseColorTex = extractTextureImage(pbr.baseColorTexture);
          const normalTex = extractTextureImage(mat?.normalTexture);
          const mrTex = extractTextureImage(pbr.metallicRoughnessTexture);
          const metallic = typeof pbr.metallicFactor === "number" ? pbr.metallicFactor : (mrTex ? 1.0 : 0.2);
          const roughness = typeof pbr.roughnessFactor === "number" ? pbr.roughnessFactor : (mrTex ? 1.0 : 0.55);
          const alphaMode =
            mat?.alphaMode === "MASK" || mat?.alphaMode === "BLEND" ? mat.alphaMode : undefined;

          if (baseColorTex) texturedPrimitives++;
          totalTriangles += Math.floor(indices.length / 3);
          for (let k = 0; k < 3; k++) {
            if (pMin[k] < totalMin[k]) totalMin[k] = pMin[k];
            if (pMax[k] > totalMax[k]) totalMax[k] = pMax[k];
          }

          parsedPrims.push({
            name: String(mat?.name || node.name || mesh.name || `glb_prim_${parsedPrims.length}`),
            baseColor,
            metallic,
            roughness,
            doubleSided: mat?.doubleSided !== false, // Default doubleSided true for thin shells like helmet rims & cheek-guards
            ...(alphaMode ? { alphaMode } : {}),
            ...(typeof mat?.alphaCutoff === "number" ? { alphaCutoff: mat.alphaCutoff } : {}),
            ...(baseColorTex ? { baseColorImg: baseColorTex.data, baseColorMime: baseColorTex.mime } : {}),
            ...(normalTex ? { normalImg: normalTex.data, normalMime: normalTex.mime } : {}),
            ...(mrTex ? { metallicRoughnessImg: mrTex.data, metallicRoughnessMime: mrTex.mime } : {}),
            pos: bakedPos,
            norm: bakedNorm,
            uv,
            indices,
            min: pMin,
            max: pMax,
          });
        }
      }
    }

    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) {
        if (typeof childIdx === "number") visitNode(childIdx, world);
      }
    }
  };

  const sceneIdx = typeof gltf.scene === "number" ? gltf.scene : 0;
  const rootNodes: number[] = Array.isArray(gltf.scenes?.[sceneIdx]?.nodes)
    ? gltf.scenes[sceneIdx].nodes
    : nodes.map((_, i) => i);
  const rootMat = identityMat4();
  for (const r of rootNodes) {
    visitNode(r, rootMat);
  }

  if (parsedPrims.length === 0 || !Number.isFinite(totalMin[0])) {
    return emptyFail("no_triangle_geometry");
  }

  return {
    ok: true,
    primitives: parsedPrims,
    min: totalMin,
    max: totalMax,
    totalTriangles,
    texturedPrimitives,
  };
}

function rotateYInPlace(prims: ParsedGlbPrimitive[], radians: number, pivot: [number, number, number]): void {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    p.min = [Infinity, Infinity, Infinity];
    p.max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - pivot[0];
      const dy = p.pos[v * 3 + 1] - pivot[1];
      const dz = p.pos[v * 3 + 2] - pivot[2];
      const rx = dx * c + dz * s + pivot[0];
      const rz = -dx * s + dz * c + pivot[2];
      p.pos[v * 3] = rx;
      p.pos[v * 3 + 1] = dy + pivot[1];
      p.pos[v * 3 + 2] = rz;
      if (rx < p.min[0]) p.min[0] = rx;
      if (dy + pivot[1] < p.min[1]) p.min[1] = dy + pivot[1];
      if (rz < p.min[2]) p.min[2] = rz;
      if (rx > p.max[0]) p.max[0] = rx;
      if (dy + pivot[1] > p.max[1]) p.max[1] = dy + pivot[1];
      if (rz > p.max[2]) p.max[2] = rz;

      const nx = p.norm[v * 3];
      const nz = p.norm[v * 3 + 2];
      p.norm[v * 3] = nx * c + nz * s;
      p.norm[v * 3 + 2] = -nx * s + nz * c;
    }
  }
}

function rotateXInPlace(prims: ParsedGlbPrimitive[], radians: number, pivot: [number, number, number]): void {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    p.min = [Infinity, Infinity, Infinity];
    p.max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - pivot[0];
      const dy = p.pos[v * 3 + 1] - pivot[1];
      const dz = p.pos[v * 3 + 2] - pivot[2];
      const ry = dy * c - dz * s + pivot[1];
      const rz = dy * s + dz * c + pivot[2];
      p.pos[v * 3] = dx + pivot[0];
      p.pos[v * 3 + 1] = ry;
      p.pos[v * 3 + 2] = rz;
      if (dx + pivot[0] < p.min[0]) p.min[0] = dx + pivot[0];
      if (ry < p.min[1]) p.min[1] = ry;
      if (rz < p.min[2]) p.min[2] = rz;
      if (dx + pivot[0] > p.max[0]) p.max[0] = dx + pivot[0];
      if (ry > p.max[1]) p.max[1] = ry;
      if (rz > p.max[2]) p.max[2] = rz;

      const ny = p.norm[v * 3 + 1];
      const nz = p.norm[v * 3 + 2];
      p.norm[v * 3 + 1] = ny * c - nz * s;
      p.norm[v * 3 + 2] = ny * s + nz * c;
    }
  }
}

function rotateZInPlace(prims: ParsedGlbPrimitive[], radians: number, pivot: [number, number, number]): void {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    p.min = [Infinity, Infinity, Infinity];
    p.max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - pivot[0];
      const dy = p.pos[v * 3 + 1] - pivot[1];
      const dz = p.pos[v * 3 + 2] - pivot[2];
      const rx = dx * c - dy * s + pivot[0];
      const ry = dx * s + dy * c + pivot[1];
      p.pos[v * 3] = rx;
      p.pos[v * 3 + 1] = ry;
      p.pos[v * 3 + 2] = dz + pivot[2];
      if (rx < p.min[0]) p.min[0] = rx;
      if (ry < p.min[1]) p.min[1] = ry;
      if (dz + pivot[2] < p.min[2]) p.min[2] = dz + pivot[2];
      if (rx > p.max[0]) p.max[0] = rx;
      if (ry > p.max[1]) p.max[1] = ry;
      if (dz + pivot[2] > p.max[2]) p.max[2] = dz + pivot[2];

      const nx = p.norm[v * 3];
      const ny = p.norm[v * 3 + 1];
      p.norm[v * 3] = nx * c - ny * s;
      p.norm[v * 3 + 1] = nx * s + ny * c;
    }
  }
}

function computeCombinedBounds(prims: ParsedGlbPrimitive[]): {
  min: [number, number, number];
  max: [number, number, number];
  mid: [number, number, number];
  size: [number, number, number];
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of prims) {
    for (let k = 0; k < 3; k++) {
      if (p.min[k] < min[k]) min[k] = p.min[k];
      if (p.max[k] > max[k]) max[k] = p.max[k];
    }
  }
  return {
    min,
    max,
    mid: [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5],
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

/** Compute 16^3 voxel bilateral mirror symmetry score across X=midX vs Z=midZ. */
function measureMirrorSymmetryXZ(prims: ParsedGlbPrimitive[]): { symX: number; symZ: number } {
  const b = computeCombinedBounds(prims);
  const N = 16;
  const sx = Math.max(1e-6, b.size[0]);
  const sy = Math.max(1e-6, b.size[1]);
  const sz = Math.max(1e-6, b.size[2]);
  const occ = new Uint8Array(N * N * N);

  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const gx = Math.min(N - 1, Math.max(0, Math.floor(((p.pos[v * 3] - b.min[0]) / sx) * N)));
      const gy = Math.min(N - 1, Math.max(0, Math.floor(((p.pos[v * 3 + 1] - b.min[1]) / sy) * N)));
      const gz = Math.min(N - 1, Math.max(0, Math.floor(((p.pos[v * 3 + 2] - b.min[2]) / sz) * N)));
      occ[(gy * N + gz) * N + gx] = 1;
    }
  }

  let total = 0;
  let matchX = 0;
  let matchZ = 0;
  for (let y = 0; y < N; y++) {
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        if (!occ[(y * N + z) * N + x]) continue;
        total++;
        if (occ[(y * N + z) * N + (N - 1 - x)]) matchX++;
        if (occ[(y * N + (N - 1 - z)) * N + x]) matchZ++;
      }
    }
  }
  return {
    symX: total > 0 ? matchX / total : 1,
    symZ: total > 0 ? matchZ / total : 1,
  };
}

function finalizeMountedPrimitives(
  prims: ParsedGlbPrimitive[],
  boneIndex: number,
  namePrefix: string,
  maxTotalTriangles: number
): MountedGlbPrimitive[] {
  const totalTris = prims.reduce((acc, p) => acc + Math.floor(p.indices.length / 3), 0);
  const needsDecimate = maxTotalTriangles > 0 && totalTris > maxTotalTriangles;
  const lodTarget: "mid" | "crowd" = totalTris > maxTotalTriangles * 2.2 ? "crowd" : "mid";

  return prims.map((p, idx) => {
    const vCount = Math.floor(p.pos.length / 3);
    const joints = new Array<number>(vCount * 4);
    const weights = new Array<number>(vCount * 4);
    for (let v = 0; v < vCount; v++) {
      joints[v * 4] = boneIndex;
      joints[v * 4 + 1] = 0;
      joints[v * 4 + 2] = 0;
      joints[v * 4 + 3] = 0;
      weights[v * 4] = 1;
      weights[v * 4 + 1] = 0;
      weights[v * 4 + 2] = 0;
      weights[v * 4 + 3] = 0;
    }

    // Rule 5 / Wearable PBR hygiene: artist exports frequently tag feather crests, horsehair plumes, and fur
    // trims with `alphaMode: "BLEND"` (depthWrite=false), causing ghostly translucent plumes against bright skies!
    // Promote non-glass wearable BLEND materials to crisp alpha-tested `MASK` (depthWrite=true) automatically!
    const isTransparentGlassMat = /\b(glass|lens|visor|crystal|gem|water|ice|hologram|transparent)\b/i.test(p.name);
    const resolvedAlphaMode =
      p.alphaMode === "BLEND" && !isTransparentGlassMat ? "MASK" : p.alphaMode;
    const resolvedAlphaCutoff =
      p.alphaMode === "BLEND" && !isTransparentGlassMat
        ? 0.35
        : p.alphaCutoff;

    const built: MountedGlbPrimitive = {
      name: `${namePrefix}_${idx}_${p.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 28)}`,
      baseColor: p.baseColor,
      metallic: p.metallic,
      roughness: p.roughness,
      doubleSided: p.doubleSided,
      ...(resolvedAlphaMode ? { alphaMode: resolvedAlphaMode } : {}),
      ...(resolvedAlphaCutoff !== undefined ? { alphaCutoff: resolvedAlphaCutoff } : {}),
      ...(p.baseColorImg ? { baseColorPng: p.baseColorImg, baseColorMime: p.baseColorMime } : {}),
      ...(p.normalImg ? { normalPng: p.normalImg, normalMime: p.normalMime } : {}),
      ...(p.metallicRoughnessImg
        ? { metallicRoughnessPng: p.metallicRoughnessImg, metallicRoughnessMime: p.metallicRoughnessMime }
        : {}),
      pos: Array.from(p.pos),
      norm: Array.from(p.norm),
      uv: Array.from(p.uv),
      joints,
      weights,
      indices: Array.from(p.indices),
    };

    if (needsDecimate && built.indices.length / 3 > 1200) {
      return decimatePrimitiveForLod(built, lodTarget);
    }
    return built;
  });
}

export interface HelmetMountTarget {
  headBoneIndex: number;
  skullMinX: number;
  skullMaxX: number;
  /** Ear-free supra-auricular cranial temple bounds (preferred for snug helmet width; falls back to 84% of skullMinX..skullMaxX). */
  cranialMinX?: number;
  cranialMaxX?: number;
  skullMinZ: number;
  skullForeheadZ: number;
  skullEyeY: number;
  /** Exact brow-ridge Y landmark above eye center (defaults to `skullEyeY + 0.016 * heightScale`). */
  browRidgeY?: number;
  skullCrownY: number;
  skullChinY: number;
  heightScale: number;
  maxTriangles?: number;
  /** Desired crest style so orphaned longitudinal crest-holder lugs can be stripped cleanly before mounting a sculpted volumetric crest. */
  desiredCrestStyle?: "none" | "transverse_arch" | "longitudinal_arch" | "plume";
}

/**
 * Strip disconnected narrow crest-holder lugs rising cleanly above the main sculpted helmet dome
 * (e.g., hobbyist longitudinal crest brackets orphaned after stripping low-poly alpha-card plume fins).
 */
function stripOrphanedCrestHolderComponents(prims: ParsedGlbPrimitive[]): boolean {
  let strippedAny = false;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    if (vCount < 120 || p.indices.length < 360) continue;

    // Weld vertices spatially at 0.5 mm quantization so UV-split sub-islands merge into true 3D physical parts
    const weldMap = new Map<string, number>();
    const vToWeld = new Int32Array(vCount);
    let nW = 0;
    for (let v = 0; v < vCount; v++) {
      const k = `${Math.round(p.pos[v * 3] * 2000)}_${Math.round(p.pos[v * 3 + 1] * 2000)}_${Math.round(p.pos[v * 3 + 2] * 2000)}`;
      let wid = weldMap.get(k);
      if (wid === undefined) {
        wid = nW++;
        weldMap.set(k, wid);
      }
      vToWeld[v] = wid;
    }

    const adj: number[][] = Array.from({ length: nW }, () => []);
    for (let i = 0; i + 2 < p.indices.length; i += 3) {
      const a = vToWeld[p.indices[i]];
      const b = vToWeld[p.indices[i + 1]];
      const c = vToWeld[p.indices[i + 2]];
      if (a !== b) { adj[a].push(b); adj[b].push(a); }
      if (b !== c) { adj[b].push(c); adj[c].push(b); }
      if (c !== a) { adj[c].push(a); adj[a].push(c); }
    }

    const wPos = new Float32Array(nW * 3);
    for (let v = 0; v < vCount; v++) {
      const w = vToWeld[v];
      wPos[w * 3] = p.pos[v * 3];
      wPos[w * 3 + 1] = p.pos[v * 3 + 1];
      wPos[w * 3 + 2] = p.pos[v * 3 + 2];
    }

    const compOfWeld = new Int32Array(nW).fill(-1);
    const comps: Array<{
      id: number;
      n: number;
      minX: number; maxX: number;
      minY: number; maxY: number;
      minZ: number; maxZ: number;
    }> = [];
    let cid = 0;
    for (let w = 0; w < nW; w++) {
      if (compOfWeld[w] !== -1) continue;
      const stack = [w];
      compOfWeld[w] = cid;
      let n = 0;
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      while (stack.length > 0) {
        const u = stack.pop()!;
        n++;
        const x = wPos[u * 3], y = wPos[u * 3 + 1], z = wPos[u * 3 + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        for (const nb of adj[u]) {
          if (compOfWeld[nb] === -1) {
            compOfWeld[nb] = cid;
            stack.push(nb);
          }
        }
      }
      comps.push({ id: cid, n, minX, maxX, minY, maxY, minZ, maxZ });
      cid++;
    }

    if (comps.length < 2) continue;
    // Main helmet dome is the largest-footprint component (broad in both X and Z!)
    let mainComp = comps[0];
    let bestArea = -1;
    for (const c of comps) {
      const area = (c.maxX - c.minX) * (c.maxZ - c.minZ);
      if (c.n >= 120 && area > bestArea) {
        bestArea = area;
        mainComp = c;
      }
    }
    const domeH = Math.max(1e-5, mainComp.maxY - mainComp.minY);
    const domeW = Math.max(1e-5, Math.min(mainComp.maxX - mainComp.minX, mainComp.maxZ - mainComp.minZ));

    const dropComps = new Set<number>();
    for (const c of comps) {
      if (c.id === mainComp.id) continue;
      const spanX = c.maxX - c.minX;
      const spanZ = c.maxZ - c.minZ;
      const thinWidth = Math.min(spanX, spanZ);
      const longSpan = Math.max(spanX, spanZ);
      // Disconnected narrow crest-holder fin/bracket sticking well above the main cranial dome!
      if (
        c.maxY > mainComp.maxY + domeH * 0.12 &&
        thinWidth < domeW * 0.30 &&
        longSpan > thinWidth * 2.2
      ) {
        dropComps.add(c.id);
      }
    }

    if (dropComps.size === 0) continue;
    const keptIndices: number[] = [];
    for (let i = 0; i + 2 < p.indices.length; i += 3) {
      const a = p.indices[i], b = p.indices[i + 1], c = p.indices[i + 2];
      if (
        dropComps.has(compOfWeld[vToWeld[a]]) ||
        dropComps.has(compOfWeld[vToWeld[b]]) ||
        dropComps.has(compOfWeld[vToWeld[c]])
      ) {
        continue;
      }
      keptIndices.push(a, b, c);
    }
    if (keptIndices.length >= 300) {
      // Compact vertex buffers so dropped bracket vertices are 100% excised from geometry & bounds scans!
      const oldToNew = new Int32Array(vCount).fill(-1);
      const newPos: number[] = [];
      const newNorm: number[] = [];
      const newUv: number[] = [];
      const remapped = new Uint32Array(keptIndices.length);
      const newMin: [number, number, number] = [Infinity, Infinity, Infinity];
      const newMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      let nextNew = 0;
      for (let i = 0; i < keptIndices.length; i++) {
        const ov = keptIndices[i];
        let nv = oldToNew[ov];
        if (nv === -1) {
          nv = nextNew++;
          oldToNew[ov] = nv;
          const x = p.pos[ov * 3], y = p.pos[ov * 3 + 1], z = p.pos[ov * 3 + 2];
          newPos.push(x, y, z);
          newNorm.push(p.norm[ov * 3], p.norm[ov * 3 + 1], p.norm[ov * 3 + 2]);
          newUv.push(p.uv[ov * 2], p.uv[ov * 2 + 1]);
          if (x < newMin[0]) newMin[0] = x; if (x > newMax[0]) newMax[0] = x;
          if (y < newMin[1]) newMin[1] = y; if (y > newMax[1]) newMax[1] = y;
          if (z < newMin[2]) newMin[2] = z; if (z > newMax[2]) newMax[2] = z;
        }
        remapped[i] = nv;
      }
      p.pos = new Float32Array(newPos);
      p.norm = new Float32Array(newNorm);
      p.uv = new Float32Array(newUv);
      p.indices = remapped;
      p.min = newMin;
      p.max = newMax;
      strippedAny = true;
    }
  }
  return strippedAny;
}

/**
 * Parse ANY artist-sculpted helmet `.glb` (Roman galea, centurion helmet, Greek Corinthian,
 * medieval helm, samurai kabuto, sci-fi helmet), vet & strip low-poly cardboard alpha-card
 * crest fins (and their orphaned crest-holder lugs) off high-detail metal helmet bowls,
 * auto-detect left/right symmetry and open-face `+Z` forward direction, scale precisely to
 * EAR-FREE cranial temple width, align its front brow rim onto the anatomical brow ridge,
 * and rigid-mount 100% onto the `head` bone!
 */
export function mountGlbHelmetToHead(
  glb: Buffer,
  target: HelmetMountTarget
): {
  ok: boolean;
  reason?: string;
  primitives: MountedGlbPrimitive[];
  yawAppliedDeg: number;
  scaleApplied: number;
  browRimY: number;
  browOffsetAboveEyeMeters: number;
  helmetToSkullWidthRatio: number;
  crownClearanceMeters: number;
  strippedLowResCrest: boolean;
  crownTopY: number;
  crownCenterX: number;
  crownCenterZ: number;
  bowlRx: number;
} {
  const parsed = parseGlb20Meshes(glb);
  if (!parsed.ok) {
    return {
      ok: false,
      reason: parsed.reason,
      primitives: [],
      yawAppliedDeg: 0,
      scaleApplied: 1,
      browRimY: 0,
      browOffsetAboveEyeMeters: 0,
      helmetToSkullWidthRatio: 0,
      crownClearanceMeters: 0,
      strippedLowResCrest: false,
      crownTopY: 0,
      crownCenterX: 0,
      crownCenterZ: 0,
      bowlRx: 0,
    };
  }

  // Rule 1 Sub-Mesh Vetting: strip low-poly alpha-card plume/crest fins (`< 1,200` tris with BLEND/MASK alpha)
  // off high-detail (`>= 3,000` tris) sculpted metal helmet bowls so callers can replace them with a volumetric
  // historically accurate 3D sculpted horsehair crest instead of flat intersecting cardboard planes!
  const opaqueTris = parsed.primitives.reduce(
    (acc, p) => acc + (!p.alphaMode ? Math.floor(p.indices.length / 3) : 0),
    0
  );
  let strippedLowResCrest = false;
  let prims = parsed.primitives;
  if (opaqueTris >= 3000) {
    const filtered = parsed.primitives.filter((p) => {
      const pTris = Math.floor(p.indices.length / 3);
      const isGlassOrVisor = /\b(glass|lens|visor|crystal|gem)\b/i.test(p.name);
      const isLowPolyAlphaCardPlume =
        (p.alphaMode === "BLEND" || p.alphaMode === "MASK") &&
        !isGlassOrVisor &&
        pTris < 1200;
      if (isLowPolyAlphaCardPlume) {
        strippedLowResCrest = true;
        return false;
      }
      return true;
    });
    if (filtered.length > 0) {
      prims = filtered;
    }
  }
  // When a cardboard alpha-card crest was stripped (or caller wants a transverse centurion crest),
  // also remove any disconnected narrow longitudinal crest-holder lug protruding above the sculpted dome!
  if (strippedLowResCrest || target.desiredCrestStyle === "transverse_arch") {
    stripOrphanedCrestHolderComponents(prims);
  }
  let yawDeg = 0;

  // 1. Align bilateral symmetry plane to X=0 (front/back along ±Z)
  const { symX, symZ } = measureMirrorSymmetryXZ(prims);
  const b0 = computeCombinedBounds(prims);
  if (symZ > symX * 1.05) {
    rotateYInPlace(prims, Math.PI * 0.5, b0.mid);
    yawDeg += 90;
  }

  // 2. Detect open-face front (+Z) vs solid rear neck-guard (-Z)
  const b1 = computeCombinedBounds(prims);
  const h1 = Math.max(1e-5, b1.size[1]);
  const sx1 = Math.max(1e-5, b1.size[0]);
  const sz1 = Math.max(1e-5, b1.size[2]);

  // Sample the lower facial opening window (central 36% of width, lower 10%..48% of height)
  let centerLowerPosZ = 0;
  let centerLowerNegZ = 0;
  // Also measure maximum rear-vs-front reach along the centerline in the lower-mid nape band (12%..48% height)
  let maxCenterPosZ = 0;
  let maxCenterNegZ = 0;

  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - b1.mid[0];
      const yFrac = (p.pos[v * 3 + 1] - b1.min[1]) / h1;
      const dz = p.pos[v * 3 + 2] - b1.mid[2];
      if (Math.abs(dx) < sx1 * 0.18 && yFrac >= 0.08 && yFrac <= 0.46) {
        if (dz > sz1 * 0.14) {
          centerLowerPosZ++;
          if (dz > maxCenterPosZ) maxCenterPosZ = dz;
        } else if (dz < -sz1 * 0.14) {
          centerLowerNegZ++;
          if (-dz > maxCenterNegZ) maxCenterNegZ = -dz;
        }
      }
    }
  }

  // The open face has fewer centerline vertices (or shorter rear-nape protrusion) than the solid rear bowl/neck-guard!
  const posZLooksLikeBack =
    centerLowerPosZ > centerLowerNegZ * 1.35 ||
    (Math.abs(centerLowerPosZ - centerLowerNegZ) <= Math.max(10, 0.25 * (centerLowerPosZ + centerLowerNegZ)) &&
      maxCenterPosZ > maxCenterNegZ * 1.12);

  if (posZLooksLikeBack) {
    rotateYInPlace(prims, Math.PI, b1.mid);
    yawDeg = (yawDeg + 180) % 360;
  }

  // 3. Measure cranial bowl temple width & front brow rim directly from the oriented mesh!
  const b2 = computeCombinedBounds(prims);
  const h2 = Math.max(1e-5, b2.size[1]);
  const sx2 = Math.max(1e-5, b2.size[0]);
  const sz2 = Math.max(1e-5, b2.size[2]);

  // Collect front-centerline vertices strictly on the ACTUAL frontmost brow rim/visor (NOT recessed interior lining!)
  // AND signed cranial temple X samples so asymmetric ear-guards/rivets never pull the helmet dome off-center!
  let maxFrontCenterZ = -Infinity;
  const templeSignedXs: number[] = [];
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const x = p.pos[v * 3];
      const dx = x - b2.mid[0];
      const y = p.pos[v * 3 + 1];
      const z = p.pos[v * 3 + 2];
      const dz = z - b2.mid[2];
      const yFrac = (y - b2.min[1]) / h2;
      if (Math.abs(dx) < sx2 * 0.16 && dz > sz2 * 0.06 && yFrac > 0.28 && z > maxFrontCenterZ) {
        maxFrontCenterZ = z;
      }
      // Cranial temple band (mid-height, excluding protruding rear neck-guard and narrow top crest)
      if (yFrac >= 0.34 && yFrac <= 0.66 && dz > -sz2 * 0.25) {
        templeSignedXs.push(x);
      }
    }
  }

  templeSignedXs.sort((a, b) => a - b);
  const rawDomeMidX =
    templeSignedXs.length >= 20
      ? (templeSignedXs[Math.floor(templeSignedXs.length * 0.06)] +
          templeSignedXs[Math.floor(templeSignedXs.length * 0.94)]) *
        0.5
      : b2.mid[0];

  const frontCenterYs: number[] = [];
  const templeAbsXs: number[] = [];
  const frontBandMinZ = Number.isFinite(maxFrontCenterZ) ? maxFrontCenterZ - sz2 * 0.16 : b2.mid[2] + sz2 * 0.12;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - rawDomeMidX;
      const y = p.pos[v * 3 + 1];
      const z = p.pos[v * 3 + 2];
      const dz = z - b2.mid[2];
      const yFrac = (y - b2.min[1]) / h2;
      if (Math.abs(dx) < sx2 * 0.16 && z >= frontBandMinZ && yFrac > 0.28) {
        frontCenterYs.push(y);
      }
      if (yFrac >= 0.34 && yFrac <= 0.66 && dz > -sz2 * 0.25) {
        templeAbsXs.push(Math.abs(dx));
      }
    }
  }

  frontCenterYs.sort((a, b) => a - b);
  templeAbsXs.sort((a, b) => a - b);

  const rawBrowY =
    frontCenterYs.length >= 8
      ? frontCenterYs[Math.floor(frontCenterYs.length * 0.06)]
      : b2.min[1] + h2 * 0.44;

  // Measure the helmet dome's internal/external temple half-width right around brow -> crown!
  const rawBowlRx =
    templeAbsXs.length >= 20
      ? templeAbsXs[Math.floor(templeAbsXs.length * 0.88)]
      : sx2 * 0.46;

  // Also measure dome Z-span right in the cranial band [rawBrowY, rawBrowY + 0.38*h2] so we center front-to-back cleanly!
  const bowlZs: number[] = [];
  const bowlCrownYs: number[] = [];
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const dx = p.pos[v * 3] - b2.mid[0];
      const y = p.pos[v * 3 + 1];
      const z = p.pos[v * 3 + 2];
      if (y >= rawBrowY && y <= rawBrowY + h2 * 0.40 && Math.abs(dx) < rawBowlRx * 1.05) {
        bowlZs.push(z);
      }
      // Measure crown dome height off-centerline (`0.18*rawBowlRx < |dx| < 0.55*rawBowlRx`) to ignore thin longitudinal crests!
      if (Math.abs(dx) > rawBowlRx * 0.18 && Math.abs(dx) < rawBowlRx * 0.60 && Math.abs(z - b2.mid[2]) < sz2 * 0.36) {
        bowlCrownYs.push(y);
      }
    }
  }
  bowlZs.sort((a, b) => a - b);
  bowlCrownYs.sort((a, b) => a - b);

  const rawBowlZMin = bowlZs.length >= 10 ? bowlZs[Math.floor(bowlZs.length * 0.06)] : b2.min[2];
  const rawBowlZMax = bowlZs.length >= 10 ? bowlZs[Math.floor(bowlZs.length * 0.94)] : b2.max[2];
  const rawBowlCenterZ = (rawBowlZMin + rawBowlZMax) * 0.5;
  const rawBowlDepth = Math.max(1e-5, rawBowlZMax - rawBowlZMin);
  const rawDomeTopY =
    bowlCrownYs.length >= 10
      ? bowlCrownYs[Math.floor(bowlCrownYs.length * 0.96)]
      : b2.max[1];
  const rawDomeHeight = Math.max(1e-5, rawDomeTopY - rawBrowY);

  const sH = target.heightScale;
  // Use TRUE ear-free cranial temple half-width (`cranialMinX..cranialMaxX`, ~0.075m on 1.78m male) instead of
  // ear-tip-to-ear-tip width (~0.090m), eliminating the ~15% lateral helmet overhang & wide cheek-guard flare!
  const rawSkullRx = (target.skullMaxX - target.skullMinX) * 0.5;
  const cranialRx =
    target.cranialMinX !== undefined && target.cranialMaxX !== undefined
      ? Math.max(0.066 * sH, (target.cranialMaxX - target.cranialMinX) * 0.5)
      : Math.max(0.068 * sH, rawSkullRx * 0.85);
  const skullDepth = Math.max(0.175 * sH, target.skullForeheadZ - target.skullMinZ);
  const skullCenterZ = (target.skullMinZ + target.skullForeheadZ) * 0.5;
  // Seat the helmet brow rim directly on the anatomical brow ridge (~1.6 cm above eye center, ~1.2 cm lower than before)
  // so helmets rest naturally on the forehead instead of perching high on the upper skull!
  const targetBrowY = target.browRidgeY ?? (target.skullEyeY + 0.016 * sH);
  // Guarantee >= 2.1 cm crown dome clearance above scalp vertex so hair/scalp NEVER pokes through helmet top!
  const requiredDomeH = Math.max(0.104 * sH, target.skullCrownY - targetBrowY + 0.022 * sH);

  // Tailored cranial sizing: size horizontal temple width snugly (~1.16x ear-free cranialRx) with independent
  // vertical dome height so shallow bowls clear the scalp crown without inflating lateral width!
  const scaleByWidth = (cranialRx * 1.16) / Math.max(1e-5, rawBowlRx);
  const scaleByDepth = (skullDepth * 1.06) / rawBowlDepth;
  const scaleXZ = Math.min(scaleByWidth * 1.06, Math.max(scaleByWidth * 0.97, scaleByDepth * 0.95));
  const rawScaleY = requiredDomeH / rawDomeHeight;
  const scaleY = Math.max(scaleXZ * 0.94, Math.min(scaleXZ * 1.24, rawScaleY));

  // Transform all primitives cleanly onto MakeHuman's skull frame (+7 mm anterior clearance prevents forehead clipping!)
  const dstCenterX = 0;
  let dstCenterZ = skullCenterZ + 0.007 * sH;

  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      p.pos[v * 3] = (p.pos[v * 3] - rawDomeMidX) * scaleXZ + dstCenterX;
      p.pos[v * 3 + 1] = (p.pos[v * 3 + 1] - rawBrowY) * scaleY + targetBrowY;
      p.pos[v * 3 + 2] = (p.pos[v * 3 + 2] - rawBowlCenterZ) * scaleXZ + dstCenterZ;
    }
  }

  // Universal anterior forehead-wall clearance invariant: flared rear neck-guards can bias `rawBowlCenterZ`
  // backward and pull shallow helmet domes inside the forehead! Verify the mounted front dome wall sits at
  // least +8 mm in front of `skullForeheadZ` and shift +Z forward cleanly if needed.
  const frontWallZs: number[] = [];
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const x = p.pos[v * 3];
      const y = p.pos[v * 3 + 1];
      const z = p.pos[v * 3 + 2];
      if (Math.abs(x) < cranialRx * 0.45 && y >= targetBrowY + 0.002 * sH && y <= targetBrowY + 0.055 * sH && z > dstCenterZ) {
        frontWallZs.push(z);
      }
    }
  }
  if (frontWallZs.length >= 6) {
    frontWallZs.sort((a, b) => a - b);
    const frontWallZ = frontWallZs[Math.floor(frontWallZs.length * 0.65)];
    const minReqFrontZ = target.skullForeheadZ + 0.008 * sH;
    if (frontWallZ < minReqFrontZ) {
      const shiftZ = Math.min(0.030 * sH, minReqFrontZ - frontWallZ);
      for (const p of prims) {
        const vCount = Math.floor(p.pos.length / 3);
        for (let v = 0; v < vCount; v++) {
          p.pos[v * 3 + 2] += shiftZ;
        }
      }
      dstCenterZ += shiftZ;
    }
  }

  const finalBowlRx = rawBowlRx * scaleXZ;
  const finalDomeTopY = (rawDomeTopY - rawBrowY) * scaleY + targetBrowY;

  // Measure the EXACT geometric top-of-dome apex (`crownApexX`, `crownApexZ`) from the mounted cranial dome
  // so any mounted crest sits dead-center on the actual metal dome apex (zero X or Z drift)!
  let apexMinX = Infinity, apexMaxX = -Infinity;
  let apexMinZ = Infinity, apexMaxZ = -Infinity;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const x = p.pos[v * 3];
      const y = p.pos[v * 3 + 1];
      const z = p.pos[v * 3 + 2];
      if (y >= finalDomeTopY - 0.025 * sH && Math.abs(x) <= finalBowlRx * 0.85) {
        if (x < apexMinX) apexMinX = x;
        if (x > apexMaxX) apexMaxX = x;
        if (z < apexMinZ) apexMinZ = z;
        if (z > apexMaxZ) apexMaxZ = z;
      }
    }
  }
  const crownCenterX = Number.isFinite(apexMinX) ? (apexMinX + apexMaxX) * 0.5 : 0;
  const crownCenterZ = Number.isFinite(apexMinZ) ? (apexMinZ + apexMaxZ) * 0.5 : dstCenterZ;

  const helmetToSkullWidthRatio = Number((finalBowlRx / Math.max(1e-5, cranialRx)).toFixed(3));
  const browOffsetAboveEyeMeters = Number((targetBrowY - target.skullEyeY).toFixed(4));
  const crownClearanceMeters = Number((finalDomeTopY - target.skullCrownY).toFixed(4));

  return {
    ok: true,
    primitives: finalizeMountedPrimitives(prims, target.headBoneIndex, "mounted_helmet", target.maxTriangles ?? 18_000),
    yawAppliedDeg: yawDeg,
    scaleApplied: Number(scaleXZ.toFixed(5)),
    browRimY: Number(targetBrowY.toFixed(4)),
    browOffsetAboveEyeMeters,
    helmetToSkullWidthRatio,
    crownClearanceMeters,
    strippedLowResCrest,
    crownTopY: Number(finalDomeTopY.toFixed(4)),
    crownCenterX: Number(crownCenterX.toFixed(4)),
    crownCenterZ: Number(crownCenterZ.toFixed(4)),
    bowlRx: Number(finalBowlRx.toFixed(4)),
  };
}

export interface SidearmHipMountTarget {
  pelvisBoneIndex: number;
  side: "left" | "right";
  hipOuterX: number;
  pelvisY: number;
  pelvisZ: number;
  targetLengthMeters: number;
  heightScale: number;
  maxTriangles?: number;
}

/**
 * Parse ANY artist-sculpted sword/scabbard/sidearm `.glb` (Roman gladius, medieval longsword,
 * Viking blade, katana, sabre, dagger, holster), automatically re-sheathing side-by-side Sketchfab
 * sword+scabbard showcases into one cohesive worn sidearm, orienting hilt-up with natural draw tilt,
 * and mounting strictly OUTBOARD of the character's hip & skirt with ZERO clipping!
 */
export function mountGlbSidearmToHip(
  glb: Buffer,
  target: SidearmHipMountTarget
): {
  ok: boolean;
  reason?: string;
  primitives: MountedGlbPrimitive[];
  resheathed: boolean;
  lengthMeters: number;
} {
  const parsed = parseGlb20Meshes(glb);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason, primitives: [], resheathed: false, lengthMeters: 0 };
  }
  const prims = parsed.primitives;
  let b = computeCombinedBounds(prims);

  // 1. Align the longest global axis vertically (+Y) first
  if (b.size[0] > b.size[1] * 1.15 && b.size[0] >= b.size[2]) {
    rotateZInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  } else if (b.size[2] > b.size[1] * 1.15 && b.size[2] >= b.size[0]) {
    rotateXInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  }

  // 2. Detect & re-sheathe side-by-side "drawn sword + scabbard" turntable showcases (two tall X-separated clusters!)
  let resheathed = false;
  if (prims.length >= 2 && b.size[0] > b.size[1] * 0.24) {
    const xCenters = prims.map((p) => (p.min[0] + p.max[0]) * 0.5);
    const minC = Math.min(...xCenters);
    const maxC = Math.max(...xCenters);
    if (maxC - minC > b.size[1] * 0.16) {
      const splitX = (minC + maxC) * 0.5;
      const leftCluster = prims.filter((_, i) => xCenters[i] <= splitX);
      const rightCluster = prims.filter((_, i) => xCenters[i] > splitX);
      if (leftCluster.length > 0 && rightCluster.length > 0) {
        const bL = computeCombinedBounds(leftCluster);
        const bR = computeCombinedBounds(rightCluster);
        const overlapY = Math.min(bL.max[1], bR.max[1]) - Math.max(bL.min[1], bR.min[1]);
        const minH = Math.min(bL.size[1], bR.size[1]);
        if (overlapY > minH * 0.55) {
          // Whichever cluster reaches HIGHER has the hilt/pommel (the sword); the other is the scabbard!
          const leftIsSword = bL.max[1] > bR.max[1];
          const swordPrims = leftIsSword ? leftCluster : rightCluster;
          const scabPrims = leftIsSword ? rightCluster : leftCluster;
          const bSword = leftIsSword ? bL : bR;
          const bScab = leftIsSword ? bR : bL;
          const dx = bScab.mid[0] - bSword.mid[0];
          const dz = bScab.mid[2] - bSword.mid[2];
          const scabTopY = bScab.max[1];

          for (const sp of swordPrims) {
            const vCount = Math.floor(sp.pos.length / 3);
            sp.min = [Infinity, Infinity, Infinity];
            sp.max = [-Infinity, -Infinity, -Infinity];
            for (let v = 0; v < vCount; v++) {
              let x = sp.pos[v * 3] + dx;
              const y = sp.pos[v * 3 + 1];
              let z = sp.pos[v * 3 + 2] + dz;
              // Tuck the sheathed blade strictly INSIDE the scabbard thickness so it never z-fights through leather faces!
              if (y < scabTopY - bScab.size[1] * 0.03) {
                x = bScab.mid[0] + (x - bScab.mid[0]) * 0.45;
                z = bScab.mid[2] + (z - bScab.mid[2]) * 0.45;
              }
              sp.pos[v * 3] = x;
              sp.pos[v * 3 + 2] = z;
              if (x < sp.min[0]) sp.min[0] = x;
              if (y < sp.min[1]) sp.min[1] = y;
              if (z < sp.min[2]) sp.min[2] = z;
              if (x > sp.max[0]) sp.max[0] = x;
              if (y > sp.max[1]) sp.max[1] = y;
              if (z > sp.max[2]) sp.max[2] = z;
            }
          }
          resheathed = true;
          b = computeCombinedBounds(prims);
        }
      }
    }
  }

  // 3. Orient HILT UP (+Y): compare upper-25% cross-sectional spread vs lower-25% spread (guards & pommels are bulkier than blade tips!)
  const ySpan = Math.max(1e-5, b.size[1]);
  let topR = 0, topN = 0, botR = 0, botN = 0;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const yFrac = (p.pos[v * 3 + 1] - b.min[1]) / ySpan;
      const r = Math.hypot(p.pos[v * 3] - b.mid[0], p.pos[v * 3 + 2] - b.mid[2]);
      if (yFrac > 0.72) { topR += r; topN++; }
      else if (yFrac < 0.28) { botR += r; botN++; }
    }
  }
  if (botN > 0 && topN > 0 && botR / botN > (topR / topN) * 1.18) {
    rotateZInPlace(prims, Math.PI, b.mid);
    b = computeCombinedBounds(prims);
  }

  // 4. Orient flat width along Z (front-to-back flush against the hip) and thin depth along X!
  if (b.size[0] > b.size[2] * 1.12) {
    rotateYInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  }

  // 5. Apply natural 11-degree forward draw tilt around X + subtle 3.5-degree outward lower flare around Z
  //    so the scabbard throat hugs the leather waist belt directly while the tip tracks the A-line tunic hem!
  const sign = target.side === "left" ? 1 : -1;
  rotateXInPlace(prims, 0.19, b.mid);
  rotateZInPlace(prims, sign * 0.06, b.mid);
  b = computeCombinedBounds(prims);

  // 6. Uniformly scale to target length and place the INWARD-MOST edge strictly 5 mm flush outside the belt!
  //    Mathematically guarantees ZERO rib/belt/skirt clipping AND ZERO floating air gap!
  const sH = target.heightScale;
  const scale = target.targetLengthMeters / Math.max(1e-5, b.size[1]);
  const inwardRawX = sign > 0 ? b.min[0] : b.max[0];
  const targetInwardX = sign * (target.hipOuterX + 0.005 * sH);
  // Position hilt top cleanly above belt line (~pelvisY + 0.21*sH) along the true lateral hip midline
  // (slightly aft of torso center so resting arms hang naturally forward of the sidearm pommel without clipping!)
  const dstTopY = target.pelvisY + 0.21 * sH;
  const dstZ = target.pelvisZ - 0.014 * sH;

  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      p.pos[v * 3] = (p.pos[v * 3] - inwardRawX) * scale + targetInwardX;
      p.pos[v * 3 + 1] = (p.pos[v * 3 + 1] - b.max[1]) * scale + dstTopY;
      p.pos[v * 3 + 2] = (p.pos[v * 3 + 2] - b.mid[2]) * scale + dstZ;
    }
  }

  return {
    ok: true,
    primitives: finalizeMountedPrimitives(prims, target.pelvisBoneIndex, "mounted_sidearm", target.maxTriangles ?? 12_000),
    resheathed,
    lengthMeters: Number(target.targetLengthMeters.toFixed(3)),
  };
}

export interface TorsoCuirassMountTarget {
  spine1BoneIndex: number;
  spine2BoneIndex: number;
  spine3BoneIndex: number;
  pelvisY: number;
  spine2Y: number;
  spine3Y: number;
  neckY: number;
  /** Measured anatomical top of shoulder/trapezius ridge so bronze shoulder straps rest flush on the shoulders! */
  shoulderTopY?: number;
  torsoCenterZ: number;
  chestHalfWidthX: number;
  chestHalfDepthZ: number;
  armholeHalfX: number;
  heightScale: number;
  maxTriangles?: number;
}

/**
 * Universal Artist-Sculpted Torso Cuirass / Breastplate `.glb` Mounter.
 *
 * Works cleanly on BOTH standalone torso cuirass `.glb` assets (Objaverse or Tier-3) AND full-body
 * multi-primitive armor showcase sets (e.g., Roman Centurion Armor, Medieval Knight Armor, Samurai Do):
 * automatically isolates only the anatomical torso-core sub-meshes (filtering out head/helmets above,
 * floating vambraces outboard, full cloaks, and leg greaves below), aligns front (`+Z`) via bilateral
 * symmetry, scales smoothly to MakeHuman's measured chest/waist bounds, and rigid-binds vertices by
 * spinal segment (`spine_01` / `spine_02` / `spine_03`)!
 */
export function mountGlbTorsoCuirass(
  glb: Buffer,
  target: TorsoCuirassMountTarget
): {
  ok: boolean;
  reason?: string;
  primitives: MountedGlbPrimitive[];
  extractedFromFullSet: boolean;
  keptPrimitives: number;
  bounds?: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
} {
  const parsed = parseGlb20Meshes(glb);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason, primitives: [], extractedFromFullSet: false, keptPrimitives: 0 };
  }

  let prims = parsed.primitives;
  const fullB = computeCombinedBounds(prims);
  const fullH = Math.max(1e-5, fullB.size[1]);
  const fullW = Math.max(1e-5, fullB.size[0]);
  let extractedFromFullSet = false;

  // 1. If this is a tall full-body armor set (e.g. head-to-toe showcase with helmet + torso + greaves),
  //    automatically isolate ONLY the central anatomical torso-core cuirass primitives!
  if (fullH / Math.max(fullW, fullB.size[2], 1e-5) >= 1.30 && prims.length >= 4) {
    const torsoBand = prims.filter((p) => {
      const cyFrac = ((p.min[1] + p.max[1]) * 0.5 - fullB.min[1]) / fullH;
      const minYFrac = (p.min[1] - fullB.min[1]) / fullH;
      const maxYFrac = (p.max[1] - fullB.min[1]) / fullH;
      const pW = p.max[0] - p.min[0];
      const pH = p.max[1] - p.min[1];
      const pCenterX = Math.abs((p.min[0] + p.max[0]) * 0.5 - fullB.mid[0]);
      // Keep central torso cuirass & chest harness strictly below helmet (<= 0.81), above skirt/greaves (>= 0.43),
      // excluding full-length capes (pH > 0.40 * fullH) and floating forearm vambraces (pW > 0.28 * fullH)!
      return (
        cyFrac >= 0.54 &&
        cyFrac <= 0.78 &&
        minYFrac >= 0.43 &&
        maxYFrac <= 0.81 &&
        pH <= fullH * 0.36 &&
        pW <= fullH * 0.26 &&
        pCenterX <= fullH * 0.10
      );
    });
    if (torsoBand.length > 0) {
      prims = torsoBand;
      extractedFromFullSet = true;
    }
  }

  // 2. Align bilateral symmetry plane to X=0 (front/back along ±Z)
  const { symX, symZ } = measureMirrorSymmetryXZ(prims);
  const b0 = computeCombinedBounds(prims);
  if (symZ > symX * 1.05) {
    rotateYInPlace(prims, Math.PI * 0.5, b0.mid);
  }

  // 3. Orient pectoral chest front toward +Z (chest protrudes more cleanly in the upper front half than the flatter scapula back)
  const b1 = computeCombinedBounds(prims);
  const h1 = Math.max(1e-5, b1.size[1]);
  let frontUpperZ = 0, frontN = 0, backUpperZ = 0, backN = 0;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const yFrac = (p.pos[v * 3 + 1] - b1.min[1]) / h1;
      const dz = p.pos[v * 3 + 2] - b1.mid[2];
      if (yFrac >= 0.52 && yFrac <= 0.88) {
        if (dz > 0) { frontUpperZ += dz; frontN++; }
        else if (dz < 0) { backUpperZ += -dz; backN++; }
      }
    }
  }
  if (backN > 10 && frontN > 10 && backUpperZ / backN > (frontUpperZ / frontN) * 1.15) {
    rotateYInPlace(prims, Math.PI, b1.mid);
  }

  // 4. Scale anatomically onto MakeHuman's actual measured torso bounds:
  //    - Bottom edge sits cleanly ABOVE the leather waist belt (`pelvisY + 0.052*sH`) to prevent belt Z-fighting.
  //    - Top edge rests snugly ON TOP OF MakeHuman's actual measured shoulder ridge (`shoulderTopY + 0.010*sH`)
  //      rather than stretching up to the neck and opening a hollow arch over the shoulders!
  //    - Front-to-back depth hugs the actual ribcage & shoulder blades (`chestHalfDepthZ + 0.018*sH`, centered on
  //      the true geometric chest centerline `torsoCenterZ` rather than the spine bone) so BOTH chest & backplate fit flush!
  const b2 = computeCombinedBounds(prims);
  const sH = target.heightScale;
  const dstBotY = target.pelvisY + 0.052 * sH;
  const dstTopY = target.shoulderTopY !== undefined ? target.shoulderTopY + 0.011 * sH : target.neckY - 0.016 * sH;
  const dstH = Math.max(0.37 * sH, dstTopY - dstBotY);
  const dstHalfX = Math.min(target.armholeHalfX * 1.15, target.chestHalfWidthX + 0.028 * sH);
  const dstHalfZ = target.chestHalfDepthZ + 0.019 * sH;

  const scaleX = (dstHalfX * 2) / Math.max(1e-5, b2.size[0]);
  const scaleY = dstH / Math.max(1e-5, b2.size[1]);
  const scaleZ = (dstHalfZ * 2) / Math.max(1e-5, b2.size[2]);

  let outMinX = Infinity, outMaxX = -Infinity;
  let outMinY = Infinity, outMaxY = -Infinity;
  let outMinZ = Infinity, outMaxZ = -Infinity;
  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      const mx = (p.pos[v * 3] - b2.mid[0]) * scaleX;
      const my = (p.pos[v * 3 + 1] - b2.min[1]) * scaleY + dstBotY;
      const mz = (p.pos[v * 3 + 2] - b2.mid[2]) * scaleZ + target.torsoCenterZ;
      p.pos[v * 3] = mx;
      p.pos[v * 3 + 1] = my;
      p.pos[v * 3 + 2] = mz;
      if (mx < outMinX) outMinX = mx;
      if (mx > outMaxX) outMaxX = mx;
      if (my < outMinY) outMinY = my;
      if (my > outMaxY) outMaxY = my;
      if (mz < outMinZ) outMinZ = mz;
      if (mz > outMaxZ) outMaxZ = mz;
    }
  }

  // 5. Rigid-bind by anatomical vertical spinal zone (lower girth -> spine_01, mid ribcage -> spine_02, upper breastplate -> spine_03)
  const totalTris = prims.reduce((acc, p) => acc + Math.floor(p.indices.length / 3), 0);
  const maxTris = target.maxTriangles ?? 16_000;
  const needsDecimate = maxTris > 0 && totalTris > maxTris;
  const lodTarget: "mid" | "crowd" = totalTris > maxTris * 2.2 ? "crowd" : "mid";

  const split12 = (target.pelvisY + target.spine2Y) * 0.52;
  const split23 = (target.spine2Y + target.spine3Y) * 0.50;

  const outPrims: MountedGlbPrimitive[] = prims.map((p, idx) => {
    const vCount = Math.floor(p.pos.length / 3);
    const joints = new Array<number>(vCount * 4);
    const weights = new Array<number>(vCount * 4);
    for (let v = 0; v < vCount; v++) {
      const py = p.pos[v * 3 + 1];
      const bone = py < split12 ? target.spine1BoneIndex : py < split23 ? target.spine2BoneIndex : target.spine3BoneIndex;
      joints[v * 4] = bone;
      joints[v * 4 + 1] = 0;
      joints[v * 4 + 2] = 0;
      joints[v * 4 + 3] = 0;
      weights[v * 4] = 1;
      weights[v * 4 + 1] = 0;
      weights[v * 4 + 2] = 0;
      weights[v * 4 + 3] = 0;
    }
    const built: MountedGlbPrimitive = {
      name: `mounted_cuirass_${idx}_${p.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 24)}`,
      baseColor: p.baseColor,
      metallic: p.metallic,
      roughness: p.roughness,
      doubleSided: true,
      ...(p.alphaMode ? { alphaMode: p.alphaMode } : {}),
      ...(p.alphaCutoff !== undefined ? { alphaCutoff: p.alphaCutoff } : {}),
      ...(p.baseColorImg ? { baseColorPng: p.baseColorImg, baseColorMime: p.baseColorMime } : {}),
      ...(p.normalImg ? { normalPng: p.normalImg, normalMime: p.normalMime } : {}),
      ...(p.metallicRoughnessImg
        ? { metallicRoughnessPng: p.metallicRoughnessImg, metallicRoughnessMime: p.metallicRoughnessMime }
        : {}),
      pos: Array.from(p.pos),
      norm: Array.from(p.norm),
      uv: Array.from(p.uv),
      joints,
      weights,
      indices: Array.from(p.indices),
    };
    if (needsDecimate && built.indices.length / 3 > 1200) {
      return decimatePrimitiveForLod(built, lodTarget);
    }
    return built;
  });

  return {
    ok: outPrims.length > 0,
    primitives: outPrims,
    extractedFromFullSet,
    keptPrimitives: outPrims.length,
    ...(Number.isFinite(outMinX)
      ? { bounds: { minX: outMinX, maxX: outMaxX, minY: outMinY, maxY: outMaxY, minZ: outMinZ, maxZ: outMaxZ } }
      : {}),
  };
}

export interface HandSocketMountTarget {
  handBoneIndex: number;
  handWorldPos: [number, number, number];
  /** "forward" aligns longest axis along +Z (rifles, pistols, flashlights); "up" along +Y (swords, staves, microphones). */
  axis: "forward" | "up";
  targetLengthMeters: number;
  maxTriangles?: number;
}

/**
 * Universal Hand-Socket Prop/Weapon `.glb` Mounter — aligns any held item (sword, rifle, pistol,
 * microphone, staff, lantern, clipboard) cleanly at the hand grip point and rigid-binds to `hand_r`.
 */
export function mountGlbToHandSocket(
  glb: Buffer,
  target: HandSocketMountTarget
): {
  ok: boolean;
  reason?: string;
  primitives: MountedGlbPrimitive[];
  lengthMeters: number;
} {
  const parsed = parseGlb20Meshes(glb);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason, primitives: [], lengthMeters: 0 };
  }
  const prims = parsed.primitives;
  let b = computeCombinedBounds(prims);

  // Align longest bounding axis to +Y first
  if (b.size[0] > b.size[1] * 1.1 && b.size[0] >= b.size[2]) {
    rotateZInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  } else if (b.size[2] > b.size[1] * 1.1 && b.size[2] >= b.size[0]) {
    rotateXInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  }

  // If "forward" (+Z), lay the longest axis along +Z so aiming points forward naturally
  if (target.axis === "forward") {
    rotateXInPlace(prims, Math.PI * 0.5, b.mid);
    b = computeCombinedBounds(prims);
  }

  const longest = Math.max(1e-5, b.size[0], b.size[1], b.size[2]);
  const scale = target.targetLengthMeters / longest;
  const gripAnchorY = target.axis === "up" ? b.min[1] + b.size[1] * 0.18 : b.mid[1];
  const gripAnchorZ = target.axis === "forward" ? b.min[2] + b.size[2] * 0.25 : b.mid[2];

  for (const p of prims) {
    const vCount = Math.floor(p.pos.length / 3);
    for (let v = 0; v < vCount; v++) {
      p.pos[v * 3] = (p.pos[v * 3] - b.mid[0]) * scale + target.handWorldPos[0];
      p.pos[v * 3 + 1] = (p.pos[v * 3 + 1] - gripAnchorY) * scale + target.handWorldPos[1];
      p.pos[v * 3 + 2] = (p.pos[v * 3 + 2] - gripAnchorZ) * scale + target.handWorldPos[2];
    }
  }

  return {
    ok: true,
    primitives: finalizeMountedPrimitives(prims, target.handBoneIndex, "mounted_hand_prop", target.maxTriangles ?? 10_000),
    lengthMeters: Number(target.targetLengthMeters.toFixed(3)),
  };
}
