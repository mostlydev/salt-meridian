import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, loadMatch } from '../../src/engine/index.ts';
import { startingLevers } from '../../src/scenario/catalogue.ts';
import first from '../fixtures/small.json' with { type: 'json' };

const at = (q) => ({ q, r: 4 });
const site = (id, kind, q) => ({ id, kind, name: id, at: at(q) });
const reach = (id) => ({ type: 'reach', sites: { ids: [id] }, count: 1 });
const destroy = (ids, count) => ({ type: 'destroy', sites: { ids }, count });
const step = (condition, i = 0) => ({ type: 'step', step: { id: 's' + i, privateText: '.', tell: '.', condition } });
const sequence = (...list) => ({ type: 'sequence', plans: list.map(step) });

/** The Titan stands at 5 and walks one plain tile per point, six a round. */
function game(plan, { sites, limit = 8, events = [], tiles = [] }) {
  const sc = structuredClone(first);
  sc.levers = { ...startingLevers(), titanActions: 6, roundLimit: limit, squadsPerRound: 0 };
  sc.map = { width: 40, height: 24, base: 'plains', tiles, sites };
  sc.units = [
    { id: 'titan', kind: 'titan', seat: 'titan', at: at(5) },
    { id: 'wing', kind: 'aircraft', seat: 'humans', at: { q: 2, r: 12 } },
    { id: 'flyer', kind: 'flyer', seat: 'flyer', at: { q: 3, r: 12 } },
    { id: 'burrower', kind: 'burrower', seat: 'burrower', at: { q: 4, r: 12 } },
  ];
  sc.paths.find((p) => p.id === 'ruin').plan = plan;
  sc.deals = [{ id: 'x', weight: 1, events: [], paths: { humans: 'close', titan: 'ruin', flyer: 'flyershrine', burrower: 'burrowershrine' } }];
  sc.events = events;
  return createMatch(sc, { seed: 1 });
}
const end = (m) => m.apply(m.active, { type: 'endTurn' });
const toTitan = (m) => { while (m.active && m.active !== 'titan') end(m); };
/** Walk right as far as this round allows. */
function march(m) {
  toTitan(m);
  for (let i = 0; i < 6 && m.active === 'titan'; i++) {
    const here = m.view('titan').units.find((u) => u.id === 'titan').at;
    m.apply('titan', { type: 'move', unit: 'titan', path: [at(here.q + 1)] });
  }
  if (m.active) end(m);
}

test('a target it can only just reach stays open to the last step, and one tile further ends at once', () => {
  const near = game(sequence(reach('goal')), { sites: [site('goal', 'town', 5 + 18)], limit: 3 });
  while (near.active) march(near);
  assert.deepEqual(near.result, { winner: 'titan', how: 'path', round: 3 });

  const far = game(sequence(reach('goal')), { sites: [site('goal', 'town', 5 + 19)], limit: 3 });
  end(far);
  assert.deepEqual(far.result, { winner: 'alliance', how: 'time', round: 1 });
});

test('a Titan that wastes a round it needed loses as that turn ends', () => {
  const m = game(sequence(reach('goal')), { sites: [site('goal', 'town', 5 + 18)], limit: 4 });
  toTitan(m);
  end(m);
  assert.equal(m.result, null);
  toTitan(m);
  end(m);
  assert.deepEqual(m.result, { winner: 'alliance', how: 'time', round: 2 });
  assert.deepEqual(loadMatch(m.save()).result, m.result);
  assert.deepEqual(m.legalMoves('flyer'), []);
});

test('losing one target too many ends the match, and a spare one keeps it going', () => {
  const lose = [{ id: 'fall', after: [], trigger: { type: 'round', round: 2 }, effects: [{ type: 'damageSite', site: 'b' }] }];
  const play = (sites) => {
    const m = game(sequence(destroy(sites.map((s) => s.id), 2)), { sites, events: lose });
    while (m.active && m.view('humans').round < 3) end(m);
    return m.result;
  };
  assert.deepEqual(play([site('a', 'district', 9), site('b', 'district', 11)]), { winner: 'alliance', how: 'impossible', round: 2 });
  assert.equal(play([site('a', 'district', 9), site('b', 'district', 11), site('c', 'district', 13)]), null);
});

test('help that may still come keeps the match open', () => {
  const sites = [site('goal', 'town', 5 + 19)];
  const event = (effect) => [{ id: 'help', after: [], trigger: { type: 'round', round: 3 }, effects: [effect] }];
  for (const effect of [
    { type: 'shift', lever: 'roundLimit', by: 1 },
    { type: 'shift', lever: 'titanActions', by: 1 },
    { type: 'terrain', at: at(20), becomes: 'sea' },
    { type: 'terrain', at: at(22), becomes: 'sea' },
  ]) {
    const events = effect.type === 'terrain'
      ? [{ ...event(effect)[0], effects: [effect, { type: 'terrain', at: at(21), becomes: 'sea' }] }] : event(effect);
    const m = game(sequence(reach('goal')), { sites, limit: 3, events });
    end(m);
    assert.equal(m.result, null, JSON.stringify(effect));
  }
});

