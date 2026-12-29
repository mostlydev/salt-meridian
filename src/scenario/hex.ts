import type { Hex, Scenario, Terrain, UnitKind } from './types.ts';
import { MOVE_COST } from './catalogue.ts';

export const DIRECTIONS: readonly Hex[] = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 }, { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];
export const key = (h: Hex): string => `${h.q},${h.r}`;
export const neighbours = (h: Hex): Hex[] => DIRECTIONS.map(d => ({ q: h.q + d.q, r: h.r + d.r }));
export const distance = (a: Hex, b: Hex): number =>
  (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2;
/** Flat-top map: column 0..width-1, row 0..height-1. Odd columns sit half a tile lower. */
export const fromColRow = (col: number, row: number): Hex => ({ q: col, r: row - (col - (col & 1)) / 2 });
export const toColRow = (h: Hex): { col: number; row: number } => ({ col: h.q, row: h.r + (h.q - (h.q & 1)) / 2 });

export type Grid = Map<string, { at: Hex; terrain: Terrain }>;

export function buildGrid(map: Scenario['map']): Grid {
  const grid: Grid = new Map();
  for (let col = 0; col < map.width; col++) for (let row = 0; row < map.height; row++) {
    const at = fromColRow(col, row);
    grid.set(key(at), { at, terrain: map.base });
  }
  for (const t of map.tiles) {
    const cell = grid.get(key(t));
    if (cell) cell.terrain = t.terrain;
  }
  return grid;
}

export interface Routes { cost: ReadonlyMap<string, number>; pathTo(to: Hex): Hex[] | null }
const cache = new WeakMap<Grid, Map<string, Routes>>();
/** Call after changing any terrain in a grid that has been routed on. */
export const forgetRoutes = (grid: Grid): void => { cache.delete(grid); };

/** Cheapest route by action points from `from` to every reachable tile. Cached per grid. */
export function routes(grid: Grid, kind: UnitKind, from: Hex): Routes {
  let known = cache.get(grid);
  if (!known) cache.set(grid, (known = new Map()));
  const id = `${kind}:${key(from)}`;
  let found = known.get(id);
  if (!found) known.set(id, (found = findRoutes(grid, kind, from)));
  return found;
}

function findRoutes(grid: Grid, kind: UnitKind, from: Hex): Routes {
  const cost = new Map([[key(from), 0]]);
  const prev = new Map<string, string>();
  // Every cost is a multiple of 0.5, so tiles can wait in buckets by cost
  const buckets: string[][] = [[key(from)]];
  for (let b = 0; b < buckets.length; b++) {
    for (const current of buckets[b] ?? []) {
      if (cost.get(current)! * 2 !== b) continue;
      const cell = grid.get(current);
      if (!cell) continue;
      for (const n of neighbours(cell.at)) {
        const k = key(n); const terrain = grid.get(k)?.terrain;
        const step = terrain && MOVE_COST[kind][terrain];
        if (step == null) continue;
        const total = b / 2 + step;
        if (total < (cost.get(k) ?? Infinity)) { cost.set(k, total); prev.set(k, current); (buckets[total * 2] ??= []).push(k); }
      }
    }
  }
  return {
    cost,
    pathTo(to) {
      if (!cost.has(key(to))) return null;
      const path: Hex[] = [];
      for (let k: string | undefined = key(to); k !== undefined && k !== key(from); k = prev.get(k)) path.unshift(grid.get(k)!.at);
      return path;
    },
  };
}
