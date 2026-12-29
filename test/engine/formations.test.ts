import { abilities } from '../../src/engine/abilities.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, loadMatch } from '../../src/engine/index.ts';
import { chooseMove } from '../../src/bots/index.ts';
import { startingLevers } from '../../src/scenario/catalogue.ts';
import first from '../fixtures/small.json' with { type: 'json' };

const at = (q) => ({ q, r: 4 });
const squad = (id, kind, q, strength = 5) => ({ id, seat: 'humans', kind, at: at(q), strength });
function game(...formations) {
  const sc = structuredClone(first);
  sc.formations = true;
  sc.levers = { ...startingLevers(), squadsPerRound: 0 };
  sc.map = {
    width: 32,
    height: 24,
    base: 'plains',
    tiles: [],
    sites: [{ id: 'dock', kind: 'base', name: 'Port', at: at(4) }],
  };
  sc.units = [
    ...formations,
    ...['titan', 'flyer', 'burrower'].map((seat, i) => ({ id: seat, kind: seat, seat, at: at(7 + 4 * i) })),
  ];
  sc.deals = [
    {
      id: 'x',
      weight: 1,
      paths: { humans: 'close', titan: 'ruin', flyer: 'flyershrine', burrower: 'burrowershrine' },
      events: [],
    },
  ];
  sc.events = [];
  // A mission the Titan could finish at any time, so these matches run on.
  for (const p of sc.paths)
    if (p.seat === 'titan')
      p.plan = { type: 'step', step: { id: 'near', privateText: 'Reach it.', tell: 'None.', condition: { type: 'reach', sites: { ids: ['dock'] }, count: 1 } } };
  return createMatch(sc, { seed: 1 });
}
const legal = (m) => m.legalMoves(m.active);
const play = (m, type, unit) => {
  const action = legal(m).find((a) => a.type === type && (!unit || a.unit === unit));
  assert.ok(action, type + ' ' + unit);
  m.apply(m.active, action);
};
const unit = (m, id) => m.view('humans').units.find((u) => u.id === id);
const turn = (m) => play(m, 'endTurn');
const next = (m) => {
  do {
    turn(m);
  } while (m.active !== 'humans' && m.active);
};
test('a close swat costs three fifths and a ranged swat two. Merging conserves survivors and consumes both orders', () => {
  const m = game(squad('a', 'tank', 6), squad('b', 'tank', 5));
  assert(!legal(m).some((a) => a.type === 'merge'));
  turn(m);
  for (const q of [6, 5]) {
    const target = m.view('titan').units.find((u) => u.at.q === q).id;
    m.apply('titan', { type: 'attack', unit: 'titan', target });
  }
  next(m);
  assert.deepEqual([unit(m, 'a').strength, unit(m, 'b').strength], [2, 3]);
  m.apply('humans', { type: 'merge', unit: 'a', target: 'b' });
  assert.equal(unit(m, 'a'), undefined);
  assert.equal(unit(m, 'b').strength, 5);
  assert.equal(m.view('humans').own.actionsLeft.b, 0);
  next(m);
  assert.equal(m.view('humans').units.filter((u) => u.seat === 'humans').length, 1);
  assert.equal(m.view('humans').own.actionsLeft.b, 2);
});
test('tank line costs a full order and delays just the chosen crossing', () => {
  const m = game(squad('t', 'tank', 5), squad('weak', 'tank', 6, 2), squad('jet', 'aircraft', 5));
  const moves = legal(m).filter((x) => x.type === 'barrage');
  assert.deepEqual(
    moves.map((a) => [a.unit, a.to]),
    [['t', at(6)]],
  );
  m.apply('humans', moves[0]);
  assert.equal(m.view('humans').own.actionsLeft.t, 0);
  turn(m);
  const ap = m.view('titan').own.actionsLeft.titan;
  m.apply('titan', { type: 'move', unit: 'titan', path: [at(6)] });
  assert.equal(m.view('titan').own.actionsLeft.titan, ap - 2);
  assert.deepEqual(m.view('titan').barrages, []);
});
test('coordinated fire narrows sight for one round and spends no Titan health', () => {
  for (const [q, loss] of [
    [5, 1],
    [6, 2],
  ]) {
    const m = game(squad('a', 'aircraft', q), squad('b', 'aircraft', q));
    const before = m.view('titan');
    play(m, 'attack', 'a');
    assert.equal(m.view('titan').own.suppression, 0);
    play(m, 'attack', 'b');
    turn(m);
    const v = m.view('titan');
    assert.equal(v.own.suppression, loss);
    assert.equal(v.publicLevers.titanSight, before.publicLevers.titanSight - loss);
    assert(v.tiles.filter((t) => t.visible).length < before.tiles.filter((t) => t.visible).length);
    assert.equal(unit(m, 'titan')?.health, undefined); // enemy identities are aliases
    assert.equal(
      v.units.find((u) => u.seat === 'titan').health,
      before.units.find((u) => u.seat === 'titan').health,
    );
    next(m);
    assert.equal(m.view('titan').own.suppression, 0);
    assert.equal(m.view('humans').own.recon.rounds, 1);
  }
});
test('marked and ordinary sorties have the same exposed turn, mandatory flight home, and refuel', () => {
  const run = (marked) => {
    const m = game(squad('a', 'aircraft', 6));
    if (marked) play(m, 'mark', 'a');
    play(m, 'attack', 'a');
    assert.equal(unit(m, 'a').sortie, 'returning');
    assert.equal(legal(m).length, 1);
    next(m);
    assert.equal(m.view('humans').own.samples.banked, 0);
    for (const q of [5, 4]) {
      const action = chooseMove(m.view('humans'), legal(m));
      assert.deepEqual(action, { type: 'move', unit: 'a', path: [at(q)] });
      assert.equal(legal(m).length, 2);
      m.apply('humans', action);
    }
    assert.equal(unit(m, 'a').sortie, 'refuel');
    assert(!legal(m).some((a) => a.unit === 'a'));
    assert.equal(m.view('humans').own.samples.banked, Number(marked));
    next(m);
    assert.equal(unit(m, 'a').sortie, 'ready');
    assert.deepEqual(loadMatch(m.save()).view('humans'), m.view('humans'));
    return m.view('titan');
  };
  assert.deepEqual(run(true), run(false));
});
test('only surviving sorties reveal the Titan goal, privately, after three distinct rounds', () => {
  const m = game(squad('a', 'aircraft', 6), squad('b', 'aircraft', 6), squad('c', 'aircraft', 6));
  for (const id of ['a', 'b', 'c']) {
    play(m, 'attack', id);
    assert.equal(m.view('humans').own.recon.clue, undefined);
    next(m);
  }
  assert.equal(m.view('humans').own.recon.clue, m.view('titan').own.pathTitle);
  for (const seat of ['titan', 'flyer', 'burrower']) assert.equal(m.view(seat).own.recon, undefined);
  const lost = game(squad('d', 'aircraft', 6, 2));
  play(lost, 'attack', 'd');
  turn(lost);
  play(lost, 'attack');
  next(lost);
  assert.equal(lost.view('humans').own.recon.rounds, 0);
  assert.equal(unit(lost, 'd'), undefined);
});

