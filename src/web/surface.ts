import * as THREE from 'three';

/**
 * Weathered surfaces. Every material reads the same small noise picture, which
 * is made once in memory, so grit costs no extra shapes and no downloads.
 */

export type Surface = 'land' | 'sea' | 'building' | 'unit';

const SIZE = 256;

/** Smooth random hills that repeat without a seam. Values run from 0 to 1. */
function hills(cells: number, seed: number): (x: number, y: number) => number {
  const at = (x: number, y: number) => {
    const s = Math.sin(((x + cells) % cells) * 127.1 + ((y + cells) % cells) * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (px, py) => {
    const x = (px / SIZE) * cells, y = (py / SIZE) * cells, i = Math.floor(x), j = Math.floor(y);
    const u = ease(x - i), v = ease(y - j);
    const top = at(i, j) * (1 - u) + at(i + 1, j) * u;
    const low = at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u;
    return top * (1 - v) + low * v;
  };
}

/** Red: fine grain. Green: broad stains. Blue: ridges, used for cracks and for waves. */
function noisePicture(): THREE.DataTexture {
  const grain = [hills(128, 1), hills(64, 2), hills(32, 3)], stain = [hills(4, 4), hills(9, 5), hills(20, 6)];
  const ridge = [hills(8, 7), hills(17, 8), hills(37, 9)];
  const mix = (f: Array<(x: number, y: number) => number>, x: number, y: number) =>
    f[0]!(x, y) * 0.55 + f[1]!(x, y) * 0.3 + f[2]!(x, y) * 0.15;
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const o = (y * SIZE + x) * 4;
      data[o] = mix(grain, x, y) * 255;
      data[o + 1] = mix(stain, x, y) * 255;
      data[o + 2] = (1 - Math.abs(mix(ridge, x, y) * 2 - 1)) * 255;
      data[o + 3] = 255;
    }
  const t = new THREE.DataTexture(data, SIZE, SIZE);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

let picture: THREE.DataTexture | null = null;

const HEAD = /* glsl */ `
  uniform sampler2D noisePicture;
  varying vec3 vPlace;
  varying vec3 vSize;
  float brightness(vec3 c) { return dot(c, vec3(0.3, 0.55, 0.15)); }
`;

const DIRT = /* glsl */ `
  vec3 face = abs(normalize(cross(dFdx(vPlace), dFdy(vPlace))));
  vec2 spot = face.y > 0.55 ? vPlace.xz : face.x > face.z ? vPlace.zy : vPlace.xy;
`;

const COLOUR: Record<Surface, string> = {
  land: `${DIRT}
    float grain = texture2D(noisePicture, spot * 0.43).r;
    float stain = texture2D(noisePicture, spot * 0.057).g;
    float crack = smoothstep(0.86, 0.99, texture2D(noisePicture, spot * 0.19).b);
    diffuseColor.rgb *= 0.55 + grain * 0.85;
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.62, 0.55, 0.5), smoothstep(0.42, 0.68, stain));
    diffuseColor.rgb *= 1.0 - crack * 0.28;
    if (face.y < 0.55) diffuseColor.rgb *= 0.55;`,
  sea: `${DIRT}
    diffuseColor.rgb *= 0.75 + texture2D(noisePicture, spot * 0.05).g * 0.5;`,
  building: `${DIRT}
    float grain = texture2D(noisePicture, spot * 1.1).r;
    float soot = texture2D(noisePicture, spot * 0.37).g;
    diffuseColor.rgb *= (0.6 + grain * 0.6) * (0.65 + soot * 0.6);`,
  unit: `${DIRT}
    float grain = texture2D(noisePicture, spot * 0.9).r;
    float wear = texture2D(noisePicture, spot * 0.31).g;
    float seam = smoothstep(0.88, 0.99, texture2D(noisePicture, spot * 0.27).b);
    diffuseColor.rgb *= (0.6 + grain * 0.7) * (0.7 + wear * 0.55) * (1.0 - seam * 0.4);`,
};

const LIGHT: Partial<Record<Surface, string>> = {
  // A flat grey sky and one break in the cloud, bent by the waves.
  sea: /* glsl */ `
    if (face.y > 0.55) {
      vec2 p = vPlace.xz;
      #define WAVE(o) (texture2D(noisePicture, (p + o) * vec2(0.035, 0.085)).g + 0.22 * texture2D(noisePicture, (p + o) * vec2(0.09, 0.2) + 0.31).g)
      float here = WAVE(vec2(0.0));
      vec3 up = normalize(vec3(here - WAVE(vec2(0.12, 0.0)), 0.3, here - WAVE(vec2(0.0, 0.12))));
      vec3 look = normalize(vPlace - cameraPosition);
      vec3 bounce = reflect(look, up);
      float edge = 0.1 + 0.9 * pow(1.0 - max(dot(-look, up), 0.0), 4.0);
      vec3 sky = mix(vec3(0.36, 0.41, 0.43), vec3(0.08, 0.11, 0.13), clamp(bounce.y, 0.0, 1.0));
      float gap = pow(max(dot(bounce, normalize(vec3(-0.35, 0.8, -0.62))), 0.0), 34.0);
      // Water nobody is watching stays dull.
      float watched = smoothstep(0.012, 0.02, vColor.b - vColor.r);
      gl_FragColor.rgb += (sky * edge * 0.8 + vec3(0.62, 0.6, 0.52) * gap * 0.3) * watched;
    }`,
  // A few windows are still lit.
  building: /* glsl */ `
    if (face.y < 0.55 && vSize.y > 0.08) {
      vec2 wall = vec2(fwidth(vSize.x) < fwidth(vSize.z) ? vSize.z : vSize.x, vSize.y) / vec2(0.062, 0.08);
      vec2 room = floor(wall), inside = fract(wall);
      float lit = step(0.8, fract(sin(dot(room + floor(vPlace.xz * 1.3), vec2(12.99, 78.23))) * 43758.5));
      float pane = step(0.22, inside.x) * step(inside.x, 0.78) * step(0.25, inside.y) * step(inside.y, 0.75);
      float close = 1.0 - smoothstep(0.35, 0.9, max(fwidth(wall.x), fwidth(wall.y)));
      float powered = smoothstep(0.055, 0.08, brightness(vColor.rgb));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.85, 0.52, 0.2), lit * pane * close * powered);
    }`,
};

export function surface(kind: Surface, options: THREE.MeshLambertMaterialParameters = {}): THREE.MeshLambertMaterial {
  picture ??= noisePicture();
  const material = new THREE.MeshLambertMaterial({ flatShading: true, ...options });
  material.onBeforeCompile = (shader) => {
    shader.uniforms['noisePicture'] = { value: picture };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPlace;\nvarying vec3 vSize;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vPlace = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
          vSize = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        #else
          // Units carry their dirt with them when they move.
          vPlace = position;
          vSize = position;
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${COLOUR[kind]}`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${LIGHT[kind] ?? ''}`);
  };
  material.customProgramCacheKey = () => `weathered-${kind}`;
  return material;
}

/** One smoke column with a fire at its foot. */
export function smokePicture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const puff = (x: number, y: number, r: number, colour: string, strength: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${colour},${strength})`);
    g.addColorStop(1, `rgba(${colour},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  for (let i = 0; i < 34; i++) {
    const up = i / 33, drift = Math.sin(i * 2.4) * (4 + up * 14) + up * 22;
    puff(50 + drift, 236 - up * 196, 12 + up * 24, i % 3 ? '26,25,25' : '58,54,51', 0.6 * (1 - up * 0.7));
  }
  for (const [x, y, r] of [[38, 220, 15], [52, 214, 20], [66, 222, 14], [50, 202, 11]] as const) puff(x, y, r, '255,110,28', 0.7);
  puff(44, 224, 9, '255,205,120', 0.8);
  puff(58, 223, 8, '255,205,120', 0.7);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
