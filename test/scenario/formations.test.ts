import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../../src/generate/assemble.ts';
import { checkScenario } from '../../src/scenario/check.ts';
import type { Scenario } from '../../src/scenario/types.ts';

const base = assemble(1, { formations: true }).scenario;
const codes = (change: (s: Scenario) => void) => { const s = structuredClone(base); change(s); return checkScenario(s).problems.map(p => p.code); };

test('a scenario with formations gives every human unit strength and no reserves', () => {
  assert.equal(checkScenario(base).ok, true); assert.equal(base.formations, true); assert.equal(base.levers.squadsPerRound, 0);
  for (const u of base.units) assert.equal(u.strength, u.seat === 'humans' ? 5 : undefined);
  assert.ok(!base.events.some(e => e.effects.some(f => f.type === 'spawn')));
  assert.equal(base.units.filter(u => u.kind === 'tank').length, 3);
});
test('nothing can add units during the match', () => {
  assert.ok(codes(s => { s.levers.squadsPerRound = 1; }).includes('forces'));
  assert.ok(codes(s => { s.events[0]!.effects = [{ type: 'spawn', seat: 'humans', kind: 'aircraft', at: 'base0', count: 1 }]; }).includes('forces'));
  assert.ok(codes(s => { s.events[0]!.effects = [{ type: 'shift', lever: 'squadsPerRound', by: 1 }]; }).includes('forces'));
});
test('strength is only for human units, only with formations, and only 1 to 5', () => {
  assert.ok(codes(s => { s.units.find(u => u.seat === 'titan')!.strength = 3; }).includes('forces'));
  assert.ok(codes(s => { delete s.formations; }).includes('forces'));
  assert.ok(codes(s => { s.units.find(u => u.seat === 'humans')!.strength = 6; }).includes('shape'));
});
