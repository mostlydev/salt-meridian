import type { Move, SeatView } from '../engine/api.ts';
import type { Hex } from '../scenario/types.ts';
import { hexKey } from './hex.ts';
import { reachable } from './route.ts';
import type { ActionMode, HotSeatPhase } from './hotseat.ts';

export type ArrowDir = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';

export type KeyIntent =
  | { type: 'reveal' }
  | { type: 'endTurn' }
  | { type: 'confirm' }
  | { type: 'escape' }
  | { type: 'toggleHelp' }
  | { type: 'toggleMute' }
  | { type: 'toggleMusic' }
  | { type: 'nextUnit'; reverse: boolean }
  | { type: 'cycleTarget'; delta: 1 | -1 }
  | { type: 'stepCursor'; dir: ArrowDir }
  | { type: 'pan'; right: number; forward: number }
  | { type: 'orbit'; radians: number }
  | { type: 'zoom'; factor: number }
  | { type: 'focusUnit' }
  | { type: 'fitMap' }
  | { type: 'setMode'; mode: ActionMode }
  | { type: 'instantMark' }
  | { type: 'instantStance' };

export interface KeyEventLike {
  key: string;
  code?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
}

/** Ignore shortcuts while the user is typing in a visible input, select, textarea, or contenteditable. */
export function isTypingElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  };
  if (typeof el.closest === 'function' && el.closest('.hidden')) return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Ensures Space on the hot-seat curtain only reveals after ALL keys from the
 * prior turn have been released, and never on key-repeat.
 */
export class RevealKeyGuard {
  private held = new Set<string>();
  private armed = true;

  enterCurtain(): void {
    this.armed = this.held.size === 0;
  }

  onKeyDown(key: string): void {
    this.held.add(key);
  }

  onKeyUp(key: string): void {
    this.held.delete(key);
    if (this.held.size === 0) {
      this.armed = true;
    }
  }

  reset(): void {
    this.held.clear();
    this.armed = true;
  }

  canReveal(ev: KeyEventLike): boolean {
    if (ev.repeat) return false;
    return this.armed;
  }
}

/** Map a keyboard event in a given hot-seat phase to a high-level intent. */
export function mapKeyToIntent(ev: KeyEventLike, phase: HotSeatPhase): KeyIntent | null {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;

  const key = ev.key;
  if (key === '?' || (key === '/' && ev.shiftKey)) {
    return { type: 'toggleHelp' };
  }
  if (key === 'Escape') {
    return { type: 'escape' };
  }
  const lower = key.toLowerCase();
  if (lower === 'u') return { type: 'toggleMute' };
  if (lower === 'n') return { type: 'toggleMusic' };

  if (phase === 'curtain') {
    if (key === ' ' || ev.code === 'Space') {
      return { type: 'reveal' };
    }
    return null;
  }

  if (phase !== 'turn') return null;

  if (key === 'Enter') {
    return ev.shiftKey ? { type: 'endTurn' } : { type: 'confirm' };
  }
  if (key === 'Tab') {
    return { type: 'nextUnit', reverse: Boolean(ev.shiftKey) };
  }
  if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
    return { type: 'stepCursor', dir: key };
  }
  if (key === '.' || key === ']') return { type: 'cycleTarget', delta: 1 };
  if (key === ',' || key === '[') return { type: 'cycleTarget', delta: -1 };

  if (lower === 'w') return { type: 'pan', right: 0, forward: 2.2 };
  if (lower === 's') return { type: 'pan', right: 0, forward: -2.2 };
  if (lower === 'a') return { type: 'pan', right: -2.2, forward: 0 };
  if (lower === 'd') return { type: 'pan', right: 2.2, forward: 0 };
  if (lower === 'q') return { type: 'orbit', radians: -0.25 };
  if (lower === 'e') return { type: 'orbit', radians: 0.25 };
  if (key === '+' || key === '=') return { type: 'zoom', factor: 0.85 };
  if (key === '-' || key === '_') return { type: 'zoom', factor: 1.18 };
  if (lower === 'f') return { type: 'focusUnit' };
  if (lower === 'o') return { type: 'fitMap' };

  if (key === '1') return { type: 'setMode', mode: 'move' };
  if (key === '2') return { type: 'setMode', mode: 'attack' };
  if (key === '3') return { type: 'setMode', mode: 'breath' };
  if (key === '4') return { type: 'setMode', mode: 'interact' };
  if (key === '5') return { type: 'setMode', mode: 'attackSite' };
  if (key === '6') return { type: 'setMode', mode: 'pickUp' };
  if (key === '7') return { type: 'setMode', mode: 'drop' };
  if (lower === 'b') return { type: 'setMode', mode: 'barrage' };
  if (lower === 'g') return { type: 'setMode', mode: 'merge' };
  if (lower === 't') return { type: 'setMode', mode: 'transfer' };
  if (lower === 'v') return { type: 'setMode', mode: 'scout' };
  if (lower === 'c') return { type: 'setMode', mode: 'target' };
  if (lower === 'm') return { type: 'instantMark' };
  if (lower === 'x') return { type: 'instantStance' };

  return null;
}

