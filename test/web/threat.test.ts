import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMatch } from '../../src/engine/index.ts';
import { buildGrid, distance, key } from '../../src/scenario/hex.ts';
import type { Scenario } from '../../src/scenario/types.ts';
import { choices } from '../../src/web/choices.ts';
import { reachable } from '../../src/web/route.ts';
import { threats } from '../../src/web/threat.ts';

const load = (): Scenario =>
  JSON.parse(readFileSync(new URL('../../scenarios/formations.json', import.meta.url), 'utf8'));

/** Quiet Shelf on the humans' first turn, with one wing flown to two tiles from the Titan. */
function closeUp() {
  const s = load() as any;
  const units = s.units ?? s.start ?? s.map.units;
  const titan = units.find((u: any) => u.kind === 'titan'), wing = units.find((u: any) => u.kind === 'aircraft');
  const free = [...buildGrid(s.map).values()].find(
    (c) => distance(c.at, titan.at) === 2 && !units.some((u: any) => key(u.at) === key(c.at)));
  wing.at = free!.at;
  // A flight with no base or carrier in range is stranded and can do nothing.
  units.find((u: any) => u.kind === 'carrier').at = [...buildGrid(s.map).values()].find(
    (c) => c.terrain === 'sea' && distance(c.at, titan.at) === 3)!.at;
  const m = createMatch(s, { seed: 5 });
  while (m.active !== 'humans') m.apply(m.active!, { type: 'endTurn' });
  const view = m.view('humans');
  return { m, view, wing: view.units.find((u) => u.kind === 'aircraft' && key(u.at) === key(free!.at))! };
}

test('danger marks what a visible Titan can hit now, and what it could reach next turn', () => {
  const { view, wing } = closeUp();
  const titan = view.units.find((u) => u.kind === 'titan')!;
  const danger = threats(view, wing.id);
  for (const t of view.tiles) {
    const d = distance(t, titan.at);
    if (d <= 2) assert.equal(danger.get(key(t)), 'now');
    else assert.notEqual(danger.get(key(t)), 'now');
    if (d > 2 + (view.publicLevers.titanActions ?? 0) * 2) assert.equal(danger.get(key(t)), undefined);
  }
  assert.ok([...danger.values()].includes('next'));
});

test('danger never reveals an enemy the seat cannot see', () => {
  const { view, wing } = closeUp();
  const blind = { ...view, units: view.units.filter((u) => u.kind !== 'titan') };
  assert.equal(threats(blind, wing.id).size, 0);
});

test('every choice on the map is legal or a reachable place, and every attack is offered', () => {
  const { m, view, wing } = closeUp();
  const legal = m.legalMoves('humans');
  for (const u of view.units.filter((x) => x.seat === 'humans')) {
    const reach = reachable(view, legal, u.id);
    const offered = choices(view, legal, u.id, reach);
    for (const c of offered) {
      if (c.move) assert.ok(legal.includes(c.move));
      if (c.walk) assert.ok(reach.has(`${c.at.q},${c.at.r}`));
    }
    const attacks = legal.filter((x) => x.type === 'attack' && x.unit === u.id).length;
    assert.equal(offered.filter((c) => c.move?.type === 'attack').length, attacks);
  }
  assert.ok(choices(view, legal, wing.id, reachable(view, legal, wing.id)).some((c) => c.text === 'Attack'));
});
