import * as THREE from 'three';
import type { Combat } from '../engine/api.ts';
import type { Hex } from '../scenario/types.ts';
import { icon, type Icon } from './icons.ts';

/**
 * Short combat effects: tracers, lunges, sparks, shockwaves and a note with the
 * real result. Everything shares two instanced shapes, so a fight costs two
 * extra draw calls while it lasts and nothing afterwards.
 */

/** Seconds from the order to the blow landing. Sound uses it too. */
export const IMPACT = 0.22;
const TAIL = 0.45;

export interface Stage {
  ground(h: Hex): THREE.Vector3 | null;
  piece(h: Hex, kind: string | undefined): THREE.Object3D | null;
  /** Screen position of a point, or null when it is out of view. */
  screen(p: THREE.Vector3): { x: number; y: number } | null;
  notes: HTMLElement;
}

interface Playing {
  start: number;
  length: number;
  impactAt: number;
  landed: boolean;
  draw: (t: number) => void;
  land: () => void;
}

const HOT = new THREE.Color('#ffb45c');
const EMBER = new THREE.Color('#ff6a34');
const DUST = new THREE.Color('#a2978a');
const FOAM = new THREE.Color('#b9d6da');
const WHITE = new THREE.Color('#fff4dd');
const HUMAN = new Set(['tank', 'aircraft', 'ship', 'carrier']);

const chest = (kind: string | undefined) =>
  kind === 'titan' ? 1.5 : kind === 'flyer' ? 1.3 : kind === 'aircraft' ? 0.95 : 0.35;
const spread = (i: number, k: number) => {
  const s = Math.sin(i * 91.7 + k * 47.3) * 9301.77;
  return s - Math.floor(s);
};

export class Effects {
  readonly group = new THREE.Group();
  private readonly stage: Stage;
  private readonly calm: boolean;
  private readonly streaks = Effects.batch(new THREE.BoxGeometry(1, 0.035, 0.035), 256, 0.95);
  private readonly waves = Effects.batch(new THREE.RingGeometry(0.86, 1, 28).rotateX(-Math.PI / 2), 32, 0.8);
  private playing: Playing[] = [];
  private readonly pushes = new Map<THREE.Object3D, THREE.Vector3>();
  private clock = 0;

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly along = new THREE.Vector3();
  private readonly east = new THREE.Vector3(1, 0, 0);

  constructor(stage: Stage, calm: boolean) {
    this.stage = stage;
    this.calm = calm;
    this.group.add(this.streaks, this.waves);
  }

  private static batch(shape: THREE.BufferGeometry, size: number, opacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(shape, new THREE.MeshBasicMaterial({
      transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }), size);
    mesh.setColorAt(0, WHITE);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    return mesh;
  }

  /** Drop everything, including notes. Used when the screen passes to another player. */
  clear(): void {
    this.playing = [];
    this.pushes.clear();
    this.streaks.count = this.waves.count = 0;
    this.stage.notes.querySelectorAll('.hit-note').forEach((n) => n.remove());
  }