/**
 * Step a tile cursor across flat-top axial hexes using Arrow keys,
 * staying inside the map's valid tile set.
 */
export function stepHexCursor(from: Hex, dir: ArrowDir, validKeys: ReadonlySet<string>): Hex {
  const candidates: Record<ArrowDir, readonly Hex[]> = {
    ArrowUp: [
      { q: from.q, r: from.r - 1 },
      { q: from.q + 1, r: from.r - 1 },
    ],
    ArrowDown: [
      { q: from.q, r: from.r + 1 },
      { q: from.q - 1, r: from.r + 1 },
    ],
    ArrowRight: [
      { q: from.q + 1, r: from.r },
      { q: from.q + 1, r: from.r - 1 },
    ],
    ArrowLeft: [
      { q: from.q - 1, r: from.r },
      { q: from.q - 1, r: from.r + 1 },
    ],
  };
  for (const c of candidates[dir]) {
    if (validKeys.has(hexKey(c))) return c;
  }
  return from;
}

/** Ordered unique target hexes for cycling with `.` / `,` in the current action mode. */
export function targetHexesForMode(
  moves: readonly Move[],
  view: SeatView,
  actionMode: ActionMode,
  selectedUnitId: string | null,
): Hex[] {
  const seen = new Set<string>();
  const out: Hex[] = [];
  const push = (h: Hex | undefined) => {
    if (!h) return;
    const k = hexKey(h);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(h);
    }
  };

  if (actionMode === 'move') {
    // Prioritize attackable enemies and objective sites first, then keep immediate
    // legal neighbor moves available so keyboard play always has a reachable step.
    for (const m of moves) {
      if (m.type === 'attack' && (!selectedUnitId || m.unit === selectedUnitId)) {
        push(view.units.find((u) => u.id === m.target)?.at);
      }
    }
    // Enter on a friendly unit selects it. Only cycle through destinations
    // that actually move this unit, including landings on a friendly deck.
    const aircraft = view.units.some((u) => u.id === selectedUnitId && u.kind === 'aircraft');
    const canMoveTo = (at: Hex) => {
      const here = view.units.filter((u) => u.seat === view.seat && hexKey(u.at) === hexKey(at));
      return !here.length || (aircraft && here.some((u) => u.kind === 'carrier'));
    };
    const siteById = new Map(view.sites.map((s) => [s.id, s]));
    const inReach = reachable(view, moves, selectedUnitId);
    for (const step of view.own.steps) {
      if (!step.active || step.done) continue;
      for (const sid of step.targets) {
        const at = siteById.get(sid)?.at;
        if (at && inReach.has(hexKey(at)) && canMoveTo(at)) push(at);
      }
    }
    for (const m of moves) {
      if (m.type === 'move' && (!selectedUnitId || m.unit === selectedUnitId)) {
        const at = m.path.at(-1);
        if (at && canMoveTo(at)) push(at);
      }
    }
    if (!out.length) {
      // A crowded launch point can still have an empty tile further out.
      for (const { hex } of inReach.values()) if (canMoveTo(hex)) push(hex);
    }
    return out;
  }

  for (const m of moves) {
    if (actionMode === 'attack' && m.type === 'attack' && (!selectedUnitId || m.unit === selectedUnitId)) {
      push(view.units.find((u) => u.id === m.target)?.at);
    } else if (
      (actionMode === 'interact' || actionMode === 'attackSite' || actionMode === 'pickUp' || actionMode === 'drop') &&
      m.type === actionMode &&
      (!selectedUnitId || m.unit === selectedUnitId)
    ) {
      push(view.sites.find((s) => s.id === m.site)?.at);
    } else if (actionMode === 'breath' && m.type === 'breath' && (!selectedUnitId || m.unit === selectedUnitId)) {
      push(m.tiles[0]);
    } else if (
      actionMode === 'barrage' &&
      m.type === 'barrage' &&
      (!m.unit || !selectedUnitId || m.unit === selectedUnitId)
    ) {
      push(m.to);
    } else if (actionMode === 'merge' && m.type === 'merge' && (!selectedUnitId || m.unit === selectedUnitId)) {
      push(view.units.find((u) => u.id === m.target)?.at);
    } else if (actionMode === 'transfer' && m.type === 'transfer' && (!selectedUnitId || m.unit === selectedUnitId)) {
      push(m.to);
    } else if ((actionMode === 'scout' || actionMode === 'target') && m.type === 'useBonus' && m.bonus === actionMode) {
      push(m.at);
    }
  }
  return out;
}
