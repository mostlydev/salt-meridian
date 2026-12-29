import { createMatch, randomSource } from '../engine/index.ts';
import type { SeatView, Move, MatchResult } from '../engine/api.ts';
import type { Hex, Scenario, UnitKind } from '../scenario/types.ts';
import { distance, key, neighbours } from '../scenario/hex.ts';
import { MOVE_COST } from '../scenario/catalogue.ts';

export type Style = 'mixed' | 'ignore' | 'swat';
type Rng = () => number;
// Reverse search fields are shared across games with the same public terrain.
// No path, event, visibility mask or unit location is fetched from the referee.
const fields = new Map<string, Map<string, number>>();
function costs(v: SeatView, kind: UnitKind, targets: Hex[]) {
  const signature =
    kind +
    ':' +
    targets.map(key).join(';') +
    ':' +
    v.tiles.length +
    ':' +
    v.tiles.map((t) => t.terrain[0]).join('') +
    ':' +
    key(v.tiles.at(-1)!);
  const cached = fields.get(signature);
  if (cached) return cached;
  const grid = new Map(v.tiles.map((t) => [key(t), t]));
  const cost = new Map<string, number>();
  // Integer buckets in half action points, visiting closer tiles first.
  const buckets: Hex[][] = [targets.slice()];
  for (const h of targets) cost.set(key(h), 0);
  for (let n = 0; n < buckets.length; n++)
    for (const h of buckets[n] ?? []) {
      if (cost.get(key(h)) !== n) continue;
      const tile = grid.get(key(h));
      if (!tile) continue;
      const step = MOVE_COST[kind][tile.terrain];
      if (step === null) continue;
      const total = n + step * 2;
      for (const next of neighbours(h)) {
        const k = key(next);
        if (!grid.has(k) || (cost.get(k) ?? Infinity) <= total) continue;
        cost.set(k, total);
        (buckets[total] ??= []).push(next);
      }
    }
  if (fields.size >= 384) fields.delete(fields.keys().next().value!);
  fields.set(signature, cost);
  return cost;
}
const near = (a: Hex, targets: Hex[]) => targets.reduce((d, b) => Math.min(d, distance(a, b)), Infinity);
function human(v: SeatView, moves: Move[], rng: Rng): Move {
  const titan = v.units.find((u) => u.seat === 'titan');
  const own = v.units.filter((u) => u.seat === 'humans');
  const end = moves.find((m) => m.type === 'endTurn')!;
  if (!titan) return end;
  const bonus = moves.find((m) => m.type === 'useBonus' && m.bonus === 'target');
  if (bonus) return bonus;
  const bases = [
    ...v.sites.filter((s) => s.kind === 'base' && s.state !== 'destroyed'),
    ...own.filter((u) => u.kind === 'carrier'),
  ].map((b) => b.at);
  const step = v.own.steps.find((s) => s.active)?.condition;
  const range = step?.type === 'sample' && step.method === 'standoff' ? 2 : 1;
  const mark = v.own.markedUnit;
  const carrier = v.own.returningUnit;
  let best = end as Move,
    score = 0;
  function offer(move: Move, n: number) {
    n += rng() * 0.8;
    if (n > score) {
      best = move;
      score = n;
    }
  }
  for (const m of moves) {
    if (m.type === 'barrage') {
      const city = v.sites.filter((s) => s.kind === 'district' && s.state !== 'destroyed').map((s) => s.at);
      if (near(m.to, city) < near(m.from, city)) offer(m, v.formations ? 55 : 18);
      continue;
    }
    if (!('unit' in m)) continue;
    const u = own.find((x) => x.id === m.unit)!;
    const d = distance(u.at, titan.at),
      returning = u.id === carrier || u.sortie === 'returning';
    if (m.type === 'merge') offer(m, 45);
    if (m.type === 'mark' && range === d && moves.some((x) => x.type === 'attack' && x.unit === m.unit))
      offer(m, 90);
    if (m.type === 'attack' && (mark !== m.unit || d === range)) offer(m, mark === m.unit ? 95 : 12);
    if (m.type !== 'move') continue;
    const h = m.path[0]!;
    if (returning) {
      if (near(h, bases) < near(u.at, bases)) offer(m, 110);
    } else if (v.formations && u.kind === 'tank') {
      // Hold the approach once established. Predict the next crossing from
      // sites still standing, without consulting the secret Titan path.
      const destinations = v.sites
        .filter(
          (s) => s.state === 'intact' && (s.kind === 'district' || s.kind === 'reactor' || s.kind === 'town'),
        )
        .sort((a, b) => distance(a.at, titan.at) - distance(b.at, titan.at));
      const goal = destinations[0]?.at ?? titan.at;
      const line = (p: Hex) => 2 * Math.abs(distance(p, titan.at) - 1) + distance(p, goal);
      if (d > 2 && line(h) < line(u.at)) offer(m, 24);
    } else if (Math.abs(distance(h, titan.at) - range) < Math.abs(d - range)) offer(m, 30);
  }
  return best;
}