  /** Seconds until the last blow queued so far lands. */
  play(combat: Combat): number {
    const waiting = this.playing.filter((p) => !p.landed);
    // Several blows follow one another, closer together the more there are.
    const gap = waiting.length > 3 ? 0.08 : 0.2;
    const start = waiting.length > 0 ? waiting.at(-1)!.start + gap : this.clock;
    const { kind, from, attacker } = combat;
    const source = from && this.stage.ground(from);
    const actor = from ? this.stage.piece(from, attacker) : null;
    const targets = combat.hits.flatMap((hit) => {
      const ground = this.stage.ground(hit.at);
      if (!ground) return [];
      const at = ground.clone().setY(ground.y + chest(hit.kind));
      // Blows land on the near side of something big, not in its middle.
      if (source && hit.kind === 'titan') at.add(this.along.copy(source).sub(ground).setY(0).setLength(0.8));
      return [{ hit, at, piece: this.stage.piece(hit.at, hit.kind) }];
    });
    const tiles = combat.tiles.flatMap((h) => this.stage.ground(h) ?? []);
    const reach = (p: THREE.Vector3) => (source ? Math.hypot(p.x - source.x, p.z - source.z) : 0);
    // Surge sweeps its tiles whether or not anyone is standing there.
    const aims = kind === 'breath' ? tiles.map((t) => t.setY(t.y + 0.35)).sort((a, b) => reach(a) - reach(b))
      : targets.length > 0 ? targets.map((t) => t.at) : tiles;
    const shot = attacker !== undefined && HUMAN.has(attacker);
    const muzzle = source?.clone().setY(source.y + chest(attacker));
    const big = kind === 'breath' || kind === 'weapon' || kind === 'target';
    const colour = kind === 'breath' ? FOAM : kind === 'attackSite' || kind === 'barrage' ? DUST : HOT;

    this.playing.push({
      start,
      impactAt: start + IMPACT,
      length: IMPACT + TAIL + (big ? 0.35 : 0),
      landed: false,
      land: () => {
        for (const { hit, at } of targets) {
          // Only units get a number. A site falling down speaks for itself.
          if (hit.kind === 'site') continue;
          if (hit.damage > 0) this.note(at, String(-hit.damage), null, 'hurt');
          else if (!combat.sightLost) this.note(at, '', 'guard', 'held');
        }
        if (combat.sightLost && aims[0]) this.note(aims[0], String(-combat.sightLost), 'scout', 'blind');
      },
      draw: (t) => {
        if (this.calm) return;
        const after = t - IMPACT;
        if (muzzle && (shot || kind === 'barrage')) {
          for (const aim of aims.slice(0, 3))
            for (let i = 0; i < 6; i++) {
              const f = (t - i * 0.028) / IMPACT;
              if (f > 0 && f < 1) this.tracer(muzzle, aim, f, i, kind === 'barrage' ? 1.6 : 0.35);
            }
        } else if (actor && aims[0] && !big) {
          // A monster throws its weight at the target and comes back.
          const f = Math.min(1, t / (IMPACT * 2));
          this.push(actor, this.along.copy(aims[0]).sub(actor.position).setY(0).multiplyScalar(0.42 * Math.sin(f * Math.PI)));
        }
        if (kind === 'target' || kind === 'weapon')
          for (const aim of aims) {
            const f = Math.min(1, t / IMPACT);
            if (after < 0.2) this.streak(aim.clone().setY(aim.y + 14 * (1 - f) + 2), new THREE.Vector3(0, -1, 0), 5, WHITE, kind === 'weapon' ? 6 : 3);
          }
        if (kind === 'breath' && source) {
          // A swell gathers under the Titan and rolls out along the line.
          const far = aims.at(-1) ?? source, f = Math.min(1, t / 0.5);
          for (let i = 0; i < 4; i++) {
            const g = f - i * 0.09;
            if (g > 0) this.wave(new THREE.Vector3().lerpVectors(source, far, g).setY(source.y + 0.4), 0.5 + g * 0.6, FOAM, (1 - f * 0.8) * (1 - i * 0.2));
          }
        }
        if (after < 0) return;
        const k = after / (TAIL + (big ? 0.35 : 0));
        if (k >= 1) return;
        for (const aim of aims) {
          this.wave(aim.clone().setY(aim.y - 0.1), 0.25 + Math.sqrt(k) * (big ? 1.5 : 0.95), colour, 1 - k);
          const n = big ? 16 : 10;
          for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + spread(i, 1), out = 0.5 + spread(i, 2) * 0.9;
            const dir = new THREE.Vector3(Math.cos(a) * out, 1.1 * spread(i, 3) + 0.5 - k * 2.2, Math.sin(a) * out);
            const at = aim.clone().add(new THREE.Vector3(Math.cos(a) * out * k, (0.5 + spread(i, 3)) * k - 1.3 * k * k, Math.sin(a) * out * k));
            this.streak(at, dir.normalize(), 0.26 * (1 - k) + 0.04, i % 3 ? colour : EMBER, 1 - k);
          }
        }
        for (const { piece, hit } of targets) {
          if (!piece || k > 0.6) continue;
          const shake = (hit.damage > 0 ? 0.11 : 0.04) * (1 - k / 0.6);
          this.push(piece, this.along.set(Math.sin(after * 90) * shake, 0, Math.cos(after * 77) * shake));
        }
      },
    });
    return start + IMPACT - this.clock;
  }

  /** Part of the mission is done here. Slower and brighter than a blow, so it can't be missed. */
  celebrate(at: Hex): void {
    const ground = this.stage.ground(at);
    if (!ground) return;
    const top = ground.clone().setY(ground.y + 1.2);
    this.playing.push({
      start: this.clock, impactAt: this.clock + 0.05, length: 1.2, landed: false,
      land: () => this.note(top, '', 'done', 'won'),
      draw: (t) => {
        const k = t / 1.2;
        if (this.calm || k >= 1) return;
        for (const lag of [0, 0.18]) {
          const f = (k - lag) / (1 - lag);
          if (f > 0) this.wave(ground.clone().setY(ground.y + 0.08), 0.5 + Math.sqrt(f) * 1.6, HOT, 1 - f);
        }
        for (let i = 0; i < 18; i++) {
          const a = (i / 18) * Math.PI * 2, rise = k * (1.6 + spread(i, 6) * 1.6);
          this.streak(new THREE.Vector3(ground.x + Math.cos(a) * 0.8, ground.y + rise, ground.z + Math.sin(a) * 0.8), new THREE.Vector3(0, 1, 0), 0.4 * (1 - k) + 0.05, i % 2 ? HOT : WHITE, 1 - k);
        }
      },
    });
  }

  /** A destroyed unit stays until the blow lands, then goes down. */
  bringDown(mesh: THREE.Object3D, wait: number, done: () => void): void {
    if (this.calm) return done();
    const start = this.clock, y = mesh.position.y;
    this.playing.push({
      start, impactAt: start + wait + 0.4, length: wait + 0.45, landed: false, land: done,
      draw: (t) => {
        const f = Math.max(0, Math.min(1, (t - wait) / 0.4));
        mesh.position.y = y - f * f * 1.1;
        mesh.rotation.z = f * 0.5;
      },
    });
  }

  /** Move time on. Returns whether anything is still playing. */
  step(dt: number): boolean {
    this.streaks.count = this.waves.count = 0;
    this.pushes.clear();
    if (this.playing.length === 0) return false;
    this.clock += dt;
    for (const p of [...this.playing]) {
      const t = this.clock - p.start;
      if (t < 0) continue;
      if (!p.landed && this.clock >= p.impactAt) {
        p.landed = true;
        p.land();
      }
      p.draw(t);
    }
    this.playing = this.playing.filter((p) => !p.landed || this.clock - p.start < p.length);
    for (const mesh of [this.streaks, this.waves]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
    return this.playing.length > 0;
  }

  /** Lunges and shakes only exist while a frame is drawn, so they never disturb where a unit stands. */
  displace(way: 1 | -1): void {
    for (const [o, by] of this.pushes) o.position.addScaledVector(by, way);
  }

  private push(o: THREE.Object3D, by: THREE.Vector3): void {
    const sum = this.pushes.get(o);
    if (sum) sum.add(by);
    else this.pushes.set(o, by.clone());
  }

  private tracer(a: THREE.Vector3, b: THREE.Vector3, f: number, i: number, arc: number): void {
    const at = (g: number) => new THREE.Vector3().lerpVectors(a, b, g)
      .add(this.s.set((spread(i, 4) - 0.5) * 0.4, Math.sin(g * Math.PI) * arc, (spread(i, 5) - 0.5) * 0.4));
    const here = at(f);
    this.streak(here, at(Math.min(1, f + 0.05)).sub(here).normalize(), 0.32, i % 2 ? HOT : WHITE, 1);
  }

  private streak(at: THREE.Vector3, dir: THREE.Vector3, length: number, colour: THREE.Color, strength: number): void {
    const i = this.streaks.count;
    if (i >= this.streaks.instanceMatrix.count) return;
    const thick = Math.max(1, strength);
    this.q.setFromUnitVectors(this.east, dir);
    this.streaks.setMatrixAt(i, this.m.compose(at, this.q, this.s.set(length, thick, thick)));
    this.streaks.setColorAt(i, this.c.copy(colour).multiplyScalar(Math.max(0, Math.min(1, strength))));
    this.streaks.count = i + 1;
  }

  private wave(at: THREE.Vector3, radius: number, colour: THREE.Color, strength: number): void {
    const i = this.waves.count;
    if (strength <= 0 || i >= this.waves.instanceMatrix.count) return;
    this.waves.setMatrixAt(i, this.m.compose(at, this.q.identity(), this.s.set(radius, 1, radius)));
    this.waves.setColorAt(i, this.c.copy(colour).multiplyScalar(strength));
    this.waves.count = i + 1;
  }

  private note(at: THREE.Vector3, text: string, symbol: Icon | null, look: 'hurt' | 'held' | 'blind' | 'won'): void {
    const p = this.stage.screen(at);
    if (!p) return;
    const element = document.createElement('div');
    element.className = 'hit-note';
    element.dataset['look'] = look;
    element.style.left = `${p.x}px`;
    element.style.top = `${p.y}px`;
    if (symbol) element.append(icon(symbol));
    if (text) element.append(text.replace('-', '−'));
    element.addEventListener('animationend', () => element.remove());
    this.stage.notes.append(element);
  }
}
