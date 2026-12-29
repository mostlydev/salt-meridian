import type { SeatView, SeenUnit } from '../engine/api.ts';
import { DIRECTIONS } from '../engine/api.ts';
import { MOVE_COST } from '../scenario/catalogue.ts';
import { distance, key, neighbours } from '../scenario/hex.ts';
import type { Hex, UnitId } from '../scenario/types.ts';

/** now: an enemy could hit this tile without moving. next: it could get there and hit it in one turn. */
export type Threat = 'now' | 'next';

/**
 * Where enemies this seat can see could hit one of its units. It knows nothing
 * about enemies out of sight, so an unmarked tile is not a promise of safety.
 */
export function threats(view: SeatView, unitId: UnitId | null): Map<string, Threat> {
  const out = new Map<string, Threat>();
  const unit = view.units.find((u) => u.id === unitId && u.seat === view.seat);
  if (!unit || unit.stance === 'tunnel') return out;
  const terrain = new Map(view.tiles.map((t) => [key(t), t.terrain]));
  const titan = unit.seat === 'titan';

  for (const enemy of view.units) {
    if ((enemy.seat === 'titan') === titan) continue;
    if (enemy.kind === 'carrier' || enemy.stance === 'tunnel') continue;
    const range = enemy.seat === 'humans' || unit.seat === 'humans' ? 2 : 1;
    for (const t of view.tiles) if (distance(t, enemy.at) <= range) out.set(key(t), 'now');
    // The Titan's breath travels two tiles in a straight line, whoever is there.
    // Massed fire takes Surge away.
    if (enemy.seat === 'titan' && (enemy.suppression ?? 0) < 2)
      for (const d of DIRECTIONS)
        for (const n of [1, 2]) {
          const k = key({ q: enemy.at.q + d.q * n, r: enemy.at.r + d.r * n });
          if (terrain.has(k)) out.set(k, 'now');
        }
    // The Titan is always in somebody's reach. Marking every such tile would say nothing.
    if (titan) continue;
    for (const at of walk(view, enemy, terrain, (view.publicLevers.titanActions ?? 0) - (unit.seat === 'humans' ? 1 : 2)))
      for (const t of view.tiles) if (distance(t, at) <= range && !out.has(key(t))) out.set(key(t), 'next');
  }
  return out;
}

function walk(view: SeatView, enemy: SeenUnit, terrain: Map<string, keyof (typeof MOVE_COST)['titan']>, points: number): Hex[] {
  const best = new Map<string, { at: Hex; cost: number }>([[key(enemy.at), { at: enemy.at, cost: 0 }]]);
  const open = [enemy.at];
  while (open.length > 0) {
    const at = open.shift()!, spent = best.get(key(at))!.cost;
    for (const n of neighbours(at)) {
      const land = terrain.get(key(n)), step = land && MOVE_COST[enemy.kind][land];
      if (step === undefined || step === null) continue;
      const toll = view.barrages.some((b) => distance(b.from, at) === 0 && distance(b.to, n) === 0) ? 1 : 0;
      const cost = spent + step + toll;
      if (cost > points || cost >= (best.get(key(n))?.cost ?? Infinity)) continue;
      best.set(key(n), { at: n, cost });
      open.push(n);
    }
  }
  return [...best.values()].map((b) => b.at);
}
