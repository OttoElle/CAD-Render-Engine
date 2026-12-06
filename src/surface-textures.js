import * as THREE from 'three';

/**
 * Procedural surface textures: machining marks, grain and wear, made in the
 * browser as tileable normal and roughness maps, and the surface coordinates
 * (uv + tangents) that lay them onto a part along its axis.
 *
 * Texture coordinates are in millimetres; a texture covers TILE_MM, scaled by
 * the user's texture size. Roughness maps average ROUGHNESS_MEAN, so a
 * material's roughness is divided by it (see `roughnessFactor`).
 */

const SIZE = 1024;
/** Width of one texture tile on the part, in mm, at texture size 100 %. */
export const TILE_MM = 16;
/** Average value of every roughness map. */
export const ROUGHNESS_MEAN = 0.5;

/**
 * Kinds of texture. `mapping` says how the texture is laid onto the part:
 * 'radial' circles around an axis (turned, ground), 'linear' runs along an
 * axis (brushed) and 'box' projects from the nearest side (grain).
 * `bump` scales the slopes of the height field in the normal map.
 */
export const TEXTURE_KINDS = {
  turned: { mapping: 'radial', bump: 3.2 },
  ground: { mapping: 'radial', bump: 1.2 },
  brushed: { mapping: 'linear', bump: 1.8 },
  blasted: { mapping: 'box', bump: 1.4 },
  cast: { mapping: 'box', bump: 1.6 },
  fine: { mapping: 'box', bump: 0.5 },
  grain: { mapping: 'box', bump: 1.2 },
  orange: { mapping: 'box', bump: 1.2 },
  none: { mapping: 'box', bump: 1 },
};

/** How a texture is laid onto the part, for a surface with texture kind `kind`. */
export const mappingOf = (kind) => (TEXTURE_KINDS[kind] || TEXTURE_KINDS.none).mapping;

// --- Fields -----------------------------------------------------------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const field = () => new Float32Array(SIZE * SIZE);

function whiteNoise(random) {
  const out = field();
  for (let i = 0; i < out.length; i += 1) out[i] = random() * 2 - 1;
  return out;
}

/** One box blur pass along x with wrap-around, so the result still tiles. */
function boxPassX(src, dst, radius) {
  const n = SIZE;
  const scale = 1 / (radius * 2 + 1);
  for (let base = 0; base < n * n; base += n) {
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) sum += src[base + ((i % n) + n) % n];
    for (let i = 0; i < n; i += 1) {
      dst[base + i] = sum * scale;
      let add = i + radius + 1;
      let sub = i - radius;
      if (add >= n) add -= n;
      if (sub < 0) sub += n;
      sum += src[base + add] - src[base + sub];
    }
  }
}

/** The same along y, a whole row at a time. */
function boxPassY(src, dst, radius) {
  const n = SIZE;
  const scale = 1 / (radius * 2 + 1);
  const sum = new Float32Array(n);
  for (let j = -radius; j <= radius; j += 1) {
    const row = (((j % n) + n) % n) * n;
    for (let x = 0; x < n; x += 1) sum[x] += src[row + x];
  }
  for (let y = 0; y < n; y += 1) {
    const out = y * n;
    let add = y + radius + 1;
    let sub = y - radius;
    if (add >= n) add -= n;
    if (sub < 0) sub += n;
    const addRow = add * n;
    const subRow = sub * n;
    for (let x = 0; x < n; x += 1) {
      dst[out + x] = sum[x] * scale;
      sum[x] += src[addRow + x] - src[subRow + x];
    }
  }
}

/** Approximate Gaussian blur (three box passes per direction), tileable. Radii in pixels. */
function blur(src, radiusX, radiusY = radiusX) {
  let a = src.slice();
  let b = field();
  for (let pass = 0; pass < 3; pass += 1) {
    if (radiusX > 0) {
      boxPassX(a, b, radiusX);
      [a, b] = [b, a];
    }
    if (radiusY > 0) {
      boxPassY(a, b, radiusY);
      [a, b] = [b, a];
    }
  }
  return a;
}

