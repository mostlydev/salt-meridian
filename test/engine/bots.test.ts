import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runMatch } from '../../src/bots/index.ts';
import first from '../../scenarios/first.json' with { type: 'json' };
test('seeded bots complete every deal through legal actions', () => {
  const before = JSON.stringify(first);
  for (const [i, d] of first.deals.entries()) {
    const opts = { seed: 19, deal: d.id, style: ['mixed', 'ignore', 'swat'][i % 3] };
    const result = runMatch(first, opts);
    assert.ok(result.round >= 1 && result.round <= first.levers.roundLimit);
    if (i === 0) assert.deepEqual(runMatch(first, opts), result);
  }
  assert.equal(JSON.stringify(first), before);
});