test('combat shows a harmless impact, then suppression. Heavy fire blocks Surge only for this round', () => {
  for (const q of [5, 6]) {
    const m = game(squad('one', 'aircraft', q), squad('two', 'aircraft', q));
    const hp = m.view('humans').units.find((u) => u.kind === 'titan').maxHealth;
    for (const [i, id] of ['one', 'two'].entries()) {
      play(m, 'attack', id);
      const human = m.view('humans'),
        titan = m.view('titan');
      assert.match(human.sightings.at(-1).text, /No damage/);
      const event = human.sightings.at(-1).combat;
      assert.deepEqual(event.hits, [{ at: at(7), kind: 'titan', damage: 0, remaining: hp }]);
      assert.equal(event.pressure, q === 6 ? 10 : 5);
      assert.equal(event.sightLost, i === 0 ? undefined : q === 6 ? 2 : 1);
      assert.deepEqual(human.own.fire, { pressure: event.pressure * (i + 1), strikes: i + 1 });
      assert.equal(titan.own.fire, undefined);
      assert.equal(titan.sightings.at(-1).combat.pressure, undefined);
      assert.equal(m.view('burrower').sightings.length, 0);
      assert.throws(() => {
        event.hits[0].remaining = 0;
      });
    }
    turn(m);
    const surge = () => legal(m).find((a) => a.type === 'breath');
    assert.equal(Boolean(surge()), q === 5);
    const button = abilities(m.view('titan'), legal(m), 'titan').find((a) => a.mode === 'breath');
    assert.equal(button.reason, q === 5 ? null : 'Suppressed by human fire this round');
    assert.deepEqual(loadMatch(m.save()).view('humans'), m.view('humans'));
    next(m);
    assert.deepEqual(m.view('humans').own.fire, { pressure: 0, strikes: 0 });
    turn(m);
    assert.ok(surge());
  }
});

test('a surge produces one ordered report with actual losses on both hexes, and swats cap overkill', () => {
  const m = game(squad('t', 'tank', 6, 2), squad('w', 'aircraft', 5), squad('b', 'tank', 8, 1));
  turn(m);
  m.apply('titan', { type: 'breath', unit: 'titan', tiles: [at(6), at(5)] });
  const report = m.view('humans').sightings.filter((s) => s.combat);
  assert.equal(report.length, 1);
  assert.deepEqual(report[0].combat, {
    kind: 'breath',
    attacker: 'titan',
    from: at(7),
    tiles: [at(6), at(5)],
    hits: [
      { kind: 'tank', at: at(6), damage: 2, remaining: 0 },
      { kind: 'aircraft', at: at(5), damage: 5, remaining: 0 },
    ],
  });
  next(m);
  turn(m);
  play(m, 'attack');
  assert.deepEqual(m.view('humans').sightings.at(-1).combat.hits, [
    { at: at(8), kind: 'tank', damage: 1, remaining: 0 },
  ]);
});

test('an observer who sees the impact but not the firing squad cannot locate it', () => {
  const m = game(squad('t', 'tank', 5));
  play(m, 'attack');
  const event = m.view('flyer').sightings.at(-1).combat;
  assert.deepEqual(event.tiles, [at(7)]);
  assert.equal(event.from, undefined);
  assert.equal(event.attacker, undefined);
  assert.equal(event.pressure, undefined);
});

test('20 pressure still blocks Surge when the scenario starts with only two hexes of sight', () => {
  const { scenario } = JSON.parse(game(squad('one', 'tank', 6), squad('two', 'tank', 6)).save());
  scenario.levers.titanSight = 2;
  const m = createMatch(scenario, { seed: 1 });
  play(m, 'attack', 'one');
  play(m, 'attack', 'two');
  turn(m);
  const view = m.view('titan');
  assert.equal(view.own.suppression, 2);
  assert.equal(view.publicLevers.titanSight, 1);
  assert.equal(view.sightings.at(-1).combat.sightLost, 1);
  assert.equal(view.units.find((u) => u.kind === 'titan').sightLost, 1);
  assert(!legal(m).some((x) => x.type === 'breath'));
});
