import { abilities, siteReason } from '../../src/engine/abilities.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMatch } from '../../src/engine/index.ts';
import { goalOf } from '../../src/web/objectives.ts';

const folder = new URL('../../scenarios/', import.meta.url);

test('every objective says what to do, and every one with a place says where', () => {
  let seen = 0;
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.json'))) {
    const scenario = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
    for (const deal of scenario.deals) {
      const match = createMatch({ ...scenario, deals: [deal] }, { seed: 1 });
      for (const seat of ['titan', 'humans', 'flyer', 'burrower'] as const) {
        const view = match.view(seat);
        for (const step of view.own.steps) {
          const goal = goalOf(step, view),
            where = `${file} ${deal.id} ${seat}: ${goal.text}`;
          assert.ok(goal.text.length <= 36, `${where} is too long`);
          assert.doesNotMatch(goal.text, /undefined|marked place/, where);
          if (step.condition.type === 'interact') assert.equal(goal.cost, step.condition.cost, where);
          if (step.condition.type !== 'sample') assert.ok(goal.at, `${where} has no place`);
          seen++;
        }
      }
    }
  }
  assert.ok(seen > 50);
});

test('Nine Wells requires a recorded search at Salt Steps, which keeps its name after completion', () => {
  const sc = JSON.parse(readFileSync(new URL('formations.json', folder), 'utf8'));
  const deal = sc.deals.find((d) => d.paths.titan === 'hunt');
  const town = (name) => sc.map.sites.find((s) => s.name === name);
  const unit = sc.units.find((u) => u.seat === 'titan');
  const start = (name) => {
    unit.at = town(name).at;
    const m = createMatch(sc, { deal: deal.id, seed: 2 });
    m.apply('humans', { type: 'endTurn' });
    return m;
  };
  const locked = start('Nine Wells');
  const order = (m) => m.legalMoves('titan').find((x) => x.type === 'interact');
  assert.equal(order(locked), undefined);
  const v = locked.view('titan');
  assert.equal(
    abilities(v, locked.legalMoves('titan'), unit.id).find((a) => a.mode === 'interact').reason,
    'Search Salt Steps first',
  );
  const m = start('Salt Steps');
  const before = m.view('titan');
  const ap = before.own.actionsLeft[unit.id];
  const visitor = before.units.find((u) => u.kind === 'titan');
  before.own.actionsLeft[unit.id] = 1;
  assert.equal(siteReason(before, visitor), 'Need 4 AP · 1 left');
  m.apply('titan', order(m));
  const after = m.view('titan');
  assert.equal(after.own.actionsLeft[unit.id], ap - 4);
  assert.equal(after.sightings.at(-1).text, 'Salt Steps searched.');
  assert(after.own.steps[0].done);
  assert.equal(goalOf(after.own.steps[0], after).text, 'Search Salt Steps');
  assert(after.own.steps[1].active);
  assert.equal(goalOf(after.own.steps[1], after).text, 'Search Nine Wells');
  assert.equal(order(m), undefined);
});
