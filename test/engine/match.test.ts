import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, loadMatch } from '../../src/engine/index.ts';
import { startingLevers } from '../../src/scenario/catalogue.ts';
import { fromColRow } from '../../src/scenario/hex.ts';
import first from '../fixtures/small.json' with { type: 'json' };

function fixture() {
  const sc = structuredClone(first);
  sc.levers = startingLevers();
  sc.map = {
    width: 32,
    height: 24,
    base: 'plains',
    tiles: [],
    sites: [
      { id: 'dock', kind: 'base', name: 'Port', at: { q: 4, r: 4 } },
      { id: 'd', kind: 'district', name: 'City', at: { q: 6, r: 4 } },
      // Far from the action, so the Titan's mission stays possible.
      ...Array.from({ length: 14 }, (_, i) => ({ id: 'far' + i, kind: 'district', name: 'Far ' + i, at: fromColRow(8 + i, 22) })),
    ],
  };
  sc.map.tiles.push({ q: 6, r: 4, terrain: 'city' });
  sc.units = ['humans', 'titan', 'flyer', 'burrower'].map((seat, i) => ({
    seat,
    id: seat,
    kind: i ? seat : 'aircraft',
    at: i < 2 ? { q: 4 + i, r: 4 } : fromColRow(26, 10 + i),
  }));
  sc.deals = [
    {
      id: 'x',
      weight: 1,
      paths: { humans: 'close', titan: 'ruin', flyer: 'flyershrine', burrower: 'burrowershrine' },
      events: [],
    },
  ];
  sc.events = [];
  return sc;
}
const end = (m) => m.apply(m.active, { type: 'endTurn' });
test('hot seat, satellite coverage, secrecy, negative axial rows and save replay', () => {
  const m = createMatch(fixture(), { seed: 7 });
  assert.equal(m.view('humans').units.length, 4);
  assert.equal(m.view('titan').units.length, 2);
  assert(m.view('titan').tiles.some((t) => t.r < 0));
  const before = m.view('titan');
  m.apply('humans', { unit: 'humans', type: 'mark' });
  assert.deepEqual(m.view('titan'), before);
  const saved = m.save();
  assert.throws(() => m.apply('titan', { type: 'endTurn' }));
  assert.equal(saved, m.save());
  const attack = m.legalMoves('humans').find((x) => x.type === 'attack');
  m.apply('humans', attack);
  for (let i = 0; i < 4; i++) end(m);
  assert.equal(m.view('humans').own.samples.banked, 1);
  assert(!m.legalMoves('humans').some((x) => x.type === 'mark'));
  assert.deepEqual(loadMatch(m.save()).view('humans'), m.view('humans'));
});
test('trampling, single-fire story chains and clock', () => {
  const sc = fixture();
  sc.events = [
    {
      id: 'first',
      after: [],
      trigger: { type: 'siteEntered', by: 'titan', site: 'd' },
      effects: [{ type: 'shift', lever: 'titanSight', by: 12 }],
    },
    {
      id: 'chain',
      after: ['first'],
      trigger: { type: 'eventFired', event: 'first', delay: 0 },
      effects: [{ type: 'announce', to: ['flyer'], text: 'Signal' }],
    },
  ];
  const m = createMatch(sc, { seed: 7 });
  end(m);
  m.apply('titan', { type: 'move', unit: 'titan', path: [{ q: 6, r: 4 }] });
  assert.equal(m.view('titan').own.steps[0].progress, 1);
  assert.equal(m.view('titan').publicLevers.titanSight, 8);
  assert.equal(m.view('titan').own.actionsLeft.titan, 4);
  while (m.active) end(m);
  assert.equal(m.result.how, 'time');
  assert.equal(m.view('flyer').sightings.filter((s) => s.text === 'Signal').length, 1);
  assert(!m.view('humans').sightings.some((s) => s.text === 'Signal'));
  assert.deepEqual(loadMatch(m.save()).result, m.result);
});
test('swatting a researcher and swatting a decoy look identical to the Titan', () => {
  const games = [true, false].map((mark) => {
    const m = createMatch(fixture(), { seed: 3 });
    if (mark) m.apply('humans', { type: 'mark', unit: 'humans' });
    m.apply(
      'humans',
      m.legalMoves('humans').find((x) => x.type === 'attack'),
    );
    end(m);
    const moves = m.legalMoves('titan');
    const before = m.view('titan');
    m.apply(
      'titan',
      moves.find((x) => x.type === 'attack'),
    );
    const after = m.view('titan');
    end(m);
    end(m);
    end(m);
    assert.equal(m.view('humans').own.samples.banked, 0);
    return { moves, before, after };
  });
  assert.deepEqual(games[0], games[1]);
});
test('contact identities expire when a monster tunnels', () => {
  const m = createMatch(fixture(), { seed: 2 });
  const track = () => m.view('humans').units.find((u) => u.seat === 'burrower');
  const first = track();
  end(m);
  end(m);
  end(m);
  const stance = (stance) => m.apply('burrower', { type: 'stance', unit: 'burrower', stance });
  stance('tunnel');
  assert.equal(track(), undefined);
  m.apply(
    'burrower',
    m.legalMoves('burrower').find((x) => x.type === 'move'),
  );
  const stamp = m.view('humans').lastSeen[0];
  assert.deepEqual(stamp.at, first.at);
  stance('surface');
  assert.notEqual(track().id, first.id);
  assert.notDeepEqual(track().at, stamp.at);
});
test('weapon is public for a response turn and wounds after the next Titan turn', () => {
  const sc = fixture();
  sc.levers.samplesNeeded = 2;
  const path = sc.paths.find((p) => p.id === 'close');
  path.reward.site = 'dock';
  const match = createMatch(sc, { seed: 2 });
  const turn = () => {
    for (let i = 0; i < 4; i++) end(match);
  };
  for (let i = 0; i < 2; i++) {
    match.apply('humans', { type: 'mark', unit: 'humans' });
    match.apply(
      'humans',
      match.legalMoves('humans').find((x) => x.type === 'attack'),
    );
    turn();
    assert.equal(match.view('humans').own.samples.banked, i + 1);
    assert.equal(match.view('titan').launcher, null);
    turn();
  }
  assert.equal(match.view('titan').launcher.firesAfterRound, 6);
  turn();
  const health = () => match.view('titan').units.find((u) => u.seat === 'titan').health;
  assert.equal(health(), sc.levers.titanHealth);
  end(match);
  end(match);
  assert.equal(health(), sc.levers.titanHealth - sc.levers.weaponDamage);
  const shot = match.view('humans').sightings.at(-1).combat;
  assert.equal(shot.kind, 'weapon');
  assert.equal(shot.hits[0].damage, sc.levers.weaponDamage);
  assert.equal(shot.hits[0].remaining, health());
  assert.equal(match.view('humans').launcher, null);
});
test('carrier loss strands an out-of-range flight and replay retains original inputs', () => {
  const sc = fixture();
  sc.map.sites = sc.map.sites.filter((x) => x.kind !== 'base');
  sc.units.push({ id: 'ship', seat: 'humans', kind: 'carrier', at: { q: 5, r: 5 } });
  sc.map.tiles.push({ q: 5, r: 5, terrain: 'sea' });
  const m = createMatch(sc, { seed: 7 });
  end(m);
  const target = m.view('titan').units.find((u) => u.kind === 'carrier').id;
  for (let i = 0; i < 3; i++) m.apply('titan', { type: 'attack', unit: 'titan', target });
  end(m);
  end(m);
  end(m);
  assert.equal(m.view('humans').units.find((u) => u.id === 'humans').stranded, true);
  assert(!m.legalMoves('humans').some((x) => x.unit === 'humans'));
  sc.deals = [];
  assert.deepEqual(loadMatch(m.save()).view('humans'), m.view('humans'));
});
test('the hot-seat replay cursor still advances past 80 sightings', () => {
  const sc = fixture();
  // A mission it could finish at any time, so the match runs on.
  sc.paths.find((p) => p.id === 'ruin').plan = {
    type: 'step',
    step: { id: 'near', privateText: 'Reach it.', tell: 'None.', condition: { type: 'reach', sites: { ids: ['dock'] }, count: 1 } },
  };
  const m = createMatch(sc, { seed: 4 });
  for (let round = 0; round < 15; round++) {
    end(m);
    for (let n = 0; n < 6; n++)
      m.apply('titan', { type: 'move', unit: 'titan', path: [{ q: 5, r: n % 2 ? 4 : 3 }] });
    end(m);
    end(m);
    end(m);
  }
  const log = m.view('humans').sightings;
  assert.equal(log.length, 90);
  assert.equal(log.at(-1).round, 15);
});

