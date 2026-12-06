import * as THREE from 'three';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { finishFrame } from './materials.js';

/**
 * Markings: text or a logo on a part, as from a laser, a printer or an
 * engraving tool. A marking is projected onto the part's surface like a
 * decal; it sits in the part's own coordinates, so it moves with the part.
 *
 * Marking: { id, name, partId, point, normal (part coordinates, set by
 * clicking the part), content 'text'|'image', text, font, image (PNG data
 * URL), style, color, height (mm), rotation (degrees), arc, enabled }.
 */

export const MARKING_STYLES = {
  laser: { label: 'Laser marked', color: '#2b2c2f' },
  print: { label: 'Printed', color: '#f4f4f2' },
  engraved: { label: 'Engraved' },
  embossed: { label: 'Embossed' },
};

export const MARKING_FONTS = {
  sans: { label: 'Sans serif', css: '600 {size}px "Helvetica Neue", Arial, sans-serif' },
  condensed: { label: 'Condensed', css: '600 {size}px "Arial Narrow", "Roboto Condensed", Arial, sans-serif', stretch: 0.82 },
  technical: { label: 'Technical', css: '500 {size}px "DIN Alternate", "Bahnschrift", "Eurostile", Arial, sans-serif' },
  mono: { label: 'Monospace', css: '500 {size}px "Consolas", "DejaVu Sans Mono", monospace' },
  serif: { label: 'Serif', css: '600 {size}px Georgia, "Times New Roman", serif' },
};

export const usesPartLook = (marking) => usesLookStyle(marking.style);
const usesLookStyle = (style) => style === 'engraved' || style === 'embossed';

export function defaultMarking(id, partId = null) {
  return {
    id,
    name: 'Marking',
    partId,
    point: null,
    normal: null,
    content: 'text',
    text: 'CLEARCOAT',
    font: 'sans',
    image: null,
    style: 'laser',
    color: MARKING_STYLES.laser.color,
    height: 5,
    rotation: 0,
    arc: false,
    enabled: true,
  };
}

/** Validated marking from stored data, or null. */
export function sanitizeMarking(saved, id) {
  if (!saved || typeof saved !== 'object') return null;
  const base = defaultMarking(id);
  const vector = (value) => (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : null);
  return {
    ...base,
    name: typeof saved.name === 'string' && saved.name ? saved.name : base.name,
    partId: Number.isInteger(saved.partId) ? saved.partId : null,
    point: vector(saved.point),
    normal: vector(saved.normal),
    content: saved.content === 'image' ? 'image' : 'text',
    text: typeof saved.text === 'string' ? saved.text : base.text,
    font: MARKING_FONTS[saved.font] ? saved.font : base.font,
    image: typeof saved.image === 'string' && saved.image.startsWith('data:image/') ? saved.image : null,
    style: MARKING_STYLES[saved.style] ? saved.style : base.style,
    color: typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : base.color,
    height: Number.isFinite(saved.height) && saved.height > 0 ? saved.height : base.height,
    rotation: Number.isFinite(saved.rotation) ? saved.rotation : 0,
    arc: Boolean(saved.arc),
    enabled: saved.enabled !== false,
  };
}

/**
 * Reads an image file (PNG, JPG, SVG …) into a PNG data URL no larger than
 * 1024 px, so it can live in the project data.
 */
