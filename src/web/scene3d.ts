import * as THREE from 'three';
import type { Combat, LastSeen, Move, SeatView, SeenUnit } from '../engine/api.ts';
import { neighbours } from '../scenario/hex.ts';
import type { Hex, Site, SiteId, Terrain, UnitKind } from '../scenario/types.ts';
import { choices, type Choice } from './choices.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Effects } from './effects.ts';
import { icon } from './icons.ts';
import { hexDistance, hexEquals, hexKey, hexToPixel, pixelToHex, sharedHexEdge } from './hex.ts';
import type { CollapseEvent } from './hotseat.ts';
import { siteGeometry, unitGeometry, type ModelledSite } from './models.ts';
import { reachable, type Reach } from './route.ts';
import { smokePicture, surface } from './surface.ts';
import { threats, type Threat } from './threat.ts';

/**
 * The board. It is meant to be light: every tile is one instanced shape, every
 * unit is one merged shape, there are no shadows, and nothing is drawn unless
 * something has changed. Dirt, waves and lit windows come from surface.ts.
 */

export interface SceneCallbacks {
  onHexClick: (hex: Hex) => void;
  onHexHover: (hex: Hex | null) => void;
  /** Name shown on a unit's tag. Defaults to its kind. */
  unitName?: (unit: SeenUnit) => string;
  /** The player clicked something the selected unit can do. */
  onChoice?: (choice: Choice) => void;
}

interface Tile extends Hex {
  terrain: Terrain;
  /** Its slot in the land or the sea mesh. */
  i: number;
  x: number;
  z: number;
  /** Height of the top face. */
  h: number;
  /** Stable random number from 0 to 1, for variety. */
  k: number;
}

interface Prop {
  tile: Tile;
  site?: SiteId;
  x: number;
  z: number;
  w: number;
  h: number;
  turn: number;
}

interface Props {
  mesh: THREE.InstancedMesh;
  list: Prop[];
  /** The ones being drawn now, in slot order. */
  shown: Prop[];
  colour: THREE.Color;
}

interface Piece {
  mesh: THREE.Mesh;
  /** Places still to visit, so a unit follows its route tile by tile. */
  stops: THREE.Vector3[];
  at: Hex;
  seat: SeenUnit['seat'];
  kind: UnitKind;
}

const TINT: Record<Terrain, [string, string]> = {
  plains: ['#6f7154', '#7d7559'],
  city: ['#6a6a68', '#75726c'],
  mountain: ['#62656a', '#6f6e6c'],
  sea: ['#1d3f4a', '#234853'],
};
const BACKDROP = '#0c1316';
/** Ground nobody is watching fades towards this. */
const MIST = new THREE.Color('#2b3135');
const RUIN = new THREE.Color('#2a2322');
const COLOUR = {
  reach: new THREE.Color('#89ede1'),
  selected: new THREE.Color('#ffc65c'),
  goal: new THREE.Color('#fff0b8'),
  later: new THREE.Color('#6d6752'),
  hit: new THREE.Color('#ff6f4e'),
  help: new THREE.Color('#ffd782'),
  danger: new THREE.Color('#ff4a2e'),
  risk: new THREE.Color('#e8964a'),
  range: new THREE.Color('#ffd782'),
  hover: new THREE.Color('#ffffff'),
  lost: new THREE.Color('#d9973f'),
};
/** Trees, peaks and houses are skipped this many tiles beyond what a seat can see. */
const DETAIL_MARGIN = 6;
const STEP_SECONDS = 0.13;
const FOV = 34;

const KIND: Record<UnitKind, string> = {
  titan: 'Titan', flyer: 'Flyer', burrower: 'Burrower', tank: 'Tanks',
  aircraft: 'Flight', ship: 'Warship', carrier: 'Carrier',
};

const wobble = (a: number, b: number) => {
  const s = Math.sin(a * 12.9 + b * 78.2) * 43758.5;
  return s - Math.floor(s);
};

/** A flat marker that can be stamped on many tiles for one draw call. */
class Stamps {
  readonly mesh: THREE.InstancedMesh;
  private readonly matrix = new THREE.Matrix4();

  constructor(geometry: THREE.BufferGeometry, opacity: number, order: number, capacity = 1024) {
    this.mesh = new THREE.InstancedMesh(
      geometry,
      new THREE.MeshBasicMaterial({ transparent: true, opacity, depthWrite: false }),
      capacity,
    );
    this.mesh.count = 0;
    this.mesh.renderOrder = order;
    this.mesh.frustumCulled = false;
    // Create the colour buffer up front so the material is only compiled once.
    this.mesh.setColorAt(0, COLOUR.hover);
  }

  clear(): void {
    this.mesh.count = 0;
  }

  add(tile: Tile, colour: THREE.Color, lift: number): void {
    this.put(this.matrix.makeTranslation(tile.x, tile.h + lift, tile.z), colour);
  }