/** Scales a field to zero mean and unit standard deviation. */
function normalize(f) {
  let mean = 0;
  for (let i = 0; i < f.length; i += 1) mean += f[i];
  mean /= f.length;
  let variance = 0;
  for (let i = 0; i < f.length; i += 1) variance += (f[i] - mean) ** 2;
  const scale = 1 / Math.sqrt(variance / f.length || 1);
  for (let i = 0; i < f.length; i += 1) f[i] = (f[i] - mean) * scale;
  return f;
}

/** Band-limited noise of about `radius` pixels, stretched by `radiusY` if given. */
const noise = (random, radiusX, radiusY = radiusX) => normalize(blur(whiteNoise(random), radiusX, radiusY));

/** 1D noise along x (constant along y), wrapping. */
function lineNoise(random, radius) {
  let a = new Float32Array(SIZE).map(() => random() * 2 - 1);
  const b = new Float32Array(SIZE);
  const width = radius * 2 + 1;
  for (let pass = 0; pass < 3; pass += 1) {
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) sum += a[(i + SIZE) % SIZE];
    for (let i = 0; i < SIZE; i += 1) {
      b[i] = sum / width;
      sum += a[(i + radius + 1) % SIZE] - a[(i - radius + SIZE) % SIZE];
    }
    a = b.slice();
  }
  let mean = 0;
  for (const v of a) mean += v;
  mean /= SIZE;
  let variance = 0;
  for (const v of a) variance += (v - mean) ** 2;
  const scale = 1 / Math.sqrt(variance / SIZE || 1);
  return a.map((v) => (v - mean) * scale);
}

const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

// --- Base textures ----------------------------------------------------------------
// Each returns { height, rough }: rough is a relative roughness around 0 (-1..1).
// In radial and linear mappings x runs across the marks and y along them.

const BASES = {
  none() {
    return { height: field(), rough: field() };
  },

  /** Lathe marks: a scallop per tool pass, uneven depth, and glossy and dull rings. */
  turned(random) {
    const height = field();
    const rough = field();
    const pitch = 8;
    const depth = lineNoise(random, 24);
    const jitter = lineNoise(random, 2);
    const bands = lineNoise(random, 10);
    const wide = lineNoise(random, 48);
    const grain = noise(random, 1);
    for (let x = 0; x < SIZE; x += 1) {
      const t = (x % pitch) / pitch;
      const scallop = 1 - (2 * t - 1) ** 2;
      const h = scallop * (0.7 + 0.3 * depth[x]) + 0.25 * jitter[x];
      const r = 0.3 * bands[x] + 0.22 * wide[x];
      for (let y = 0; y < SIZE; y += 1) {
        const i = y * SIZE + x;
        height[i] = h + 0.04 * grain[i];
        rough[i] = r + 0.08 * grain[i];
      }
    }
    return { height, rough };
  },

  /** Grinding: fine, dense streaks along the marks, a little glossier and duller in bands. */
  ground(random) {
    const fine = noise(random, 0, 90);
    const finer = noise(random, 1, 40);
    const bands = noise(random, 6, 300);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      height[i] = fine[i] + 0.5 * finer[i];
      rough[i] = 0.15 * bands[i] + 0.08 * fine[i];
    }
    return { height, rough };
  },

  /** Brushing: long, uneven streaks of different widths. */
  brushed(random) {
    const fine = noise(random, 0, 160);
    const medium = noise(random, 1, 220);
    const coarse = noise(random, 4, 400);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      height[i] = fine[i] + 0.6 * medium[i] + 0.3 * coarse[i];
      rough[i] = 0.15 * coarse[i] + 0.1 * fine[i];
    }
    return { height, rough };
  },

  /** Bead blasting: dense fine dimples. */
  blasted(random) {
    const a = noise(random, 1);
    const b = noise(random, 2);
    const patches = noise(random, 24);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      height[i] = a[i] + 0.5 * b[i];
      rough[i] = 0.12 * patches[i] + 0.06 * a[i];
    }
    return { height, rough };
  },

  /** Raw casting: coarse, uneven, with small pits. */
  cast(random) {
    const a = noise(random, 3);
    const b = noise(random, 9);
    const c = noise(random, 1);
    const patches = noise(random, 40);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      const pit = c[i] < -2.2 ? -1.5 : 0;
      height[i] = a[i] + 0.8 * b[i] + 0.3 * c[i] + pit;
      rough[i] = 0.2 * patches[i] + 0.1 * a[i];
    }
    return { height, rough };
  },

  /** A very light grain, as on matte plastic or satin finishes. */
  fine(random) {
    const a = noise(random, 1);
    const b = noise(random, 3);
    const patches = noise(random, 30);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      height[i] = a[i] + 0.6 * b[i];
      rough[i] = 0.08 * patches[i];
    }
    return { height, rough };
  },

  /** Textured plastic (spark-eroded mould): rounded plateaus with dull valleys. */
  grain(random) {
    const a = noise(random, 11);
    const b = noise(random, 4);
    const c = noise(random, 1);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      const plateau = smoothstep(-0.6, 0.6, a[i] + 0.45 * b[i]);
      height[i] = 1.6 * plateau + 0.25 * c[i];
      rough[i] = 0.25 * (0.5 - plateau) + 0.06 * c[i];
    }
    return { height, rough };
  },

  /** Powder coating: soft, wide waviness (orange peel). */
  orange(random) {
    const a = noise(random, 36);
    const b = noise(random, 14);
    const c = noise(random, 1);
    const height = field();
    const rough = field();
    for (let i = 0; i < height.length; i += 1) {
      height[i] = 6 * a[i] + 2 * b[i] + 0.2 * c[i];
      rough[i] = 0.04 * c[i];
    }
    return { height, rough };
  },
};