export async function readMarkingImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth || 512;
    const height = image.naturalHeight || 512;
    const scale = Math.min(1, 1024 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// --- Artwork ----------------------------------------------------------------------

const imageCache = new Map();

/** A decoded image for a data URL; null until it has loaded (onLoad is called then). */
function loadedImage(dataUrl, onLoad) {
  let entry = imageCache.get(dataUrl);
  if (!entry) {
    const image = new Image();
    entry = { image, ready: false, waiting: new Set() };
    imageCache.set(dataUrl, entry);
    image.onload = () => {
      entry.ready = true;
      for (const callback of entry.waiting) callback();
      entry.waiting.clear();
    };
    image.src = dataUrl;
  }
  if (!entry.ready && onLoad) entry.waiting.add(onLoad);
  return entry.ready ? entry.image : null;
}

const fontCss = (font, size) => MARKING_FONTS[font].css.replace('{size}', String(size));

/**
 * Draws the marking's artwork (white on transparent) and returns { canvas,
 * aspect } where aspect = width / height of the artwork on the part.
 * For text along a circle, `arc` = { radius (in text heights), angle } and
 * the canvas is square, centred on the circle.
 */
function drawArtwork(marking, arc, onLoad) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (marking.content === 'image') {
    const image = marking.image ? loadedImage(marking.image, onLoad) : null;
    if (!image) return null;
    const aspect = image.naturalWidth / image.naturalHeight || 1;
    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(8, Math.round(image.naturalWidth * scale)) + 16;
    canvas.height = Math.max(8, Math.round(image.naturalHeight * scale)) + 16;
    // Coloured logos keep their colours when printed; other styles use the shape only.
    context.drawImage(image, 8, 8, canvas.width - 16, canvas.height - 16);
    if (marking.style !== 'print') {
      context.globalCompositeOperation = 'source-in';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    return { canvas, aspect: canvas.width / canvas.height, colored: marking.style === 'print', padding: 8 / canvas.height };
  }

  const text = marking.text.trim() || ' ';
  const font = MARKING_FONTS[marking.font];
  const stretch = font.stretch ?? 1;
  const glyph = 200;
  const pad = glyph * 0.3;
  context.font = fontCss(marking.font, glyph);
  const width = Math.max(context.measureText(text).width * stretch, 1);

  if (arc) {
    // The circle's radius in pixels: the text's middle line runs along it.
    const radius = arc.radius * glyph;
    const outer = radius + glyph;
    const size = Math.min(4096, Math.ceil(outer * 2 + pad * 2));
    const scale = size / (outer * 2 + pad * 2);
    canvas.width = size;
    canvas.height = size;
    context.translate(size / 2, size / 2);
    context.scale(scale, scale);
    context.font = fontCss(marking.font, glyph);
    context.fillStyle = '#ffffff';
    context.textBaseline = 'middle';
    context.textAlign = 'center';
    // Characters run clockwise, centred on the clicked angle; canvas y points down.
    const total = width / radius;
    let angle = -arc.angle - total / 2;
    for (const char of text) {
      const advance = (context.measureText(char).width * stretch) / radius;
      angle += advance / 2;
      context.save();
      context.rotate(angle);
      context.translate(radius, 0);
      context.rotate(Math.PI / 2);
      context.scale(stretch, 1);
      context.fillText(char, 0, 0);
      context.restore();
      angle += advance / 2;
    }
    return { canvas, square: true, extent: (outer * 2 + pad * 2) / glyph };
  }

  canvas.width = Math.ceil(width + pad * 2);
  canvas.height = Math.ceil(glyph + pad * 2);
  context.font = fontCss(marking.font, glyph);
  context.fillStyle = '#ffffff';
  context.textBaseline = 'middle';
  context.textAlign = 'center';
  context.translate(canvas.width / 2, canvas.height / 2);
  context.scale(stretch, 1);
  context.fillText(text, 0, glyph * 0.04);
  return { canvas, aspect: canvas.width / canvas.height, padding: pad / canvas.height };
}

/** Blurs an alpha mask (box blur, clamped edges) into a height field. */
function heightField(alpha, width, height, radius) {
  let a = Float32Array.from(alpha);
  const b = new Float32Array(a.length);
  const pass = (src, dst, alongY) => {
    const lines = alongY ? width : height;
    const length = alongY ? height : width;
    const at = alongY ? (line, i) => i * width + line : (line, i) => line * width + i;
    for (let line = 0; line < lines; line += 1) {
      let sum = 0;
      const value = (i) => src[at(line, Math.min(Math.max(i, 0), length - 1))];
      for (let i = -radius; i <= radius; i += 1) sum += value(i);
      for (let i = 0; i < length; i += 1) {
        dst[at(line, i)] = sum / (radius * 2 + 1);
        sum += value(i + radius + 1) - value(i - radius);
      }
    }
  };
  for (let i = 0; i < 2; i += 1) {
    pass(a, b, false);
    pass(b, a, true);
  }
  return a;
}

/**
 * Textures for an engraved or embossed marking: the mask with a soft edge
 * (so the bevel shows) and a normal map of the recess or the bump.
 */
function reliefTextures(canvas, raised) {
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const alpha = new Float32Array(width * height);
  for (let i = 0; i < alpha.length; i += 1) alpha[i] = pixels[i * 4 + 3] / 255;
  const radius = Math.max(1, Math.round(height / 90));
  const field = heightField(alpha, width, height, radius);
  const normal = new Uint8Array(width * height * 4);
  const mask = new Uint8Array(width * height * 4);
  const strength = (raised ? 1 : -1) * 2.2 * radius;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const left = field[y * width + Math.max(x - 1, 0)];
      const right = field[y * width + Math.min(x + 1, width - 1)];
      const up = field[Math.max(y - 1, 0) * width + x];
      const down = field[Math.min(y + 1, height - 1) * width + x];
      // Canvas rows run downwards, texture v upwards.
      const dx = (right - left) * 0.5 * strength;
      const dy = (up - down) * 0.5 * strength;
      const scale = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
      normal[i * 4] = 127.5 - dx * scale;
      normal[i * 4 + 1] = 127.5 - dy * scale;
      normal[i * 4 + 2] = 127.5 + scale;
      normal[i * 4 + 3] = 255;
      const edge = Math.min(1, Math.max(alpha[i], field[i] * 2.2));
      mask[i * 4] = 255;
      mask[i * 4 + 1] = 255;
      mask[i * 4 + 2] = 255;
      mask[i * 4 + 3] = Math.round(edge * 255);
    }
  }
  const make = (data) => {
    const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
    texture.flipY = false;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 8;
    texture.needsUpdate = true;
    return texture;
  };
  // DataTextures are not flipped, so the rows go in bottom first.
  const flip = (data) => {
    const row = width * 4;
    const out = new Uint8Array(data.length);
    for (let y = 0; y < height; y += 1) out.set(data.subarray(y * row, y * row + row), (height - 1 - y) * row);
    return out;
  };
  const maskTexture = make(flip(mask));
  maskTexture.colorSpace = THREE.SRGBColorSpace;
  return { map: maskTexture, normalMap: make(flip(normal)) };
}

