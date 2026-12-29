import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { SiteKind, UnitKind } from '../scenario/types.ts';

/**
 * Every unit and site is one merged shape with its colours baked in, so each
 * costs a single draw call. Shapes are built once and shared. Units face +x.
 */

const PAINT = {
  stone: '#9b968c', red: '#8f3a28', dark: '#33393b', gold: '#b98a34', steel: '#c3c5c3',
  hull: '#5d686d', green: '#666a4c', reef: '#5b6a66', coral: '#b4513c', kite: '#b5a284',
  plum: '#5a4560', shell: '#80654a', jaw: '#b5a88d', eye: '#ffe98a',
} as const;
type Paint = keyof typeof PAINT;

interface Place {
  x?: number; y?: number; z?: number;
  rx?: number; ry?: number; rz?: number;
  sx?: number; sy?: number; sz?: number;
}

class Shape {
  private parts: THREE.BufferGeometry[] = [];

  add(geometry: THREE.BufferGeometry, paint: Paint, at: Place = {}): this {
    const part = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    part.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(at.x ?? 0, at.y ?? 0, at.z ?? 0),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(at.rx ?? 0, at.ry ?? 0, at.rz ?? 0)),
        new THREE.Vector3(at.sx ?? 1, at.sy ?? 1, at.sz ?? 1),
      ),
    );
    part.deleteAttribute('uv');
    const colour = new THREE.Color(PAINT[paint]);
    const count = part.getAttribute('position').count;
    const colours = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) colour.toArray(colours, i * 3);
    part.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    this.parts.push(part);
    return this;
  }

  done(): THREE.BufferGeometry {
    const merged = mergeGeometries(this.parts);
    for (const p of this.parts) p.dispose();
    return merged;
  }
}

const box = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const cone = (r: number, h: number, sides = 5) =>
  new THREE.ConeGeometry(r, h, sides).translate(0, h / 2, 0);
const post = (top: number, bottom: number, h: number, sides = 7) =>
  new THREE.CylinderGeometry(top, bottom, h, sides).translate(0, h / 2, 0);
const outline = (points: Array<[number, number]>) =>
  new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));

/** Where each vehicle stands. A formation shows one vehicle for each point of strength. */
const SLOTS: ReadonlyArray<[number, number]> = [
  [0.34, 0], [-0.02, 0.32], [-0.02, -0.32], [-0.4, 0.14], [-0.4, -0.3],
];

function unitShape(kind: UnitKind, strength: number): THREE.BufferGeometry {
  const s = new Shape();
  switch (kind) {
    case 'titan': {
      // The Sounder: a high arched mantle on four pillars, crowned with coral.
      const mantle = new THREE.SphereGeometry(1, 12, 7);
      const p = mantle.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        p.setXYZ(
          i,
          x * 1.12,
          y > 0
            ? y * (1.05 + 0.55 * Math.max(0, 1 - Math.abs(x)))
            : y * 0.12 + 0.35 * (1 - x * x) * (1 - z * z),
          z * 0.74,
        );
      }
      s.add(mantle, 'reef', { y: 1.25 });
      for (const x of [-0.7, 0.7])
        for (const z of [-0.4, 0.4])
          s.add(post(0.25, 0.2, 1.4, 6), 'reef', { x, z }).add(post(0.24, 0.32, 0.18, 6), 'dark', { x, z });
      for (const [x, y, z, rz] of [
        [-0.3, 2.6, 0.1, 0.3], [0, 2.75, -0.1, 0], [0.3, 2.55, 0.15, -0.35],
        [-0.55, 2.2, -0.15, 0.5], [0.6, 2.1, -0.1, -0.55],
      ] as const)
        s.add(cone(0.1, 0.5, 4), 'coral', { x, y, z, rz });
      for (const z of [-0.22, 0, 0.22])
        s.add(new THREE.SphereGeometry(0.075, 6, 4), 'eye', { x: 1.12, y: 1.4, z });
      break;
    }
    case 'flyer': {
      // The Veil: a split-winged kite with a forked keel.
      const wing = new THREE.ShapeGeometry(
        outline([[0.35, 0], [-0.1, 1.3], [-0.25, 0.75], [-0.75, 1], [-0.4, 0]]),
      ).rotateX(Math.PI / 2);
      for (const side of [1, -1]) {
        s.add(wing, 'kite', { y: 1.3, sz: side, rx: -side * 0.25 });
        s.add(new THREE.ConeGeometry(0.05, 1, 4).rotateZ(Math.PI / 2), 'plum', {
          x: -0.85, y: 1.32, z: side * 0.16, ry: side * 0.25,
        });
      }
      s.add(new THREE.SphereGeometry(0.2, 7, 5), 'plum', { x: 0.05, y: 1.3, sx: 2 });
      break;
    }
    case 'burrower': {
      // Gravel: six legs, shovel jaws.
      for (let i = 0; i < 3; i++)
        s.add(new THREE.SphereGeometry(0.42 - i * 0.05, 8, 5), 'shell', { x: 0.3 - i * 0.4, y: 0.42, sy: 0.8 });
      for (const side of [1, -1]) {
        for (let i = 0; i < 3; i++)
          s.add(post(0.05, 0.08, 0.6, 4), 'dark', { x: 0.3 - i * 0.35, z: side * 0.62, rx: -side * 0.5 });
        s.add(new THREE.BoxGeometry(0.42, 0.1, 0.3), 'jaw', { x: 0.78, y: 0.22, z: side * 0.2, rz: -0.35 });
      }
      break;
    }
    case 'aircraft': {
      const wing = new THREE.ShapeGeometry(
        outline([[0.3, 0], [-0.2, 0.22], [-0.12, 0], [-0.2, -0.22]]),
      ).rotateX(-Math.PI / 2);
      for (const [x, z] of SLOTS.slice(0, strength))
        s.add(wing, 'steel', { x, y: 0.95, z }).add(
          new THREE.ConeGeometry(0.05, 0.5, 4).rotateZ(-Math.PI / 2), 'red', { x, y: 0.97, z },
        );
      break;
    }
    case 'tank':
      for (const [x, z] of SLOTS.slice(0, strength))
        s.add(box(), 'green', { x, z, sx: 0.32, sy: 0.13, sz: 0.22 })
          .add(box(), 'green', { x, y: 0.13, z, sx: 0.16, sy: 0.1, sz: 0.14 })
          .add(box(), 'dark', { x: x + 0.19, y: 0.17, z, sx: 0.24, sy: 0.03, sz: 0.03 });
      break;
    case 'ship':
    case 'carrier': {
      const big = kind === 'carrier';
      const l = big ? 1.5 : 1;
      s.add(
        new THREE.ExtrudeGeometry(
          outline([[-l / 2, -0.17], [l * 0.3, -0.17], [l / 2, 0], [l * 0.3, 0.17], [-l / 2, 0.17]]),
          { depth: 0.2, bevelEnabled: false },
        ).rotateX(-Math.PI / 2),
        'hull',
      ).add(box(), 'steel', { x: big ? 0.1 : 0, y: 0.2, z: big ? 0.09 : 0, sx: 0.28, sy: 0.24, sz: 0.1 });
      if (big) s.add(box(), 'dark', { x: -0.1, y: 0.2, z: -0.05, sx: 1.2, sy: 0.012, sz: 0.13 });
      break;
    }
  }
  return s.done();
}