// --- Wear ---------------------------------------------------------------------------

/**
 * Adds scratches and handling marks. Scratches are thin grooves that scatter
 * light (rougher), handling marks are wide patches of slightly different gloss.
 */
function addWear(base, wear, random) {
  if (wear <= 0) return;
  const { height, rough } = base;
  const n = SIZE;
  const scratchDepth = field();
  const count = Math.round(40 * wear + 520 * wear * wear);
  const splat = (x, y, amount) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const put = (px, py, w) => {
      const i = (((py % n) + n) % n) * n + (((px % n) + n) % n);
      scratchDepth[i] = Math.max(scratchDepth[i], amount * w);
    };
    put(x0, y0, (1 - fx) * (1 - fy));
    put(x0 + 1, y0, fx * (1 - fy));
    put(x0, y0 + 1, (1 - fx) * fy);
    put(x0 + 1, y0 + 1, fx * fy);
  };
  for (let s = 0; s < count; s += 1) {
    let x = random() * n;
    let y = random() * n;
    let angle = random() * Math.PI * 2;
    const length = n * (0.02 + 0.3 * random() ** 2);
    const bend = (random() - 0.5) * 0.004;
    const strength = 0.25 + 0.75 * random() ** 1.5;
    for (let travelled = 0; travelled < length; travelled += 0.5) {
      // Scratches fade in and out at their ends.
      const t = travelled / length;
      const fade = Math.min(1, t * 6, (1 - t) * 6);
      splat(x, y, strength * fade);
      x += Math.cos(angle) * 0.5;
      y += Math.sin(angle) * 0.5;
      angle += bend;
    }
  }
  const smudges = noise(random, 70);
  const smudgeDetail = noise(random, 18);
  for (let i = 0; i < height.length; i += 1) {
    const d = scratchDepth[i];
    height[i] -= 2.5 * d;
    rough[i] += 1.4 * d + wear * (0.2 * smudges[i] + 0.08 * smudgeDetail[i]);
  }
}

// --- Maps ---------------------------------------------------------------------------