test('one step into a district can both reach it and level it', () => {
  const sites = [site('goal', 'district', 5 + 12)];
  const m = game(sequence(reach('goal'), destroy(['goal'], 1)), { sites, limit: 2 });
  while (m.active) march(m);
  assert.deepEqual(m.result, { winner: 'titan', how: 'path', round: 2 });
});

test('of two ways to win, the one that is left counts', () => {
  const sites = [site('far', 'town', 5 + 30), site('near', 'town', 5 + 10)];
  const m = game({ type: 'anyOf', need: 1, plans: [step(reach('far'), 1), step(reach('near'), 2)] }, { sites, limit: 3 });
  toTitan(m);
  end(m);
  assert.equal(m.result, null);
  const both = game({ type: 'anyOf', need: 2, plans: [step(reach('far'), 1), step(reach('near'), 2)] }, { sites, limit: 3 });
  end(both);
  assert.equal(both.result.how, 'time');
});

test('two open steps at one site are paid for once, at the lower price', () => {
  const use = (cost, count) => ({ type: 'interact', sites: { ids: ['goal', 'other'] }, count, cost });
  const sites = [site('goal', 'town', 5 + 9), site('other', 'town', 5 + 30)];
  const m = game({ type: 'anyOf', need: 1, plans: [step(use(1, 2), 1), step(use(4, 1), 2)] }, { sites, limit: 2 });
  march(m);
  toTitan(m);
  for (let q = 12; q <= 14; q++) m.apply('titan', { type: 'move', unit: 'titan', path: [at(q)] });
  m.apply('titan', { type: 'interact', unit: 'titan', site: 'goal' });
  assert.deepEqual(m.result, { winner: 'titan', how: 'path', round: 2 });
});

test('half a point does not pay for lifting a load', () => {
  const sites = [site('from', 'town', 9), site('to', 'town', 12)];
  const m = game(sequence({ type: 'carry', from: 'from', to: 'to' }), { sites, tiles: [{ ...at(6), terrain: 'sea' }, { ...at(7), terrain: 'mountain' }, { ...at(8), terrain: 'mountain' }] });
  toTitan(m);
  for (const q of [6, 7, 8, 9]) m.apply('titan', { type: 'move', unit: 'titan', path: [at(q)] });
  assert.equal(m.view('titan').own.actionsLeft.titan, 0.5);
  assert(!m.legalMoves('titan').some((x) => x.type === 'pickUp'));
});

test('a long search has to fit into one turn', () => {
  // Three steps, then a search of four: never in one turn of six, so it needs two.
  const search = { type: 'interact', sites: { ids: ['goal'] }, count: 1, cost: 4 };
  const play = (limit) => {
    const m = game(sequence(search), { sites: [site('goal', 'town', 5 + 3)], limit });
    end(m);
    return m.result?.how ?? null;
  };
  assert.equal(play(1), 'time');
  assert.equal(play(2), null);
});

test('points in hand still count when an event cuts every later turn', () => {
  const events = [{ id: 'trap', after: [], trigger: { type: 'siteEntered', site: 'gate', by: 'titan' }, effects: [{ type: 'shift', lever: 'titanActions', by: -3 }] }];
  const search = { type: 'interact', sites: { ids: ['goal'] }, count: 1, cost: 4 };
  const m = game(sequence(search), { sites: [site('gate', 'district', 6), site('goal', 'town', 7)], events });
  toTitan(m);
  for (const q of [6, 7]) m.apply('titan', { type: 'move', unit: 'titan', path: [at(q)] });
  m.apply('titan', { type: 'interact', unit: 'titan', site: 'goal' });
  assert.deepEqual(m.result, { winner: 'titan', how: 'path', round: 1 });
});

test('the step that makes it too late ends the match, not the end of the turn', () => {
  const m = game(sequence(reach('goal')), { sites: [site('goal', 'town', 5 + 18)], limit: 3 });
  toTitan(m);
  m.apply('titan', { type: 'move', unit: 'titan', path: [at(4)] });
  assert.deepEqual(m.result, { winner: 'alliance', how: 'time', round: 1 });
});

test('one load settles one errand, even when two go to the same place', () => {
  const sites = [site('a', 'town', 9), site('b', 'town', 6), site('home', 'town', 7)];
  const carry = (from) => ({ type: 'carry', from, to: 'home' });
  const m = game({ type: 'anyOf', need: 2, plans: [step(carry('a'), 1), step(carry('b'), 2)] }, { sites });
  toTitan(m);
  const go = (type, where) => m.apply('titan', { type, unit: 'titan', ...(type === 'move' ? { path: [at(where)] } : { site: where }) });
  go('move', 6);
  go('pickUp', 'b');
  go('move', 7);
  go('drop', 'home');
  assert.deepEqual(m.view('titan').own.steps.map((s) => s.done), [false, true]);
  assert(!m.legalMoves('titan').some((x) => x.type === 'drop'));
});
