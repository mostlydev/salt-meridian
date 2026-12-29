import type { Move, SeatView } from '../engine/api.ts';
import { distance } from '../scenario/hex.ts';
import type { Hex, SiteKind, UnitId } from '../scenario/types.ts';
import { hexKey } from './hex.ts';
import type { Icon } from './icons.ts';
import type { Reach } from './route.ts';

/**
 * Something the selected unit can do to a place or another unit, shown on the map
 * where it would happen. Orders to the unit itself stay in the action bar.
 */
export interface Choice {
  at: Hex;
  text: string;
  look: 'attack' | 'help';
  icon: Icon;
  /** Its shortcut, if it has one. */
  key?: string;
  /** Do this at once, */
  move?: Move;
  /** or fly or walk there. */
  walk?: true;
}

const USE: Partial<Record<SiteKind, string>> = {
  reactor: 'Drain', shrine: 'Wake', feeding: 'Feed', relic: 'Search', lair: 'Rest', town: 'Search',
};

const ATTACK = { text: 'Attack', look: 'attack', icon: 'attack', key: '2' } as const;
const MERGE = { text: 'Merge', look: 'help', icon: 'merge', key: 'G' } as const;

export function choices(
  view: SeatView,
  legalMoves: readonly Move[],
  unitId: UnitId | null,
  reach: ReadonlyMap<string, Reach>,
): Choice[] {
  const unit = view.units.find((u) => u.id === unitId && u.seat === view.seat);
  if (!unit) return [];
  const out: Choice[] = [];
  const unitAt = (id: UnitId) => view.units.find((u) => u.id === id)?.at;
  const site = (id: string) => view.sites.find((s) => s.id === id);

  for (const m of legalMoves) {
    if (!('unit' in m) || m.unit !== unit.id) continue;
    if (m.type === 'attack' || m.type === 'merge') {
      const at = unitAt(m.target);
      if (at) out.push({ at, ...(m.type === 'attack' ? ATTACK : MERGE), move: m });
    } else if (m.type === 'attackSite') {
      const s = site(m.site);
      if (s) out.push({ at: s.at, text: 'Wreck', look: 'attack', icon: 'wreck', key: '5', move: m });
    } else if (m.type === 'interact') {
      const s = site(m.site);
      if (s) out.push({ at: s.at, text: USE[s.kind] ?? 'Use', look: 'help', icon: 'use', key: '4', move: m });
    } else if (m.type === 'pickUp') out.push({ at: unit.at, text: 'Pick up', look: 'help', icon: 'lift', key: '6', move: m });
    else if (m.type === 'drop') out.push({ at: unit.at, text: 'Set down', look: 'help', icon: 'drop', key: '7', move: m });
    else if (m.type === 'barrage') out.push({ at: m.to, text: 'Block this side', look: 'attack', icon: 'block', key: 'B', move: m });
  }

  if (unit.kind === 'aircraft') {
    const homes = [
      ...view.sites.filter((s) => s.kind === 'base' && s.state !== 'destroyed').map((s) => s.at),
      ...view.units.filter((u) => u.kind === 'carrier' && u.seat === unit.seat).map((u) => u.at),
    ];
    for (const at of homes)
      if (distance(at, unit.at) > 0 && reach.has(hexKey(at)) && !out.some((c) => hexKey(c.at) === hexKey(at)))
        out.push({ at, text: 'Land here', look: 'help', icon: 'land', walk: true });
  }
  return out;
}