const units = new Map<string, THREE.BufferGeometry>();
/** Shared, so never dispose of it. */
export function unitGeometry(kind: UnitKind, strength = 3): THREE.BufferGeometry {
  const count = kind === 'tank' || kind === 'aircraft' ? Math.max(1, Math.min(5, strength)) : 0;
  const id = `${kind}:${count}`;
  let shape = units.get(id);
  if (!shape) units.set(id, (shape = unitShape(kind, count)));
  return shape;
}

/** City blocks and town houses vary from tile to tile, so the scene draws those itself. */
export type ModelledSite = Exclude<SiteKind, 'district' | 'town'> | 'launcher';

function siteShape(kind: ModelledSite): THREE.BufferGeometry {
  const s = new Shape();
  const around = (n: number, r: number, place: (x: number, z: number, i: number) => void) => {
    for (let i = 0; i < n; i++)
      place(Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r, i);
  };
  switch (kind) {
    case 'reactor':
      for (const x of [-0.28, 0.28])
        s.add(post(0.17, 0.27, 0.62, 9), 'stone', { x }).add(post(0.13, 0.13, 0.03, 9), 'gold', { x, y: 0.61 });
      break;
    case 'shrine':
      for (const x of [-0.27, 0.27]) s.add(post(0.04, 0.05, 0.6, 5), 'red', { x });
      s.add(new THREE.BoxGeometry(0.85, 0.08, 0.12), 'red', { y: 0.62 });
      s.add(new THREE.BoxGeometry(0.62, 0.05, 0.08), 'red', { y: 0.46 });
      break;
    case 'feeding':
      s.add(post(0.3, 0.36, 0.06), 'gold', { x: -0.2, z: 0.1 })
        .add(post(0.2, 0.26, 0.06), 'gold', { x: 0.32, z: -0.2 })
        .add(post(0.14, 0.2, 0.06), 'gold', { x: 0.2, z: 0.4 });
      break;
    case 'relic':
      around(5, 0.42, (x, z) => s.add(box(), 'stone', { x, z, sx: 0.14, sy: 0.5, sz: 0.1 }));
      break;
    case 'base':
      s.add(new THREE.BoxGeometry(1.2, 0.05, 0.28), 'dark', { y: 0.03, z: 0.25 })
        .add(box(), 'stone', { x: -0.2, z: -0.3, sx: 0.5, sy: 0.2, sz: 0.3 })
        .add(post(0.05, 0.07, 0.55, 5), 'stone', { x: 0.4, z: -0.3 });
      break;
    case 'lair':
      around(6, 0.55, (x, z, i) => s.add(cone(0.15, 0.5 + (i % 3) * 0.15), 'dark', { x, z }));
      break;
    case 'launcher':
      s.add(box(), 'dark', { sx: 0.8, sy: 0.12, sz: 0.8 })
        .add(post(0.1, 0.12, 1.3, 6), 'steel', { y: 0.12 })
        .add(cone(0.1, 0.3, 6), 'red', { y: 1.42 })
        .add(box(), 'red', { x: 0.24, y: 0.12, sx: 0.08, sy: 1.1, sz: 0.08 });
      break;
  }
  return s.done();
}

const sites = new Map<ModelledSite, THREE.BufferGeometry>();
/** Shared, so never dispose of it. */
export function siteGeometry(kind: ModelledSite): THREE.BufferGeometry {
  let shape = sites.get(kind);
  if (!shape) sites.set(kind, (shape = siteShape(kind)));
  return shape;
}
