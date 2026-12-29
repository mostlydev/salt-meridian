import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch } from '../../src/engine/index.ts';
import { checkScenario } from '../../src/scenario/check.ts';
import { runMatch } from '../../src/bots/index.ts';
import watch from '../../scenarios/last-watch.json' with { type: 'json' };

test('The Last Watch keeps every seat guessing and gives the humans an opening decision', () => {
  const check = checkScenario(watch);
  assert.deepEqual(check.problems, []);
  // Unopposed routes take 8–11 rounds. Keep that advisory visible. A deal
  // must never identify another seat's goal before the first move.
  assert.deepEqual(check.warnings.map(w => w.code), ['uneven']);
  const starts = check.estimates.filter(e => e.seat === 'titan').map(e => e.finishRound);
  assert.equal(Math.max(...starts)-Math.min(...starts), 3);
  assert.equal(watch.formations, true);
  assert.equal(watch.levers.squadsPerRound, 0);
  const match = createMatch(watch, { seed: 15 });
  const merge = match.legalMoves('humans').find((move) => move.type === 'merge');
  assert.ok(merge);
  const strength = () => match.view('humans').units.reduce((n, u) => n + (u.strength ?? 0), 0);
  const initial = strength();
  match.apply('humans', merge);
  assert.equal(strength(), initial);
  assert.equal(match.view('humans').own.actionsLeft[merge.target], 0);
});

test('all finite-force deals play to a conclusion without privileged bot access', () => {
  for (const deal of watch.deals) {
    const result = runMatch(watch, { seed: 15, deal: deal.id, style: 'mixed' });
    assert.ok(result.round > 0 && result.round <= watch.levers.roundLimit);
  }
});