// --- Geometry ---------------------------------------------------------------------

const UP = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)];

/** Tangents along the decal's x direction, for the relief normal map. */
function decalTangents(geometry, xAxis, yAxis) {
  const normal = geometry.attributes.normal;
  const count = normal.count;
  const tangents = new Float32Array(count * 4);
  const n = new THREE.Vector3();
  const t = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    n.fromBufferAttribute(normal, i);
    t.copy(xAxis).addScaledVector(n, -xAxis.dot(n));
    if (t.lengthSq() < 1e-10) t.copy(yAxis).cross(n);
    t.normalize();
    const w = b.crossVectors(n, t).dot(yAxis) < 0 ? -1 : 1;
    tangents.set([t.x, t.y, t.z, w], i * 4);
  }
  geometry.setAttribute('tangent', new THREE.BufferAttribute(tangents, 4));
}

/** Drops triangles facing away from the projection, e.g. the far side of a thin plate. */
function keepFacing(geometry, direction) {
  const position = geometry.attributes.position.array;
  const normal = geometry.attributes.normal.array;
  const uv = geometry.attributes.uv.array;
  const keep = [];
  for (let t = 0; t < position.length / 9; t += 1) {
    let facing = 0;
    for (let c = 0; c < 3; c += 1) {
      const i = (t * 3 + c) * 3;
      facing += normal[i] * direction.x + normal[i + 1] * direction.y + normal[i + 2] * direction.z;
    }
    if (facing > 0.6) keep.push(t);
  }
  const out = new THREE.BufferGeometry();
  const pick = (array, size) => {
    const result = new Float32Array(keep.length * 3 * size);
    keep.forEach((t, k) => result.set(array.subarray(t * 3 * size, (t + 1) * 3 * size), k * 3 * size));
    return result;
  };
  out.setAttribute('position', new THREE.BufferAttribute(pick(position, 3), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(pick(normal, 3), 3));
  out.setAttribute('uv', new THREE.BufferAttribute(pick(uv, 2), 2));
  return out;
}

/**
 * Builds the mesh of a marking on a part, in the part's coordinates (add it
 * as a child of the part's mesh). Returns null when the marking cannot be
 * shown yet (not placed, image still loading); `onLoad` is called when an
 * image has loaded, so the caller can try again.
 */
export function buildMarkingMesh(marking, part, onLoad) {
  if (!marking.point || !marking.normal || !part) return null;
  const geometry = part.baseGeometry || part.mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const point = new THREE.Vector3().fromArray(marking.point);
  const normal = new THREE.Vector3().fromArray(marking.normal).normalize();

  // Text along a circle needs a face around the part's axis.
  let arc = null;
  let center = point.clone();
  let axisFrame = null;
  if (marking.arc && marking.content === 'text') {
    axisFrame = finishFrame('turned', part.look?.finishAxis ?? 'auto', geometry.boundingBox);
    if (Math.abs(axisFrame.axis.dot(normal)) > 0.95) {
      const offset = point.clone().sub(axisFrame.center);
      center = axisFrame.center.clone().addScaledVector(axisFrame.axis, offset.dot(axisFrame.axis));
      const radial = point.clone().sub(center);
      const radius = radial.length();
      if (radius > marking.height * 0.6) arc = { radius: radius / marking.height, radial };
    }
  }

  // Projector frame: z along the surface normal, x along the text.
  const z = normal.clone();
  const up = Math.abs(UP[0].dot(z)) < 0.95 ? UP[0] : UP[1];
  const x = new THREE.Vector3().crossVectors(up, z).normalize();
  if (x.lengthSq() < 0.5) x.set(1, 0, 0);
  const y = new THREE.Vector3().crossVectors(z, x);
  const turn = THREE.MathUtils.degToRad(marking.rotation);
  if (turn) {
    x.applyAxisAngle(z, turn);
    y.applyAxisAngle(z, turn);
  }
  if (arc) {
    // Angle of the clicked point in the projector frame, where the text is centred.
    const radial = arc.radial;
    arc.angle = Math.atan2(radial.dot(y), radial.dot(x));
  }

  const artwork = drawArtwork(marking, arc, onLoad);
  if (!artwork) return null;
  let width;
  let height;
  if (artwork.square) {
    width = height = artwork.extent * marking.height;
  } else {
    // The text (or logo) height is the marking height; the canvas has padding around it.
    height = marking.height * (1 + 2 * (artwork.padding ?? 0));
    width = height * artwork.aspect;
  }
  // Deep enough for curved faces, shallow enough to miss faces further in.
  const curvatureDepth = artwork.square ? marking.height * 2 : Math.max(width, height) * 0.6;
  const size = new THREE.Vector3(width, height, curvatureDepth);

  const basis = new THREE.Matrix4().makeBasis(x, y, z);
  const orientation = new THREE.Euler().setFromRotationMatrix(basis);
  const holder = new THREE.Mesh(geometry);
  holder.updateMatrixWorld(true);
  let decal = new DecalGeometry(holder, center, orientation, size);
  if (decal.attributes.position.count === 0) {
    decal.dispose();
    return null;
  }
  const facing = keepFacing(decal, z);
  decal.dispose();
  decal = facing;
  if (decal.attributes.position.count === 0) return null;

  // A hair above the surface, so it never fights with it.
  const lift = geometry.boundingBox.getSize(new THREE.Vector3()).length() * 1e-4;
  const position = decal.attributes.position;
  const normals = decal.attributes.normal;
  for (let i = 0; i < position.count; i += 1) {
    position.setXYZ(
      i,
      position.getX(i) + normals.getX(i) * lift,
      position.getY(i) + normals.getY(i) * lift,
      position.getZ(i) + normals.getZ(i) * lift,
    );
  }
  decalTangents(decal, x, y);
  decal.computeBoundingBox();
  decal.computeBoundingSphere();

  const material = markingMaterial(marking, part, artwork);
  const mesh = new THREE.Mesh(decal, material);
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.userData.marking = marking.id;
  return mesh;
}

function markingMaterial(marking, part, artwork) {
  const look = part.look;
  const common = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.FrontSide };
  if (usesLookStyle(marking.style)) {
    const { map, normalMap } = reliefTextures(artwork.canvas, marking.style === 'embossed');
    const base = new THREE.Color(look?.color ?? part.colorHex ?? '#c9ced6');
    // Recesses collect a little dirt and shadow; raised marks stay like the part.
    if (marking.style === 'engraved') base.multiplyScalar(0.6);
    const roughness = Math.min(1, (look?.params.roughness ?? 0.4) + (marking.style === 'engraved' ? 0.18 : 0.05));
    const material = new THREE.MeshPhysicalMaterial({
      ...common,
      color: base,
      map,
      normalMap,
      metalness: look?.params.metalness ?? 0,
      roughness,
      alphaTest: 0.02,
    });
    material.userData.ownTextures = [map, normalMap];
    return material;
  }
  const map = new THREE.CanvasTexture(artwork.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const laser = marking.style === 'laser';
  const material = new THREE.MeshPhysicalMaterial({
    ...common,
    color: artwork.colored ? '#ffffff' : marking.color,
    map,
    metalness: laser ? Math.min(look?.params.metalness ?? 0, 0.4) : 0,
    roughness: laser ? 0.55 : 0.42,
    alphaTest: 0.02,
  });
  material.userData.ownTextures = [map];
  return material;
}

export function disposeMarkingMesh(mesh) {
  mesh.geometry.dispose();
  for (const texture of mesh.material.userData.ownTextures || []) texture.dispose();
  mesh.material.dispose();
}