export function chooseMove(
  v: SeatView,
  moves: Move[],
  style: Style = 'mixed',
  random: Rng = () => 0.5,
): Move {
  const end = moves.find((m) => m.type === 'endTurn');
  if (!end) throw new Error('No active turn');
  if (moves.length === 1) return end;
  if (v.seat === 'humans') return human(v, moves, random);
  const actor = v.units.find((u) => u.seat === v.seat);
  if (!actor) return end;
  const titan = v.seat === 'titan';
  const attacks = moves.filter((m) => m.type === 'attack');
  const kaiju = attacks.find((m) => v.units.find((u) => u.id === m.target)?.seat !== 'humans');
  if (kaiju) return kaiju;
  const swat = attacks.length && style !== 'ignore' && (style === 'swat' || random() < 0.21);
  if (swat) return attacks[Math.floor(random() * attacks.length)]!;
  const task = moves.find((m) => m.type === 'interact' || m.type === 'pickUp' || m.type === 'drop');
  if (task) return task;
  const steps = v.own.steps.filter((s) => s.active);
  const ids = new Set(steps.flatMap((s) => s.targets));
  const sites = v.sites.filter((s) => ids.has(s.id) && s.state !== 'destroyed');
  const destroy = steps.some((s) => s.condition.type === 'destroy');
  if (destroy) {
    for (const m of moves)
      if (m.type === 'breath' && m.tiles.every((t) => sites.some((s) => distance(s.at, t) === 0))) return m;
    const hit = moves.find(
      (m) => m.type === 'attackSite' && sites.some((s) => s.id === m.site && s.kind !== 'district'),
    );
    if (hit) return hit;
  }
  const targets = sites.map((s) => s.at);
  if (!titan) {
    // Never consult the deal. The same observations are available on the hot-seat display.
    const contact = v.units.find((u) => u.seat === 'titan');
    const refuge = v.sightings.findLast(
      (s) =>
        s.text.endsWith(' located.') &&
        s.at &&
        v.sites.some((p) => p.kind === 'town' && distance(p.at, s.at!) === 0),
    )?.at;
    const evidence = v.sightings.findLast(
      (s) =>
        s.at &&
        s.round >= v.round - 1 &&
        (s.combat?.kind === 'target' ||
          s.combat?.kind === 'barrage' ||
          s.text.endsWith(' fell.')),
    )?.at;
    const lost = v.lastSeen.findLast((s) => s.seat === 'titan' && s.round >= v.round - 1);
    const destination = contact?.at ?? refuge ?? v.barrages[0]?.from ?? evidence ?? lost?.at;
    if (destination && (!targets.length || refuge || (contact && distance(actor.at, contact.at) <= 2))) {
      targets.splice(0, targets.length, destination);
    }
    if (!targets.length) {
      const known = v.sites.filter((s) => s.kind === 'reactor' && s.stateKnown && s.state === 'used');
      const kind = known.length ? 'reactor' : 'district';
      targets.push(...v.sites.filter((s) => s.kind === kind && s.state === 'intact').map((s) => s.at));
    }
  }
  if (!targets.length || near(actor.at, targets) === 0) return end;
  const field = costs(v, actor.kind, targets);
  const before = field.get(key(actor.at)) ?? Infinity;
  const options = moves.filter((m) => m.type === 'move' && m.unit === actor.id);
  let best: Move = end,
    score = Infinity;
  for (const m of options) {
    if (m.type !== 'move') continue;
    const h = m.path[0]!,
      remain = field.get(key(h)) ?? Infinity;
    if (remain >= before) continue;
    const tile = v.tiles.find((t) => distance(h, t) === 0)!;
    const n =
      remain +
      2 * (MOVE_COST[actor.kind][tile.terrain] ?? 100) +
      (v.barrages.some((b) => distance(h, b.to) === 0) && titan ? 2 : 0) +
      random() * 0.9;
    if (n < score) {
      best = m;
      score = n;
    }
  }
  return best;
}

export function runMatch(
  scenario: Scenario,
  options: { seed: number; deal?: string; style?: Style },
): MatchResult {
  const match = createMatch(scenario, options);
  const rng = randomSource(options.seed ^ 0x7a3d52b1);
  let n = 0;
  while (match.active) {
    if (++n > 8000) throw new Error('Move budget exceeded');
    const seat = match.active;
    const moves = match.legalMoves(seat);
    match.apply(
      seat,
      moves.length === 1 ? moves[0]! : chooseMove(match.view(seat), moves, options.style ?? 'mixed', rng),
    );
  }
  return match.result!;
}