  put(matrix: THREE.Matrix4, colour: THREE.Color): void {
    const i = this.mesh.count;
    if (i >= this.mesh.instanceMatrix.count) return;
    this.mesh.setMatrixAt(i, matrix);
    this.mesh.setColorAt(i, colour);
    this.mesh.count = i + 1;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

/** Three slanted bars across a tile: ground you would see if you were not under fire. */
const hatching = () => {
  const bars = [-0.5, 0, 0.5].map((x) =>
    new THREE.PlaneGeometry(0.07, x === 0 ? 1.5 : 1.05).rotateX(-Math.PI / 2).rotateY(-Math.PI / 6).translate(x, 0, 0));
  return mergeGeometries(bars)!;
};

const flatRing = (inner: number, outer: number) =>
  new THREE.RingGeometry(inner, outer, 6, 1).rotateX(-Math.PI / 2);

export class WarRoomScene3D {
  private readonly container: HTMLElement;
  private readonly callbacks: SceneCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 220);
  private readonly labelLayer = document.createElement('div');
  /** Everything that belongs to a seat. Hidden whenever nobody's turn is on show. */
  private readonly world = new THREE.Group();
  private readonly land = new THREE.Group();
  private readonly siteGroup = new THREE.Group();
  private readonly pieceGroup = new THREE.Group();
  private readonly ghostGroup = new THREE.Group();
  private readonly wallGroup = new THREE.Group();

  private readonly painted = surface('unit', { vertexColors: true, side: THREE.DoubleSide });
  private readonly ghostly = surface('unit', {
    vertexColors: true, side: THREE.DoubleSide,
    transparent: true, opacity: 0.4, depthWrite: false,
  });
  private readonly wallMaterial = new THREE.MeshBasicMaterial({ color: COLOUR.hit });
  private readonly wallShape = new THREE.BoxGeometry(0.98, 0.34, 0.1).translate(0, 0.17, 0);

  private readonly fills = new Stamps(
    new THREE.CircleGeometry(0.93, 6).rotateX(-Math.PI / 2), 0.2, 3,
  );
  /** One side of a tile, for drawing a line around an area. */
  private readonly hatch = new Stamps(hatching(), 0.3, 2);
  private readonly borders = new Stamps(new THREE.PlaneGeometry(1.04, 0.09).rotateX(-Math.PI / 2), 1, 4);
  private readonly rings = new Stamps(flatRing(0.84, 0.95), 1, 5);
  private readonly routeDots = new Stamps(
    new THREE.CircleGeometry(0.17, 10).rotateX(-Math.PI / 2), 0.95, 6, 64,
  );
  private readonly hoverRing = new Stamps(flatRing(0.86, 0.96), 1, 7, 4);

  private tiles = new Map<string, Tile>();
  private landMesh: THREE.InstancedMesh | null = null;
  private seaMesh: THREE.InstancedMesh | null = null;
  private readonly smoke = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1.7, 3.4).translate(0.2, 1.6, 0),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    72,
  );
  private readonly effects: Effects;
  /** How many reports this seat had when we last looked, so each fight plays once. */
  private heard = 0;
  private suppressed = 0;
  /** Places where this seat has finished part of its mission. Null until the first look. */
  private finished: Set<string> | null = null;
  private fires: Tile[] = [];
  private smokeYaw = 0;
  private readonly haze = new THREE.Fog(BACKDROP, 20, 60);
  private props: Props[] = [];
  private blocks: Props | null = null;
  private readonly siteMeshes = new Map<string, THREE.Mesh>();
  private readonly pieces = new Map<string, Piece>();
  private readonly falling = new Map<SiteId, number>();
  private readonly fallen = new Set<SiteId>();
  private readonly labels = new Map<string, { element: HTMLElement; follow: () => THREE.Vector3 | null }>();

  private landSignature = '';
  private sightSignature = '';
  private lastView: SeatView | null = null;
  private legal: readonly Move[] = [];
  private selected: string | null = null;
  private mode = 'move';
  private reach = new Map<string, Reach>();
  private danger = new Map<string, Threat>();
  private cursor: Hex | null = null;

  private readonly eye = { x: 0, z: 0, distance: 20, yaw: 0, pitch: 0.92 };
  private readonly goal = { ...this.eye };
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private frame = 0;
  private lastTime = 0;
  private drag: { x: number; y: number; moved: number; turn: boolean } | null = null;
  private pointer = { x: NaN, y: NaN };
  private readonly raycaster = new THREE.Raycaster();
  private readonly listeners = new AbortController();

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.labelLayer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
    container.append(this.renderer.domElement, this.labelLayer);

    this.scene.background = new THREE.Color(BACKDROP);
    const sun = new THREE.DirectionalLight('#e9dcc6', 2.5);
    sun.position.set(-3, 2.6, 0.9);
    this.scene.add(sun, new THREE.HemisphereLight('#a9b9c2', '#3a3a3a', 1.35), this.world);
    this.effects = new Effects({
      ground: (h) => {
        const t = this.tiles.get(hexKey(h));
        return t ? new THREE.Vector3(t.x, t.h, t.z) : null;
      },
      piece: (h, kind) => {
        for (const p of this.pieces.values()) if (hexEquals(p.at, h) && p.kind === kind) return p.mesh;
        return null;
      },
      screen: (p) => {
        const v = p.clone().project(this.camera);
        if (v.z >= 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return null;
        return { x: ((v.x + 1) / 2) * this.container.clientWidth, y: ((1 - v.y) / 2) * this.container.clientHeight };
      },
      notes: this.labelLayer,
    }, this.calm);
    this.scene.fog = this.haze;
    this.smoke.material.map = smokePicture();
    this.smoke.count = 0;
    this.smoke.frustumCulled = false;
    this.smoke.renderOrder = 2;
    this.world.visible = false;
    this.world.add(
      this.smoke,
      this.land, this.siteGroup, this.pieceGroup, this.ghostGroup, this.wallGroup,
      this.effects.group,
      this.fills.mesh, this.hatch.mesh, this.borders.mesh, this.rings.mesh, this.routeDots.mesh, this.hoverRing.mesh,
    );
    this.bindPointer();
    this.resize();
  }

  /* ---------- what the rest of the interface calls ---------- */

  renderView(
    view: SeatView | null,
    legalMoves: readonly Move[],
    selectedUnitId: string | null,
    actionMode: string,
    newCollapses: readonly CollapseEvent[] = [],
  ): void {
    if (!view) return this.clearBoard();
    const revealed = this.lastView === null;
    this.lastView = view;
    this.legal = legalMoves;
    this.selected = selectedUnitId;
    this.mode = actionMode;

    const signature = `${view.title}:${view.tiles.length}:${view.tiles.map((t) => t.terrain[0]).join('')}`;
    if (signature !== this.landSignature) {
      this.landSignature = signature;
      this.sightSignature = '';
      this.buildLand(view);
    }
    for (const c of newCollapses)
      if (!this.fallen.has(c.siteId)) {
        this.fallen.add(c.siteId);
        if (!this.calm) this.falling.set(c.siteId, 0);
      }
    this.world.visible = true;
    this.paintSight(view);
    this.placeSites(view);
    const fights = revealed ? [] : view.sightings.slice(this.heard).flatMap((x) => x.combat ?? []);
    this.heard = view.sightings.length;
    this.suppressed = view.units.find((u) => u.kind === 'titan')?.suppression ?? 0;
    const waits = new Map<string, number>();
    for (const f of fights) {
      const wait = this.effects.play(f);
      for (const h of f.hits) if (h.remaining <= 0) waits.set(hexKey(h.at), wait);
    }
    this.placePieces(view, revealed, waits);
    this.reach = actionMode === 'move' ? reachable(view, legalMoves, selectedUnitId) : new Map();
    this.danger = threats(view, selectedUnitId);
    this.offer(actionMode === 'move' ? choices(view, legalMoves, selectedUnitId, this.reach) : []);
    this.markBoard(view);
    this.markCursor();
    if (revealed) {
      const start = view.units.find((u) => u.id === selectedUnitId) ??
        view.units.find((u) => u.seat === view.seat);
      if (start) this.focusHex(start.at, 20, true);
      else this.fitToView(view, true);
    }
    this.invalidate();
  }

  /** Forget everything the last seat could see. */
  clearBoard(): void {
    this.lastView = null;
    this.legal = [];
    this.selected = null;
    this.reach = new Map();
    this.danger = new Map();
    this.cursor = null;
    this.pointer = { x: NaN, y: NaN };
    this.sightSignature = '';
    this.world.visible = false;
    this.pieceGroup.clear();
    this.pieces.clear();
    this.ghostGroup.clear();
    this.wallGroup.clear();
    this.siteGroup.clear();
    this.siteMeshes.clear();
    this.falling.clear();
    this.fallen.clear();
    this.effects.clear();
    this.heard = 0;
    this.suppressed = 0;
    this.finished = null;
    for (const s of [this.fills, this.hatch, this.borders, this.rings, this.routeDots, this.hoverRing]) s.clear();
    for (const { element } of this.labels.values()) element.remove();
    this.labels.clear();
    this.invalidate();
  }

  focusHex(h: Hex, distance?: number, instant = false): void {
    const p = hexToPixel(h, 1);
    if (this.tiles.size > 0) {
      // Near the edge of the map, lean inwards so less of the screen is empty.
      const b = this.bounds(), lean = (to: number) => Math.max(-2, Math.min(2, to * 0.22));
      p.x += lean((b.minX + b.maxX) / 2 - p.x);
      p.y += lean((b.minZ + b.maxZ) / 2 - p.y);
    }
    this.moveEye({ x: p.x, z: p.y, ...(distance === undefined ? {} : { distance }) }, instant);
  }

  focusWorldPoint(x: number, z: number): void {
    this.moveEye({ x, z });
  }

  fitToView(view: SeatView, instant = false): void {
    if (view.tiles.length === 0) return;
    const b = this.bounds();
    const w = b.maxX - b.minX + 3, d = b.maxZ - b.minZ + 3;
    const perUnit = 2 * Math.tan((FOV / 2) * (Math.PI / 180));
    const distance = Math.max(w / this.camera.aspect, d * 0.92) / perUnit;
    this.moveEye({ x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2, distance }, instant);
  }

  /** Move the view, relative to the way the camera faces. */
  pan(right: number, forward: number): void {
    const { yaw, x, z } = this.goal;
    this.moveEye({
      x: x + right * Math.cos(yaw) - forward * Math.sin(yaw),
      z: z - right * Math.sin(yaw) - forward * Math.cos(yaw),
    });
  }

  orbit(radians: number): void {
    this.moveEye({ yaw: this.goal.yaw + radians });
  }

  /** Above 1 moves closer. */
  zoom(factor: number): void {
    this.moveEye({ distance: this.goal.distance / factor });
  }

  /** The same as hovering the mouse there, except that the view follows. */
  setCursor(hex: Hex | null): void {
    this.hover(hex);
    const tile = hex && this.tiles.get(hexKey(hex));
    if (!tile) return;
    this.placeCamera(this.goal);
    this.v.set(tile.x, tile.h, tile.z).project(this.camera);
    if (Math.abs(this.v.x) > 0.62 || Math.abs(this.v.y) > 0.58) this.focusHex(tile);
    this.placeCamera(this.eye);
  }

  getCursor(): Hex | null {
    return this.cursor;
  }

  getCameraTarget(): { x: number; z: number } {
    return { x: this.eye.x, z: this.eye.z };
  }

  getLastView(): SeatView | null {
    return this.lastView;
  }

  /** Cost of the last picture drawn. */
  getStats(): { triangles: number; drawCalls: number } {
    const { triangles, calls } = this.renderer.info.render;
    return { triangles, drawCalls: calls };
  }

  resize(): void {
    const w = this.container.clientWidth || 1280, h = this.container.clientHeight || 800;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    // The order bar covers the bottom, so the middle of the picture sits higher.
    this.camera.setViewOffset(w, h, 0, Math.round(h * 0.05), w, h);
    this.invalidate();
  }

  dispose(): void {
    this.listeners.abort();
    cancelAnimationFrame(this.frame);
    this.clearBoard();
    this.renderer.dispose();
  }

  /* ---------- land ---------- */

  private buildLand(view: SeatView): void {
    for (const o of this.land.children) if (o instanceof THREE.InstancedMesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
      o.dispose();
    }
    this.land.clear();
    this.tiles = new Map();
    this.props = [];

    let ground = 0, water = 0;
    view.tiles.forEach((t) => {
      const { x, y: z } = hexToPixel(t, 1), k = wobble(t.q, t.r);
      const h = t.terrain === 'sea' ? 0.12 : t.terrain === 'mountain' ? 0.62 + k * 0.4 : 0.32 + k * 0.08;
      this.tiles.set(hexKey(t), { q: t.q, r: t.r, terrain: t.terrain, i: t.terrain === 'sea' ? water++ : ground++, x, z, h, k });
    });
    const column = new THREE.CylinderGeometry(0.965, 0.985, 1, 6, 1).rotateY(Math.PI / 6).translate(0, 0.5, 0);
    const lay = (kind: 'land' | 'sea', count: number, shape: THREE.BufferGeometry) => {
      const mesh = new THREE.InstancedMesh(shape, surface(kind), count);
      for (const t of this.tiles.values())
        if ((t.terrain === 'sea') === (kind === 'sea'))
          mesh.setMatrixAt(t.i, this.m.compose(this.v.set(t.x, 0, t.z), this.q.identity(), this.s.set(1, t.h, 1)));
      mesh.computeBoundingSphere();
      this.land.add(mesh);
      return mesh;
    };
    this.landMesh = lay('land', ground, column);
    this.seaMesh = lay('sea', water, column.clone());

    const sites = new Map(view.sites.map((s) => [hexKey(s.at), s]));
    const peaks: Prop[] = [], trees: Prop[] = [], blocks: Prop[] = [], houses: Prop[] = [];
    for (const t of this.tiles.values()) {
      const site = sites.get(hexKey(t));
      if (t.terrain === 'mountain' && !site) {
        peaks.push({ tile: t, x: t.x - 0.2, z: t.z - 0.12, w: 0.62, h: 1.05 + t.k * 0.5, turn: t.k * 6 });
        peaks.push({ tile: t, x: t.x + 0.38, z: t.z + 0.3, w: 0.4, h: 0.6 + t.k * 0.5, turn: t.k * 9 });
      }
      if (t.terrain === 'plains' && !site && t.k > 0.5)
        for (let i = 0; i < 3; i++) {
          const a = t.k * 30 + i * 2.1;
          trees.push({
            tile: t, x: t.x + Math.cos(a) * 0.55, z: t.z + Math.sin(a) * 0.55,
            w: 0.15, h: 0.34 + wobble(a, i) * 0.14, turn: 0,
          });
        }
      if (site?.kind === 'district')
        for (let i = 0; i < 7; i++) {
          const a = i * 1.047 + t.k, r = i === 6 ? 0 : 0.53;
          blocks.push({
            tile: t, site: site.id, x: t.x + Math.cos(a) * r, z: t.z + Math.sin(a) * r,
            w: 0.3, h: 0.3 + wobble(t.k * 9, i) * 0.85 + (i === 6 ? 0.35 : 0), turn: t.k,
          });
        }
      if (site?.kind === 'town')
        for (let i = 0; i < 5; i++) {
          const a = i * 1.257;
          houses.push({
            tile: t, site: site.id, x: t.x + Math.cos(a) * 0.48, z: t.z + Math.sin(a) * 0.48,
            w: 0.25, h: 0.22, turn: a,
          });
        }
    }
    const spike = (sides: number) => new THREE.ConeGeometry(1, 1, sides).translate(0, 0.5, 0);
    const cube = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const add = (shape: THREE.BufferGeometry, list: Prop[], colour: string, kind: 'land' | 'building' = 'land'): Props | null => {
      if (list.length === 0) {
        shape.dispose();
        return null;
      }
      const p = { mesh: new THREE.InstancedMesh(shape, surface(kind), list.length), list, shown: [], colour: new THREE.Color(colour) };
      p.mesh.frustumCulled = false;
      this.land.add(p.mesh);
      this.props.push(p);
      return p;
    };
    add(spike(5), peaks, '#77787a');
    add(spike(4), trees, '#39463a');
    this.blocks = add(cube(), blocks, '#85827c', 'building');
    add(cube(), houses, '#80695a', 'building');
  }

  private paintSight(view: SeatView): void {
    const states = new Map(view.sites.map((s) => [s.id, s.state]));
    const signature =
      view.tiles.map((t) => (t.visible ? 1 : 0)).join('') + view.sites.map((s) => s.state[0]).join('');
    if (signature === this.sightSignature || !this.landMesh || !this.seaMesh) return;
    this.sightSignature = signature;

    const seen = new Set(view.tiles.filter((t) => t.visible).map(hexKey));
    const near = new Set(seen);
    let edge = view.tiles.filter((t) => t.visible) as Hex[];
    for (let i = 0; i < DETAIL_MARGIN; i++) {
      const next: Hex[] = [];
      for (const h of edge)
        for (const n of neighbours(h))
          if (!near.has(hexKey(n)) && this.tiles.has(hexKey(n))) {
            near.add(hexKey(n));
            next.push(n);
          }
      edge = next;
    }
    // A seat always sees the places it has been told to go to.
    for (const step of view.own.steps)
      for (const s of view.sites) if (s.kind !== 'district' && step.targets.includes(s.id)) near.add(hexKey(s.at));

    const wrecked = new Set(view.sites.filter((s) => s.kind === 'district' && s.state === 'destroyed').map((s) => hexKey(s.at)));
    for (const [k, t] of this.tiles) {
      const [a, b] = TINT[t.terrain];
      this.c.set(a).lerp(new THREE.Color(b), t.k);
      if (wrecked.has(k)) this.c.copy(RUIN);
      if (!seen.has(k)) this.c.lerp(MIST, near.has(k) ? 0.62 : 0.8);
      (t.terrain === 'sea' ? this.seaMesh : this.landMesh).setColorAt(t.i, this.c);
    }
    for (const mesh of [this.landMesh, this.seaMesh]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    // Wrecks burn for the rest of the match.
    this.fires = [];
    for (const s of view.sites) {
      const t = s.state === 'destroyed' && this.tiles.get(hexKey(s.at));
      if (!t || !near.has(hexKey(t)) || this.fires.length >= 64) continue;
      this.fires.push(t);
    }
    this.turnSmoke();

    for (const p of this.props) {
      p.shown = p.list.filter((item) => near.has(hexKey(item.tile)));
      p.shown.forEach((item, n) => {
        const k = hexKey(item.tile);
        const gone = item.site !== undefined && states.get(item.site) === 'destroyed';
        this.setProp(p, n, item, gone ? 0 : 1);
        this.c.copy(gone ? RUIN : p.colour);
        if (!seen.has(k)) this.c.lerp(MIST, 0.55);
        p.mesh.setColorAt(n, this.c);
      });
      p.mesh.count = p.shown.length;
      p.mesh.instanceMatrix.needsUpdate = true;
      if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Smoke is flat, so it has to face the camera. */
  private turnSmoke(): void {
    this.smokeYaw = this.eye.yaw;
    this.q.setFromAxisAngle(this.up, this.eye.yaw);
    this.fires.forEach((t, i) =>
      this.smoke.setMatrixAt(i, this.m.compose(this.v.set(t.x, t.h - 0.32, t.z), this.q, this.s.set(t.k > 0.5 ? 1 : -1, 0.85 + t.k * 0.4, 1))));
    this.smoke.count = this.fires.length;
    const titan = [...this.pieces.values()].find((p) => p.kind === 'titan');
    if (titan)
      for (let i = 0; i < this.suppressed * 2; i++) {
        const at = titan.mesh.position, side = (i - (this.suppressed * 2 - 1) / 2) * 0.42;
        // On the side facing the camera, or its own hide would cover them.
        const near = 0.75 - Math.abs(side) * 0.3, sin = Math.sin(this.eye.yaw), cos = Math.cos(this.eye.yaw);
        this.v.set(at.x + cos * side + sin * near, at.y + 1.3 + (i % 2) * 0.4, at.z - sin * side + cos * near);
        this.smoke.setMatrixAt(this.smoke.count++, this.m.compose(this.v, this.q, this.s.set(i % 2 ? 0.8 : -0.8, 0.55, 1)));
      }
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  /** `standing` runs from 1, intact, to 0, rubble. */
  private setProp(p: Props, i: number, item: Prop, standing: number): void {
    const w = item.w * (1 + 0.3 * (1 - standing));
    this.q.setFromAxisAngle(this.up, item.turn);
    this.v.set(item.x, item.tile.h - 0.02, item.z);
    p.mesh.setMatrixAt(i, this.m.compose(this.v, this.q, this.s.set(w, 0.07 + (item.h - 0.07) * standing, w)));
  }

  private placeSites(view: SeatView): void {
    const finished = new Set(view.own.steps.flatMap(({ condition: c, targets, done }) => {
      if (c.type === 'hold') return done ? [c.site] : [];
      if (c.type === 'carry') return done ? [c.to] : [];
      if (!('sites' in c)) return [];
      const all = 'ids' in c.sites ? c.sites.ids : [];
      return all.filter((id) => !targets.includes(id));
    }));
    if (this.finished)
      for (const id of finished) {
        const at = !this.finished.has(id) && view.sites.find((s) => s.id === id)?.at;
        if (at) this.effects.celebrate(at);
      }
    this.finished = finished;
    const next = new Set(view.own.steps.flatMap((s) => (s.active ? s.targets : [])));

    const put = (id: string, kind: ModelledSite, at: Hex, state: Site & { state: string } | null) => {
      const t = this.tiles.get(hexKey(at));
      if (!t) return;
      let mesh = this.siteMeshes.get(id);
      if (!mesh) {
        mesh = new THREE.Mesh(siteGeometry(kind), this.painted);
        this.siteMeshes.set(id, mesh);
        this.siteGroup.add(mesh);
      }
      mesh.position.set(t.x, t.h, t.z);
      mesh.scale.y = state?.state === 'destroyed' ? 0.15 : state?.state === 'used' ? 0.55 : 1;
    };
    for (const s of view.sites) {
      if (s.kind === 'landmark') put(s.id, 'relic', s.at, s);
      else if (s.kind !== 'district' && s.kind !== 'town') put(s.id, s.kind, s.at, s);
      if (s.kind !== 'district') this.label(`site:${s.id}`, s.name, next.has(s.id) ? 'next' : finished.has(s.id) ? 'finished' : 'site', () => this.above(s.at, 0.85));
    }
    const launcher = this.siteMeshes.get('launcher');
    if (view.launcher) {
      put('launcher', 'launcher', view.launcher.at, null);
      const { at } = view.launcher;
      this.label('site:launcher', `Launcher fires after round ${view.launcher.firesAfterRound}`, 'danger', () => this.above(at, 1.9));
    } else if (launcher) {
      this.siteGroup.remove(launcher);
      this.siteMeshes.delete('launcher');
      this.unlabel('site:launcher');
    }
  }

  /* ---------- units ---------- */

  private placePieces(view: SeatView, revealed: boolean, waits: ReadonlyMap<string, number>): void {
    const live = new Set<string>();
    const ready = new Set(this.legal.flatMap((m) => ('unit' in m && m.unit ? [m.unit] : [])));
    for (const u of view.units) {
      const tile = this.tiles.get(hexKey(u.at));
      if (!tile) continue;
      live.add(u.id);
      const spot = this.spot(view, u, tile);
      let piece = this.pieces.get(u.id);
      if (!piece) {
        const mesh = new THREE.Mesh(unitGeometry(u.kind, u.strength), this.painted);
        mesh.position.copy(spot);
        mesh.rotation.y = u.seat === 'titan' ? -0.5 : 0.4;
        piece = { mesh, stops: [], at: u.at, seat: u.seat, kind: u.kind };
        this.pieces.set(u.id, piece);
        this.pieceGroup.add(mesh);
      } else {
        piece.mesh.geometry = unitGeometry(u.kind, u.strength);
        piece.at = u.at;
        const last = piece.stops.at(-1) ?? piece.mesh.position;
        if (last.distanceToSquared(spot) > 1e-4) piece.stops.push(spot);
        if (this.calm || revealed) {
          piece.mesh.position.copy(spot);
          piece.stops = [];
        }
      }
      piece.mesh.scale.setScalar(u.aboard ? 0.45 : 1);
      this.tagUnit(view, u, piece, ready.has(u.id));
    }
    for (const [id, piece] of this.pieces)
      if (!live.has(id)) {
        const wait = waits.get(hexKey(piece.at));
        if (wait === undefined) this.pieceGroup.remove(piece.mesh);
        else this.effects.bringDown(piece.mesh, wait, () => this.pieceGroup.remove(piece.mesh));
        this.pieces.delete(id);
        this.unlabel(`unit:${id}`);
      }
    this.placeGhosts(view.lastSeen, view.round);
    this.turnSmoke();
  }

  /** Units that share a tile stand around its edge. */
  private spot(view: SeatView, u: SeenUnit, t: Tile): THREE.Vector3 {
    const ship = u.aboard && view.units.find((o) => o.id === u.aboard);
    if (ship) {
      // Parked along the deck.
      const parked = view.units.filter((o) => o.aboard === u.aboard), i = parked.findIndex((o) => o.id === u.id);
      return new THREE.Vector3(t.x - 0.45 + (i * 0.8) / Math.max(1, parked.length - 1 || 1), t.h - 0.18, t.z - 0.05);
    }
    const here = view.units.filter((o) => hexEquals(o.at, u.at) && !o.aboard);
    const at = new THREE.Vector3(t.x, t.h - (u.stance === 'tunnel' ? 0.45 : 0), t.z);
    if (u.kind === 'flyer' && u.stance === 'landed') at.y -= 1;
    if (here.length > 1) {
      const a = (here.findIndex((o) => o.id === u.id) / here.length) * Math.PI * 2;
      at.x += Math.cos(a) * 0.45;
      at.z += Math.sin(a) * 0.45;
    }
    return at;
  }

  private tagUnit(view: SeatView, u: SeenUnit, piece: Piece, ready: boolean): void {
    const own = u.seat === view.seat, chosen = u.id === this.selected;
    const words: string[] = [];
    if (chosen || !own) words.push(this.callbacks.unitName?.(u) ?? KIND[u.kind]);
    if (own && u.kind === 'carrier') {
      const wings = view.units.filter((o) => o.aboard === u.id).length;
      words.push(wings === 0 ? 'Empty deck' : wings === 1 ? '1 wing aboard' : `${wings} wings aboard`);
    }
    if (own && view.own.markedUnit === u.id) words.push('Research');
    else if (u.sortie === 'returning') words.push('Fly home');
    else if (u.sortie === 'refuel') words.push('Refuelling');
    // A parked flight is counted on its carrier's tag, so it needs no tag of its own.
    if (u.aboard && !chosen) return this.unlabel(`unit:${u.id}`);
    const height = u.kind === 'titan' ? 3.3 : u.kind === 'flyer' ? 1.9 : u.kind === 'aircraft' && !u.aboard ? 1.35 : 0.75;
    this.label(
      `unit:${u.id}`, words.join(' · '),
      chosen ? 'chosen' : u.seat === 'titan' ? 'danger' : own && !ready ? 'spent' : 'unit',
      () => this.v.copy(piece.mesh.position).setY(piece.mesh.position.y + height),
      u.strength !== undefined ? { now: u.strength, max: 5 }
        : u.health !== undefined && u.maxHealth ? { now: u.health, max: u.maxHealth } : undefined,
      u.kind === 'titan' ? (u.sightLost ?? this.suppressed) : 0,
    );
  }

  private placeGhosts(list: readonly LastSeen[], round: number): void {
    this.ghostGroup.clear();
    for (const id of [...this.labels.keys()]) if (id.startsWith('ghost:')) this.unlabel(id);
    list.forEach((g, i) => {
      const t = this.tiles.get(hexKey(g.at));
      if (!t) return;
      const mesh = new THREE.Mesh(unitGeometry(g.kind), this.ghostly);
      mesh.position.set(t.x, t.h, t.z);
      if (g.previous) {
        const p = hexToPixel(g.previous, 1);
        mesh.rotation.y = Math.atan2(-(t.z - p.y), t.x - p.x);
      }
      this.ghostGroup.add(mesh);
      const ago = round - g.round;
      this.label(
        `ghost:${i}`, `${KIND[g.kind]}, ${ago === 0 ? 'seen this round' : ago === 1 ? 'seen last round' : `seen ${ago} rounds ago`}`,
        'spent', () => this.above(g.at, g.kind === 'titan' ? 3.3 : 1.3),
      );
    });
  }

  /* ---------- markers ---------- */

  private markBoard(view: SeatView): void {
    for (const s of [this.fills, this.hatch, this.borders, this.rings]) s.clear();
    this.showLostSight(view);
    this.wallGroup.clear();
    const tile = (h: Hex) => this.tiles.get(hexKey(h));
    const ring = (h: Hex, colour: THREE.Color) => {
      const t = tile(h);
      if (t) this.rings.add(t, colour, 0.03);
    };
    const own = view.units.find((u) => u.id === this.selected);
    if (own?.kind === 'carrier' && own.seat === view.seat)
      // How far its flights can go.
      this.outline(new Set(view.tiles.filter((t) => hexDistance(t, own.at) <= 6).map(hexKey)), COLOUR.range);
    for (const [k, r] of this.reach) {
      const t = tile(r.hex), danger = this.danger.get(k);
      if (t) this.fills.add(t, danger === 'now' ? COLOUR.danger : danger ? COLOUR.risk : COLOUR.reach, 0.012);
    }
    if (this.reach.size > 0) this.outline(new Set([...this.reach.keys(), ...(own ? [hexKey(own.at)] : [])]), COLOUR.reach);
    const at = new Map(view.sites.map((s) => [s.id, s.at]));
    for (const step of view.own.steps)
      if (!step.done)
        for (const id of step.targets) {
          const h = at.get(id);
          if (h) ring(h, step.active ? COLOUR.goal : COLOUR.later);
        }
    for (const { hex, colour } of this.targets(view, at)) {
      const t = tile(hex);
      if (t) this.fills.add(t, colour, 0.014);
      ring(hex, colour);
    }
    if (own) ring(own.at, COLOUR.selected);

    for (const b of view.barrages) {
      const side = sharedHexEdge(b.from, b.to, 1), t = tile(b.to), f = tile(b.from);
      if (!side) continue;
      const [p, q] = side, wall = new THREE.Mesh(this.wallShape, this.wallMaterial);
      wall.position.set((p.x + q.x) / 2, Math.max(t?.h ?? 0.3, f?.h ?? 0.3) - 0.05, (p.y + q.y) / 2);
      wall.rotation.y = -Math.atan2(q.y - p.y, q.x - p.x);
      this.wallGroup.add(wall);
    }
  }

  /** Under fire the Titan sees less. Mark what it is missing, out to where its sight should reach. */
  private showLostSight(view: SeatView): void {
    const titan = view.units.find((u) => u.kind === 'titan');
    if (view.seat !== 'titan' || !titan?.sightLost) return;
    const reach = (view.publicLevers.titanSight ?? 0) + titan.sightLost;
    const normal = view.tiles.filter((t) => hexDistance(t, titan.at) <= reach);
    for (const h of normal) {
      const t = !h.visible && this.tiles.get(hexKey(h));
      if (t) this.hatch.add(t, COLOUR.lost, 0.016);
    }
    this.outline(new Set(normal.map(hexKey)), COLOUR.lost, 0.45);
  }

  /** One line around a whole area. A shorter `dash` breaks it up. */
  private outline(area: ReadonlySet<string>, colour: THREE.Color, dash = 0.93): void {
    for (const k of area) {
      const t = this.tiles.get(k);
      if (!t) continue;
      for (const n of neighbours(t)) {
        if (area.has(hexKey(n))) continue;
        const side = sharedHexEdge(t, n, 1);
        if (!side) continue;
        const [p, q] = side;
        this.q.setFromAxisAngle(this.up, -Math.atan2(q.y - p.y, q.x - p.x));
        // Sit just inside the edge, on top of this tile.
        const x = t.x + ((p.x + q.x) / 2 - t.x) * 0.93, z = t.z + ((p.y + q.y) / 2 - t.z) * 0.93;
        this.borders.put(this.m.compose(this.v.set(x, t.h + 0.02, z), this.q, this.s.set(dash, 1, 1)), colour);
      }
    }
  }

  /** Tiles where a click would do something other than move. */
  private targets(view: SeatView, sites: Map<string, Hex>): Array<{ hex: Hex; colour: THREE.Color }> {
    const out: Array<{ hex: Hex; colour: THREE.Color }> = [];
    const add = (hex: Hex | undefined, colour: THREE.Color) => {
      if (hex) out.push({ hex, colour });
    };
    const unitAt = (id: string) => view.units.find((u) => u.id === id)?.at;
    const { mode, selected } = this;
    for (const m of this.legal) {
      if (m.type === 'attack' && (mode === 'attack' || mode === 'move') && m.unit === selected)
        add(unitAt(m.target), COLOUR.hit);
      else if (m.type === 'barrage' && mode === 'barrage' && (!m.unit || !selected || m.unit === selected))
        add(m.to, COLOUR.hit);
      else if (m.type === 'transfer' && mode === 'transfer' && m.unit === selected) add(m.to, COLOUR.help);
      else if (m.type === 'useBonus' && mode === m.bonus) add(m.at, COLOUR.help);
      else if (m.type === 'mark' && mode === 'mark') add(unitAt(m.unit), COLOUR.help);
      else if (m.type !== mode || !('unit' in m) || m.unit !== selected) continue;
      else if (m.type === 'breath') for (const h of m.tiles) add(h, COLOUR.hit);
      else if (m.type === 'attackSite') add(sites.get(m.site), COLOUR.hit);
      else if (m.type === 'merge') add(unitAt(m.target), COLOUR.help);
      else if (m.type === 'interact' || m.type === 'pickUp' || m.type === 'drop') add(sites.get(m.site), COLOUR.help);
    }
    return out;
  }

  private markCursor(): void {
    this.routeDots.clear();
    this.hoverRing.clear();
    const tile = this.cursor && this.tiles.get(hexKey(this.cursor));
    if (!tile || !this.lastView) return this.unlabel('cost');
    this.hoverRing.add(tile, COLOUR.hover, 0.04);
    const route = this.reach.get(hexKey(tile));
    const occupied = this.lastView.units.some((u) => hexEquals(u.at, tile));
    if (!route || occupied) return this.unlabel('cost');
    for (const h of route.path) {
      const t = this.tiles.get(hexKey(h));
      if (t) this.routeDots.add(t, COLOUR.selected, 0.05);
    }
    // Just the price, inside the last dot. The tile's colour already says whether it is dangerous.
    this.label('cost', String(route.cost), 'cost', () => this.above(tile, 0.05));
  }

  private hover(hex: Hex | null): void {
    const next = hex && this.lastView && this.tiles.has(hexKey(hex)) ? { q: hex.q, r: hex.r } : null;
    if (next === this.cursor || (next && this.cursor && hexEquals(next, this.cursor))) return;
    this.cursor = next;
    this.markCursor();
    this.invalidate();
    this.callbacks.onHexHover(next);
  }

  /* ---------- labels ---------- */

  private above(h: Hex, by: number): THREE.Vector3 | null {
    const t = this.tiles.get(hexKey(h));
    return t ? this.v.set(t.x, t.h + by, t.z) : null;
  }

  private label(
    id: string, text: string, look: 'site' | 'next' | 'finished' | 'unit' | 'chosen' | 'spent' | 'danger' | 'cost',
    follow: () => THREE.Vector3 | null, bar?: { now: number; max: number }, blinded = 0,
  ): void {
    let entry = this.labels.get(id);
    if (!entry) {
      const element = document.createElement('span');
      this.labelLayer.append(element);
      this.labels.set(id, (entry = { element, follow }));
    }
    entry.follow = follow;
    const { element } = entry;
    const content = `${look}|${text}|${bar ? `${bar.now}/${bar.max}` : ''}|${blinded}`;
    if (element.dataset['content'] === content) return;
    element.dataset['content'] = content;
    element.textContent = text;
    const [ink, paper, edge, layer] = {
      site: ['#d5d5c8', 'transparent', 'transparent', 1],
      next: ['#ffd98f', 'transparent', 'transparent', 2],
      finished: ['#9fd39a', 'transparent', 'transparent', 2],
      unit: ['#e9ebe6', '#10181ce0', '#ffffff2e', 3],
      spent: ['#98a3a4', '#10181cb0', 'transparent', 2],
      danger: ['#ffd9cc', '#3a1611ec', '#d9583c', 4],
      chosen: ['#ffd98f', '#10181cf0', '#ffc65c', 5],
      cost: ['#1c1710', '#ffc65c', 'transparent', 5],
    }[look] as [string, string, string, number];
    element.style.cssText =
      `position:absolute;left:0;top:0;white-space:nowrap;font:600 12px/1.3 system-ui,sans-serif;` +
      `padding:2px 7px;border-radius:3px;color:${ink};background:${paper};border:1px solid ${edge};z-index:${layer}` +
      (['site', 'next', 'finished'].includes(look) ? ';display:flex;align-items:center;gap:4px;text-shadow:0 1px 3px #000,0 0 2px #000' : '') +
      (look === 'cost' ? ';min-width:22px;height:22px;box-sizing:border-box;padding:2px 0;border-radius:11px;text-align:center' : '');
    if (look === 'next' || look === 'finished') {
      const mark = icon(look === 'next' ? 'use' : 'done');
      mark.style.cssText = 'width:15px;height:15px;filter:drop-shadow(0 1px 2px #000)';
      element.prepend(mark);
    }
    if (blinded > 0) {
      // Under fire: how much sight it has lost.
      const lost = document.createElement('span');
      lost.className = 'blinded';
      lost.append(icon('scout'), `−${blinded}`);
      element.append(lost);
    }
    if (!bar) return;
    // A bar reads as health. A bare number looked like a head count.
    const strip = document.createElement('span'), parts = bar.max <= 5 ? bar.max : 1, share = bar.now / bar.max;
    strip.title = `${bar.now} of ${bar.max}`;
    strip.style.cssText = `display:flex;gap:2px;margin:2px 0 1px;min-width:${parts > 1 ? 44 : 74}px`;
    const full = share >= 0.7 ? '#8fb58a' : share >= 0.35 ? '#d9a548' : '#e0553a';
    for (let i = 0; i < parts; i++) {
      const part = document.createElement('i'), fill = parts > 1 ? (i < bar.now ? 100 : 0) : Math.round(share * 100);
      part.style.cssText =
        `flex:1;height:4px;border-radius:1px;background:linear-gradient(90deg,${full} ${fill}%,#ffffff22 ${fill}%)`;
      strip.append(part);
    }
    element.append(strip);
  }

  /** Write what the selected unit can do on the map, where it would happen. */
  private offer(list: readonly Choice[]): void {
    for (const id of [...this.labels.keys()]) if (id.startsWith('choice:')) this.unlabel(id);
    const groups = new Map<string, Choice[]>();
    for (const c of list) groups.set(hexKey(c.at), [...(groups.get(hexKey(c.at)) ?? []), c]);
    for (const [k, group] of groups) {
      const element = document.createElement('div');
      element.className = 'map-orders';
      for (const choice of group) {
        const button = document.createElement('button');
        button.type = 'button';
        // The keyboard has its own keys for these, and Tab must stay free to change units.
        button.tabIndex = -1;
        // Two enemies on one tile need telling apart.
        const m = choice.move, twin = group.filter((c) => c.text === choice.text).length > 1;
        const target = twin && m && 'target' in m ? this.lastView?.units.find((u) => u.id === m.target) : undefined;
        const who = target && (this.callbacks.unitName?.(target) ?? KIND[target.kind]);
        button.dataset['choice'] = choice.text;
        button.dataset['look'] = choice.look;
        button.setAttribute('aria-label', who ? `${choice.text} ${who}` : choice.text);
        const name = document.createElement('span');
        name.textContent = `${who ? `${choice.text} ${who}` : choice.text}${choice.key ? `  ${choice.key}` : ''}`;
        button.append(icon(choice.icon), name);
        button.addEventListener('mousedown', (e) => e.preventDefault());
        button.addEventListener('click', () => this.callbacks.onChoice?.(choice));
        element.append(button);
      }
      this.labelLayer.append(element);
      const [first] = group;
      this.labels.set(`choice:${k}`, { element, follow: () => this.above(first!.at, 0.1) });
    }
  }

  private unlabel(id: string): void {
    this.labels.get(id)?.element.remove();
    this.labels.delete(id);
  }

  private placeLabels(): void {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    // Place names crowd the picture from high up, so only units keep their tags.
    const names = this.eye.distance < 34;
    // Keep the Titan's sight marker and HP clear of nearby flight tags.
    // Project in pixels, avoiding any layout reads during camera motion.
    const titan = this.lastView?.units.find((u) => u.kind === 'titan');
    const tag = titan && this.labels.get('unit:' + titan.id);
    const point = tag?.follow()?.project(this.camera);
    const tx = point ? ((point.x + 1) / 2) * w : 0;
    const ty = point ? ((1 - point.y) / 2) * h : 0;
    let lift = 0;
    for (const [id, { element, follow }] of this.labels) {
      const at = id.startsWith('site:') && !names ? null : follow();
      if (at) at.project(this.camera);
      const on = at !== null && at.z < 1 && Math.abs(at.x) < 1.05 && Math.abs(at.y) < 1.05;
      element.style.visibility = on ? 'visible' : 'hidden';
      if (!on || element === tag?.element) continue;
      const x = ((at.x + 1) / 2) * w, y = ((1 - at.y) / 2) * h;
      if (tag && id.startsWith('unit:') && Math.abs(x - tx) < 120 && Math.abs(y - ty) < 35)
        lift = Math.max(lift, ty - y + 36);
      const shift = id.startsWith('choice:') ? '4px' : id === 'cost' ? '-50%' : '-100%';
      element.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,${shift})`;
    }
    if (tag)
      tag.element.style.transform = `translate(${tx.toFixed(1)}px,${(ty - lift).toFixed(1)}px) translate(-50%,-100%)`;
  }

  /* ---------- camera ---------- */

  private bounds(): { minX: number; maxX: number; minZ: number; maxZ: number } {
    const b = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    for (const t of this.tiles.values()) {
      b.minX = Math.min(b.minX, t.x);
      b.maxX = Math.max(b.maxX, t.x);
      b.minZ = Math.min(b.minZ, t.z);
      b.maxZ = Math.max(b.maxZ, t.z);
    }
    return b;
  }

  private moveEye(to: Partial<typeof this.eye>, instant = false): void {
    Object.assign(this.goal, to);
    const g = this.goal;
    if (this.tiles.size > 0) {
      const b = this.bounds();
      g.x = Math.min(b.maxX, Math.max(b.minX, g.x));
      g.z = Math.min(b.maxZ, Math.max(b.minZ, g.z));
    }
    g.distance = Math.min(95, Math.max(8, g.distance));
    g.pitch = Math.min(1.45, Math.max(0.45, g.pitch));
    if (instant || this.calm) Object.assign(this.eye, g);
    this.invalidate();
  }

  private placeCamera(from: typeof this.eye): void {
    const flat = Math.cos(from.pitch) * from.distance;
    this.camera.position.set(
      from.x + Math.sin(from.yaw) * flat,
      Math.sin(from.pitch) * from.distance,
      from.z + Math.cos(from.yaw) * flat,
    );
    this.camera.lookAt(from.x, 0.4, from.z);
    this.camera.updateMatrixWorld();
  }

  /* ---------- pointer ---------- */

  private bindPointer(): void {
    const dom = this.renderer.domElement, { signal } = this.listeners;
    dom.style.display = 'block';
    dom.style.touchAction = 'none';
    dom.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    dom.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, y: e.clientY, moved: 0, turn: e.button === 2 || e.shiftKey };
      dom.setPointerCapture(e.pointerId);
    }, { signal });
    dom.addEventListener('pointermove', (e) => {
      if (!this.drag) {
        // Browsers send a move when the page changes under a still mouse. That
        // must not take the cursor back from the keyboard.
        if (e.clientX === this.pointer.x && e.clientY === this.pointer.y) return;
        this.pointer = { x: e.clientX, y: e.clientY };
        this.hover(this.pick(e.clientX, e.clientY));
        return;
      }
      const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
      this.drag.x = e.clientX;
      this.drag.y = e.clientY;
      this.drag.moved += Math.abs(dx) + Math.abs(dy);
      if (this.drag.moved < 5) return;
      if (this.drag.turn) {
        this.moveEye({ yaw: this.goal.yaw - dx * 0.006, pitch: this.goal.pitch + dy * 0.005 }, true);
        return;
      }
      const k = (2 * Math.tan((FOV / 2) * (Math.PI / 180)) * this.eye.distance) / this.container.clientHeight;
      this.pan(-dx * k, (dy * k) / Math.sin(this.eye.pitch));
      Object.assign(this.eye, this.goal);
    }, { signal });
    const release = (e: PointerEvent) => {
      const d = this.drag;
      this.drag = null;
      if (!d || d.turn || d.moved >= 5 || e.type === 'pointercancel') return;
      const hit = this.pick(e.clientX, e.clientY);
      this.hover(hit);
      if (hit && this.lastView) this.callbacks.onHexClick(hit);
    };
    dom.addEventListener('pointerup', release, { signal });
    dom.addEventListener('pointercancel', release, { signal });
    dom.addEventListener('pointerleave', () => { if (!this.drag) this.hover(null); }, { signal });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004));
    }, { passive: false, signal });
    window.addEventListener('resize', () => this.resize(), { signal });
  }

  private pick(clientX: number, clientY: number): Hex | null {
    if (!this.lastView) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.placeCamera(this.eye);
    this.raycaster.setFromCamera(
      new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, 1 - ((clientY - r.top) / r.height) * 2),
      this.camera,
    );
    const { origin, direction } = this.raycaster.ray;
    // Step down through the possible tile heights and stop at the first tile
    // tall enough to be hit. Far cheaper than testing every tile's triangles.
    let ground: Tile | null = null, reachAt = Infinity;
    if (direction.y < -1e-3)
      for (let y = 1.04; y > 0.1 && !ground; y -= 0.04) {
        const d = (y - origin.y) / direction.y;
        const t = this.tiles.get(hexKey(pixelToHex({ x: origin.x + direction.x * d, y: origin.z + direction.z * d }, 1)));
        if (t && t.h >= y - 0.04) {
          ground = t;
          reachAt = d;
        }
      }
    const hit = this.raycaster.intersectObjects(this.pieceGroup.children, false)[0];
    if (hit && hit.distance < reachAt + 0.3)
      for (const p of this.pieces.values()) if (p.mesh === hit.object) return p.at;
    return ground;
  }

  /* ---------- drawing, only when needed ---------- */

  private invalidate(): void {
    if (!this.frame) this.frame = requestAnimationFrame(this.paint);
  }

  private readonly paint = (now: number): void => {
    this.frame = 0;
    // After a rest the clock restarts, so the first step is never a jump.
    const dt = now - this.lastTime > 100 ? 1 / 60 : (now - this.lastTime) / 1000;
    this.lastTime = now;
    let busy = false;

    const pull = 1 - Math.exp(-12 * dt);
    for (const k of ['x', 'z', 'distance', 'yaw', 'pitch'] as const) {
      const gap = this.goal[k] - this.eye[k];
      if (Math.abs(gap) < 0.002) this.eye[k] = this.goal[k];
      else {
        this.eye[k] += gap * pull;
        busy = true;
      }
    }
    for (const p of this.pieces.values()) {
      const to = p.stops[0];
      if (!to) continue;
      busy = true;
      const at = p.mesh.position, gap = at.distanceTo(to);
      // A long queue plays faster, so the board never lags far behind the game.
      const step = (1.75 / STEP_SECONDS) * dt * Math.max(1, p.stops.length / 3, gap / 3);
      if (Math.hypot(to.x - at.x, to.z - at.z) > 0.2) p.mesh.rotation.y = Math.atan2(-(to.z - at.z), to.x - at.x);
      if (gap <= step) {
        at.copy(to);
        p.stops.shift();
      } else at.lerp(to, step / gap);
    }
    if (this.falling.size > 0 && this.blocks) {
      busy = true;
      this.collapse(dt);
    }

    this.placeCamera(this.eye);
    if (this.smoke.count > 0 && (this.smokeYaw !== this.eye.yaw || this.suppressed > 0)) this.turnSmoke();
    // Haze follows the zoom, so the overview stays readable.
    this.haze.near = this.eye.distance * 0.95;
    this.haze.far = this.eye.distance * 2.6;
    if (this.effects.step(dt)) busy = true;
    this.effects.displace(1);
    this.renderer.render(this.scene, this.camera);
    this.effects.displace(-1);
    this.placeLabels();
    if (busy) this.invalidate();
  };

  private collapse(dt: number): void {
    const p = this.blocks!;
    for (const [id, t] of this.falling) this.falling.set(id, t + dt / 0.6);
    p.shown.forEach((item, i) => {
      const t = item.site === undefined ? undefined : this.falling.get(item.site);
      if (t !== undefined) this.setProp(p, i, item, Math.max(0, 1 - t * t));
    });
    p.mesh.instanceMatrix.needsUpdate = true;
    for (const [id, t] of this.falling) if (t >= 1) this.falling.delete(id);
  }
}