function toNormalMap(height, bump) {
  const n = SIZE;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y += 1) {
    const up = ((y + 1) % n) * n;
    const down = ((y - 1 + n) % n) * n;
    const row = y * n;
    for (let x = 0; x < n; x += 1) {
      const right = (x + 1) % n;
      const left = (x - 1 + n) % n;
      const dx = (height[row + right] - height[row + left]) * 0.5 * bump * 0.1;
      const dy = (height[up + x] - height[down + x]) * 0.5 * bump * 0.1;
      const inverse = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (row + x) * 4;
      data[i] = (127.5 - dx * inverse + 0.5) | 0;
      data[i + 1] = (127.5 - dy * inverse + 0.5) | 0;
      data[i + 2] = (127.5 + inverse + 0.5) | 0;
      data[i + 3] = 255;
    }
  }
  return data;
}

function toRoughnessMap(rough) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < rough.length; i += 1) {
    const value = Math.min(Math.max(ROUGHNESS_MEAN * (1 + rough[i]), 0.02), 1);
    const byte = Math.round(value * 255);
    data[i * 4] = byte;
    data[i * 4 + 1] = byte;
    data[i * 4 + 2] = byte;
    data[i * 4 + 3] = 255;
  }
  return data;
}

function dataTexture(data) {
  const texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

const cache = new Map();
const MAX_CACHED = 12;

/** Wear in steps of 10 %, so a dragged slider makes only a few textures. */
export const quantizeWear = (wear) => Math.round(Math.min(Math.max(wear, 0), 1) * 10) / 10;

/**
 * The normal and roughness maps of a texture kind with an amount of wear,
 * made once and shared. Returns null when there is nothing to show.
 */
export function surfaceMaps(kind, wear) {
  const amount = quantizeWear(wear);
  const base = BASES[kind] ? kind : 'none';
  if (base === 'none' && amount === 0) return null;
  const key = `${base}:${amount}`;
  if (cache.has(key)) {
    const maps = cache.get(key);
    cache.delete(key);
    cache.set(key, maps);
    return maps;
  }
  let seed = 0;
  for (const char of base) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const fields = BASES[base](rng(seed));
  addWear(fields, amount, rng(seed ^ 0x9e3779b9));
  const maps = {
    normal: dataTexture(toNormalMap(fields.height, TEXTURE_KINDS[base].bump)),
    roughness: dataTexture(toRoughnessMap(fields.rough)),
    users: 0,
  };
  cache.set(key, maps);
  // Old textures no material uses any more are let go.
  if (cache.size > MAX_CACHED) {
    for (const [oldKey, old] of cache) {
      if (cache.size <= MAX_CACHED) break;
      if (old.users > 0) continue;
      old.normal.dispose();
      old.roughness.dispose();
      cache.delete(oldKey);
    }
  }
  return maps;
}

// --- Surface coordinates -------------------------------------------------------------

/** Number of angular sectors in the radial mapping; keeps the texture from shearing. */
const SECTORS = 8;

function basisOf(axis) {
  const a = axis.clone().normalize();
  const helper = Math.abs(a.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const e1 = helper.addScaledVector(a, -helper.dot(a)).normalize();
  const e2 = new THREE.Vector3().crossVectors(a, e1);
  return { a, e1, e2 };
}

/**
 * Lays texture coordinates (mm) and matching tangents onto a geometry with
 * normals in CAD coordinates. The tangent points across the machining marks
 * (along u), which is also the direction the anisotropic reflections stretch.
 *
 * mapping 'radial': u runs across circles around frame.axis (radius on faces
 * facing along the axis, axial position on round faces), v along them.
 * 'linear': v along frame.axis. 'box': projected from the nearest CAD side.
 *
 * Each triangle picks a chart (side, sector); a vertex shared by triangles of
 * different charts is duplicated. An indexed geometry is returned as a new
 * geometry, a non-indexed one gets the attributes in place.
 */
export function mapSurface(geometry, mapping, frame) {
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  if (!normal) return geometry;
  const index = geometry.index?.array ?? null;
  const vertexCount = position.count;
  const triangleCount = (index ? index.length : vertexCount) / 3;
  const corner = index ? (t, c) => index[t * 3 + c] : (t, c) => t * 3 + c;

  const { a, e1, e2 } = basisOf(mapping === 'box' ? new THREE.Vector3(0, 0, 1) : frame.axis);
  const axes = mapping === 'box' ? [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] : null;
  const center = frame.center;

  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const faceNormal = new THREE.Vector3();
  const centroid = new THREE.Vector3();

  // Chart of every triangle.
  const charts = new Uint8Array(triangleCount);
  for (let t = 0; t < triangleCount; t += 1) {
    pa.fromBufferAttribute(position, corner(t, 0));
    pb.fromBufferAttribute(position, corner(t, 1));
    pc.fromBufferAttribute(position, corner(t, 2));
    faceNormal.crossVectors(ab.subVectors(pb, pa), ac.subVectors(pc, pa));
    if (mapping === 'radial') {
      centroid.copy(pa).add(pb).add(pc).multiplyScalar(1 / 3).sub(center);
      const angle = Math.atan2(centroid.dot(e2), centroid.dot(e1));
      charts[t] = Math.min(SECTORS - 1, Math.floor(((angle + Math.PI) / (Math.PI * 2)) * SECTORS));
    } else if (mapping === 'linear') {
      const scores = [Math.abs(faceNormal.dot(a)), Math.abs(faceNormal.dot(e1)), Math.abs(faceNormal.dot(e2))];
      charts[t] = scores.indexOf(Math.max(...scores));
    } else {
      const scores = axes.map((axis) => Math.abs(faceNormal.dot(axis)));
      charts[t] = scores.indexOf(Math.max(...scores));
    }
  }

  // New vertex for every (vertex, chart) pair in use.
  const chartCount = mapping === 'radial' ? SECTORS : 3;
  const slot = new Int32Array(vertexCount * chartCount).fill(-1);
  const sources = [];
  const sourceCharts = [];
  const newIndex = new Uint32Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t += 1) {
    for (let c = 0; c < 3; c += 1) {
      const v = corner(t, c);
      const key = v * chartCount + charts[t];
      if (slot[key] < 0) {
        slot[key] = sources.length;
        sources.push(v);
        sourceCharts.push(charts[t]);
      }
      newIndex[t * 3 + c] = slot[key];
    }
  }

  // Texture coordinates.
  const count = sources.length;
  const uv = new Float32Array(count * 2);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const q = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    const v = sources[i];
    const chart = sourceCharts[i];
    p.fromBufferAttribute(position, v).sub(center);
    let u;
    let w;
    if (mapping === 'radial') {
      n.fromBufferAttribute(normal, v).normalize();
      const along = p.dot(a);
      q.copy(p).addScaledVector(a, -along);
      const radius = q.length();
      const sectorAngle = -Math.PI + ((chart + 0.5) / SECTORS) * Math.PI * 2;
      let angle = Math.atan2(q.dot(e2), q.dot(e1)) - sectorAngle;
      if (angle > Math.PI) angle -= Math.PI * 2;
      if (angle < -Math.PI) angle += Math.PI * 2;
      const facing = Math.abs(n.dot(a));
      u = facing * radius + (1 - facing) * along;
      w = angle * radius;
    } else if (mapping === 'linear') {
      if (chart === 0) {
        u = p.dot(e2);
        w = p.dot(e1);
      } else if (chart === 1) {
        u = p.dot(e2);
        w = p.dot(a);
      } else {
        u = p.dot(e1);
        w = p.dot(a);
      }
    } else {
      const i1 = (chart + 1) % 3;
      const i2 = (chart + 2) % 3;
      u = p.getComponent(i1);
      w = p.getComponent(i2);
    }
    uv[i * 2] = u;
    uv[i * 2 + 1] = w;
  }

  // Tangents from the texture coordinates, so the normal map and the anisotropy line up.
  const tan = new Float32Array(count * 3);
  const bit = new Float32Array(count * 3);
  const sdir = new THREE.Vector3();
  const tdir = new THREE.Vector3();
  const vertexOf = (i) => sources[i];
  for (let t = 0; t < triangleCount; t += 1) {
    const i0 = newIndex[t * 3];
    const i1 = newIndex[t * 3 + 1];
    const i2 = newIndex[t * 3 + 2];
    pa.fromBufferAttribute(position, vertexOf(i0));
    pb.fromBufferAttribute(position, vertexOf(i1));
    pc.fromBufferAttribute(position, vertexOf(i2));
    ab.subVectors(pb, pa);
    ac.subVectors(pc, pa);
    const du1 = uv[i1 * 2] - uv[i0 * 2];
    const dv1 = uv[i1 * 2 + 1] - uv[i0 * 2 + 1];
    const du2 = uv[i2 * 2] - uv[i0 * 2];
    const dv2 = uv[i2 * 2 + 1] - uv[i0 * 2 + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) continue;
    const r = 1 / det;
    sdir.copy(ab).multiplyScalar(dv2).addScaledVector(ac, -dv1).multiplyScalar(r);
    tdir.copy(ac).multiplyScalar(du1).addScaledVector(ab, -du2).multiplyScalar(r);
    for (const i of [i0, i1, i2]) {
      tan[i * 3] += sdir.x;
      tan[i * 3 + 1] += sdir.y;
      tan[i * 3 + 2] += sdir.z;
      bit[i * 3] += tdir.x;
      bit[i * 3 + 1] += tdir.y;
      bit[i * 3 + 2] += tdir.z;
    }
  }
  const tangents = new Float32Array(count * 4);
  const tv = new THREE.Vector3();
  const bv = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const groove = new THREE.Vector3();
  const across = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    n.fromBufferAttribute(normal, sources[i]).normalize();
    tv.set(tan[i * 3], tan[i * 3 + 1], tan[i * 3 + 2]);
    if (mapping === 'radial') {
      // The sheared v of a sector bends the tangents from the texture coordinates;
      // the exact direction across the circles keeps the reflections even.
      p.fromBufferAttribute(position, sources[i]).sub(center);
      q.copy(p).addScaledVector(a, -p.dot(a));
      groove.crossVectors(a, q);
      groove.addScaledVector(n, -groove.dot(n));
      if (groove.lengthSq() > 1e-12) {
        across.crossVectors(groove, n);
        tv.copy(across.multiplyScalar(across.dot(tv) < 0 ? -1 : 1));
      }
    }
    tv.addScaledVector(n, -tv.dot(n));
    if (tv.lengthSq() < 1e-16) {
      // No usable direction (e.g. on the turning axis); any tangent will do.
      tv.set(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0);
      tv.addScaledVector(n, -tv.dot(n));
    }
    tv.normalize();
    bv.set(bit[i * 3], bit[i * 3 + 1], bit[i * 3 + 2]);
    const handedness = cross.crossVectors(n, tv).dot(bv) < 0 ? -1 : 1;
    tangents[i * 4] = tv.x;
    tangents[i * 4 + 1] = tv.y;
    tangents[i * 4 + 2] = tv.z;
    tangents[i * 4 + 3] = handedness;
  }

  if (!index) {
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('tangent', new THREE.BufferAttribute(tangents, 4));
    return geometry;
  }

  const result = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (name === 'uv' || name === 'tangent') continue;
    const size = attribute.itemSize;
    const array = new attribute.array.constructor(count * size);
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < size; k += 1) array[i * size + k] = attribute.array[sources[i] * size + k];
    }
    result.setAttribute(name, new THREE.BufferAttribute(array, size, attribute.normalized));
  }
  result.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  result.setAttribute('tangent', new THREE.BufferAttribute(tangents, 4));
  result.setIndex(new THREE.BufferAttribute(newIndex, 1));
  result.userData = { ...geometry.userData };
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}
