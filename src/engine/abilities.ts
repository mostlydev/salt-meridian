import type { Move, SeatView, SeenUnit } from './api.ts';
import { distance } from './api.ts';
import { RULES } from '../scenario/catalogue.ts';

export type AbilityMode = Exclude<Move['type'], 'useBonus' | 'endTurn'> | 'scout' | 'target';
export type Ability = { mode: AbilityMode; reason: string | null };

/** Derive availability only from the active seat's legal orders. Reasons are
 * hints from the same projection, never queries against hidden state. */
export function abilities(view: SeatView, legal: readonly Move[], unitId: string): Ability[] {
  const u = view.units.find((x) => x.id === unitId && x.seat === view.seat);
  if (!u) return [];
  const enabled = new Set<AbilityMode>();
  for (const m of legal) {
    if (m.type === 'endTurn' || ('unit' in m && m.unit !== undefined && m.unit !== unitId)) continue;
    enabled.add(m.type === 'useBonus' ? m.bonus : m.type);
  }
  const modes = new Set<AbilityMode>(['move']);
  if (u.kind !== 'carrier') modes.add('attack');
  if (u.kind === 'titan') modes.add('attackSite').add('breath');
  if (u.kind === 'flyer' || u.kind === 'burrower') modes.add('stance');
  if (u.kind === 'aircraft') modes.add('transfer');
  if (u.seat === 'humans') {
    if (view.formations) {
      if (u.kind !== 'carrier') modes.add('merge');
      if (u.kind === 'tank') modes.add('barrage');
      if (u.kind === 'aircraft') modes.add('mark');
    } else {
      if (u.kind !== 'carrier') modes.add('mark');
      modes.add('barrage');
    }
  }
  for (const step of view.own.steps) {
    if (!step.active) continue;
    if (step.condition.type === 'interact') modes.add('interact');
    if (step.condition.type === 'carry') modes.add(u.carrying ? 'drop' : 'pickUp');
  }
  if (view.own.bonuses?.scout) modes.add('scout');
  if (view.own.bonuses?.target) modes.add('target');
  for (const mode of enabled) modes.add(mode);
  return [...modes].map((mode) => ({
    mode,
    reason: enabled.has(mode) ? null : explain(view, u, mode),
  }));
}

function explain(v: SeatView, u: SeenUnit, mode: AbilityMode): string {
  const { own } = v;
  const ap = own.actionsLeft[u.id] ?? 0;
  const human = v.seat === 'humans';
  const marked = own.markedUnit === u.id;
  const returning = own.returningUnit === u.id || u.sortie === 'returning';
  if (v.active !== v.seat) return 'Turn ended';
  if (mode === 'breath' && (own.suppression ?? 0) >= 2) return 'Suppressed by human fire this round';
  if (mode === 'scout') return 'No site to scout';
  if (mode === 'target') return 'Find the Titan';
  if (mode === 'barrage') {
    if (!own.barragesLeft) return 'No barrages left';
    if (v.barrages.length) return 'One per round';
    if (!v.formations) return 'Bring a free squad within 2 hexes';
  }
  if (u.stranded) return 'Move a carrier within 6 hexes';
  if (u.sortie === 'refuel') return 'Refuelling until next turn';
  if (returning && mode !== 'move') return 'Return to base first';
  if (mode === 'interact') {
    const reason = siteReason(v, u);
    if (reason) return reason;
  }
  if (ap <= 0) return 'No AP left';
  if (u.stance === 'tunnel' && mode !== 'move' && mode !== 'stance') return 'Surface first';
  if (human && u.fired && ['attack', 'transfer', 'merge', 'mark'].includes(mode)) return 'Already fired';
  if (mode === 'transfer' || mode === 'merge' || mode === 'barrage') {
    if (marked) return 'On research duty';
    if (u.carrying) return 'Deliver cargo first';
  }
  switch (mode) {
    case 'move':
      return returning ? 'No route home' : 'No affordable step';
    case 'attack':
      if (v.seat === 'titan')
        return ap < RULES.swatCost
          ? 'Need 1 AP'
          : ap < 2
            ? 'Need 2 AP for kaiju or a squad in range'
            : 'Swat within 2 hexes or fight adjacent';
      return human ? 'Get within 2 hexes' : ap < 2 ? 'Need 2 AP' : 'Move beside the Titan';
    case 'attackSite':
      return ap < 2 ? 'Need 2 AP or nearby launcher' : 'Move next to a target site';
    case 'breath':
      if (own.breathReadyIn)
        return 'Ready in ' + own.breathReadyIn + ' round' + (own.breathReadyIn > 1 ? 's' : '');
      return ap < RULES.breath.cost ? 'Need 4 AP at turn start' : 'Use before moving';
    case 'transfer': {
      if (v.round + 2 > (v.publicLevers.roundLimit ?? Infinity)) return 'Too late to arrive';
      const atBase =
        v.sites.some((s) => s.kind === 'base' && s.state !== 'destroyed' && !distance(s.at, u.at)) ||
        v.units.some((x) => x.kind === 'carrier' && !distance(x.at, u.at));
      return atBase ? 'No other landing site' : 'Land at a base or carrier';
    }
    case 'barrage':
      if ((u.strength ?? 0) < 3) return 'Need strength 3';
      return ap < 2 ? 'Need full 2 AP' : 'Get within 2 hexes of the Titan';
    case 'merge': {
      if (u.strength === 5) return 'Already at full strength';
      const nearby = v.units.filter(
        (x) => x.seat === u.seat && x.kind === u.kind && x.id !== u.id && distance(x.at, u.at) <= 1,
      );
      if (!nearby.length) return 'Move beside the same unit type';
      return nearby.every((x) => (x.strength ?? 0) + (u.strength ?? 0) > 5)
        ? 'Combined strength exceeds 5'
        : 'Partner needs free orders';
    }
    case 'mark':
      if (marked) return 'Already marked';
      if (own.markedUnit) return 'Another unit marked';
      return own.returningUnit ? 'Reading in transit' : 'Reading banked this turn';
    case 'stance':
      return u.kind === 'flyer' ? 'Move over land' : 'Leave the mountain';
    case 'interact':
      return 'Reach an unused objective';
    case 'pickUp':
      return 'Reach the pickup site';
    case 'drop':
      return 'Reach the delivery site';
  }
}

/** The order of visits comes from the seat's active steps, never the map order. */
export function siteReason(view: SeatView, unit: SeenUnit): string | null {
  const here = view.sites.find((s) => distance(unit.at, s.at) === 0);
  if (!here) return null;
  const steps = view.own.steps.filter((s) => s.condition.type === 'interact' && !s.done);
  const active = steps.filter((s) => s.active);
  const current = active.find((s) => s.targets.includes(here.id));
  if (current?.condition.type === 'interact') {
    if (here.state === 'destroyed') return here.name + ' was destroyed';
    const ap = view.own.actionsLeft[unit.id] ?? 0;
    if (ap < current.condition.cost) return 'Need ' + current.condition.cost + ' AP · ' + ap + ' left';
    return null;
  }
  if (!steps.some((s) => s.targets.includes(here.id))) return null;
  const next =
    active.length === 1 && active[0]?.targets.length === 1
      ? view.sites.find((s) => s.id === active[0]?.targets[0])
      : undefined;
  if (!next) return 'Complete the current objective first';
  return (next.kind === 'town' ? 'Search ' : 'Use ') + next.name + ' first';
}
