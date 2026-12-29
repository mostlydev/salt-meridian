import type { Move, SeatView } from '../engine/api.ts';
import { FLYER_LANDED_COST, MOVE_COST } from '../scenario/catalogue.ts';
import { distance, key, neighbours } from '../scenario/hex.ts';
import type { Hex, UnitId } from '../scenario/types.ts';

export interface Reach {
  hex: Hex;
  /** Action points for the whole walk. */
  cost: number;
  /** Every tile to step on, in order, ending with `hex`. */
  path: Hex[];
}

/** How far an aircraft may be from a base or carrier. The engine uses the same number. */
const FLIGHT_RANGE = 6;

/**
 * Every tile a unit can walk to with the points it has left, by hexKey.
 *
 * It uses only what the seat can see, so it is a plan, not a promise: walk it
 * one legal move at a time and stop if the next step is refused.
 */
export function reachable(
  view: SeatView,
  legalMoves: readonly Move[],
  unitId: UnitId | null,
): Map<string, Reach> {
  const found = new Map<string, Reach>();
  const unit = view.units.find((u) => u.id === unitId && u.seat === view.seat);
  if (!unit) return found;
  // The engine decides whether the unit may move at all, and where to first.
  const first = new Set<string>();
  for (const m of legalMoves)
    if (m.type === 'move' && m.unit === unit.id && m.path[0]) first.add(key(m.path[0]));
  if (first.size === 0) return found;

  const terrain = new Map(view.tiles.map((t) => [key(t), t.terrain]));
  const homes = [
    ...view.sites.filter((s) => s.kind === 'base' && s.state !== 'destroyed').map((s) => s.at),
    ...view.units.filter((u) => u.kind === 'carrier' && u.seat === view.seat).map((u) => u.at),
  ];
  const home = (h: Hex) => Math.min(Infinity, ...homes.map((b) => distance(b, h)));
  const flies = unit.kind === 'aircraft';
  const returning = unit.sortie === 'returning';

  const cost = (from: Hex, to: Hex): number => {
    const land = terrain.get(key(to));
    if (!land) return Infinity;
    if (flies && home(to) > FLIGHT_RANGE) return Infinity;
    if (returning && home(to) >= home(from)) return Infinity;
    const step =
      unit.stance === 'landed'
        ? land === 'sea' ? null : FLYER_LANDED_COST
        : unit.stance === 'tunnel'
          ? land === 'sea' ? null : 2
          : MOVE_COST[unit.kind][land];
    if (step === null) return Infinity;
    const toll =
      unit.seat === 'titan' &&
      view.barrages.some((b) => distance(b.from, from) === 0 && distance(b.to, to) === 0);
    return step + (unit.carrying ? 1 : 0) + (toll ? 1 : 0);
  };

  const points = view.own.actionsLeft[unit.id] ?? 0;
  const start = key(unit.at);
  const open: Reach[] = [{ hex: unit.at, cost: 0, path: [] }];
  while (open.length > 0) {
    let at = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.cost < open[at]!.cost) at = i;
    const here = open.splice(at, 1)[0]!;
    if (here.path.length > 0 && found.get(key(here.hex)) !== here) continue;
    // A returning flight lands and refuels as soon as it is home.
    if (returning && here.path.length > 0 && home(here.hex) === 0) continue;
    for (const next of neighbours(here.hex)) {
      const k = key(next);
      if (k === start || (here.path.length === 0 && !first.has(k))) continue;
      const total = here.cost + cost(here.hex, next);
      if (total > points || total >= (found.get(k)?.cost ?? Infinity)) continue;
      const step = { hex: next, cost: total, path: [...here.path, next] };
      found.set(k, step);
      open.push(step);
    }
  }
  return found;
}
