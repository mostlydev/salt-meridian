import assert from 'node:assert/strict';
import test from 'node:test';
import { intercept } from '../../src/bots/intercept.ts';
import { createMatch } from '../../src/engine/index.ts';
import first from '../../scenarios/formations.json' with { type: 'json' };

test('interception favours a reachable flight and saves at least three actions for movement', () => {
  const m = createMatch(first, { seed: 1 });
  m.apply('humans', { type: 'endTurn' });
  const v = m.view('titan');
  const titan = v.units.find(u => u.seat === 'titan');
  const max = v.publicLevers.titanActions;
  const at = (q) => ({q: titan.at.q - q, r: titan.at.r});
  v.units = [titan, ...[1, 2].map(n => ({
    id: 'jet'+n, seat: 'humans', kind: 'aircraft', strength: 5, at: at(n),
  }))];
  const end = { type: 'endTurn' };
  const strike = target => ({ type: 'attack', unit: titan.id, target });
  const pick = (...options) => intercept(v, [end, ...options], () => 0);
  assert.deepEqual(pick(strike('jet2')), end);
  assert.deepEqual(pick(strike('jet2'), strike('jet1')), strike('jet1'));
  v.own.actionsLeft[titan.id] = max - 1;
  v.units[1].strength = 2;
  assert.deepEqual(pick(strike('jet1')), strike('jet1'));
  v.own.actionsLeft[titan.id] = max - 2;
  assert.deepEqual(pick(strike('jet1')), end);
});