test('both allied kaiju deal health damage, and wrecking a district reports a destroyed site', () => {
  const sc = fixture();
  sc.units[2].at = { q: 5, r: 5 };
  sc.units[3].at = { q: 5, r: 3 };
  const m = createMatch(sc, { seed: 7 });
  end(m);
  m.apply('titan', { type: 'attackSite', site: 'd', unit: 'titan' });
  assert.equal(m.view('titan').sightings.at(-1).combat.hits[0].kind, 'site');
  end(m);
  for (const seat of ['flyer', 'burrower']) {
    const damage = m.view(seat).own.attackDamage;
    m.apply(
      seat,
      m.legalMoves(seat).find((x) => x.type === 'attack'),
    );
    assert.equal(m.view('titan').sightings.at(-1).combat.hits[0].damage, damage);
    assert.equal(damage, sc.levers.allyAttack);
    end(m);
  }
});

test('public targeting gives distant allies a location without a health reading', () => {
  const sc = fixture();
  sc.events.push({
    id: 'flare',
    title: 'Flare',
    after: [],
    trigger: { type: 'round', round: 1 },
    effects: [{ type: 'bonus', seat: 'humans', bonus: 'target', uses: 1 }],
  });
  const m = createMatch(sc, { seed: 2 });
  const shot = m.legalMoves('humans').find((x) => x.type === 'useBonus');
  m.apply('humans', shot);
  assert.equal(m.view('humans').sightings.at(-1).combat.hits[0].damage, 1);
  assert.deepEqual(m.view('flyer').sightings.at(-1).combat, { kind: 'target', tiles: [shot.at], hits: [] });
});
