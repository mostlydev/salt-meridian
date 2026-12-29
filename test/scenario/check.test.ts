import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../../src/generate/assemble.ts';
import { checkScenario } from '../../src/scenario/check.ts';
import { distance, fromColRow, toColRow } from '../../src/scenario/hex.ts';
import type { Scenario } from '../../src/scenario/types.ts';

const base = assemble(1).scenario;
const broken = (change: (s: Scenario) => void): string[] => {
  const s = structuredClone(base); change(s);
  return checkScenario(s).problems.map(p => p.code);
};

test('the same seed gives the same scenario, and it passes', () => {
  assert.deepEqual(assemble(1).scenario, base);
  assert.equal(checkScenario(base).ok, true);
  assert.notDeepEqual(assemble(2).scenario.map, base.map);
});
test('hex columns and rows convert both ways', () => {
  for (let c = 0; c < 6; c++) for (let r = 0; r < 6; r++) assert.deepEqual(toColRow(fromColRow(c, r)), { col: c, row: r });
  assert.equal(distance(fromColRow(0, 0), fromColRow(0, 5)), 5);
});
test('rejects malformed input without throwing', () => {
  for (const x of [null, 3, 'x', [], {}, { ...base, extra: 1 }]) assert.equal(checkScenario(x).ok, false);
});
test('names what is wrong', () => {
  assert.ok(broken(s => { s.paths[0]!.reward = { type: 'none' }; }).includes('reward'));
  assert.ok(broken(s => { s.levers.weaponDamage = 24; s.levers.titanHealth = 24; }).includes('lever'));
  assert.ok(broken(s => { s.levers.roundLimit = 99; }).includes('shape'));
  assert.ok(broken(s => { s.deals[0]!.paths.titan = 'nobody'; }).includes('reference'));
  assert.ok(broken(s => { s.map.sites[0]!.at = { q: 0, r: -5 }; }).includes('off-map'));
  assert.ok(broken(s => { for (const d of s.deals) d.paths.humans = 'needle'; }).includes('variety'));
  assert.ok(broken(s => { s.levers.titanActions = 3; s.levers.roundLimit = 8; }).includes('too-slow'));
  assert.ok(broken(s => { const [a, b] = s.events; a!.after = [b!.id]; b!.after = [a!.id]; }).includes('cycle'));
});
test('rejects monsters that travel together', () => {
  const crowded = broken(s => {
    s.units.find(u => u.id === 'burrower')!.at = s.units.find(u => u.id === 'flyer')!.at;
    s.levers.allySight = 8; s.levers.titanSight = 8;
  });
  assert.ok(crowded.length > 0);
});
