import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, loadMatch } from '../../src/engine/index.ts';
import { abilities } from '../../src/engine/abilities.ts';
import example from '../../scenarios/last-watch.json' with { type: 'json' };

const at = (q) => ({ q, r: 3 });
function match({ classic = false, lose = [], start = 3, carrier = true } = {}) {
  const s = structuredClone(example);
  s.formations = !classic;
  s.levers.squadsPerRound = classic ? 1 : 0;
  s.levers.squadCap = 3;
  s.map = {
    width: 32,
    height: 24,
    base: 'plains',
    tiles: [19, 20, 21, 22].map((q) => ({ ...at(q), terrain: 'sea' })),
    sites: [3, 14].map((q) => ({ id: 'base' + q, name: 'Field ' + q, kind: 'base', at: at(q) })),
  };
  s.units = [
    ...['titan', 'flyer', 'burrower'].map((seat, i) => ({ id: seat, kind: seat, seat, at: at(5 + 3 * i) })),
    { id: 'wing', kind: 'aircraft', seat: 'humans', at: at(start), strength: 3 },
    { id: 'ship', kind: 'carrier', seat: 'humans', at: at(20) },
    { id: 'tank', kind: 'tank', seat: 'humans', at: at(4), strength: 2 },
    { id: 'second', kind: 'tank', seat: 'humans', at: at(4), strength: 4 },
  ];
  if (!carrier) s.units = s.units.filter((u) => u.kind !== 'carrier');
  s.events = lose.map((q) => ({
    id: 'loss' + q,
    title: 'Loss',
    after: [],
    trigger: { type: 'round', round: 2 },
    effects: [{ type: 'damageSite', site: 'base' + q }],
  }));
  // A mission the Titan could finish at any time, so these matches run on.
  for (const p of s.paths)
    if (p.seat === 'titan')
      p.plan = { type: 'step', step: { id: 'near', privateText: 'Reach it.', tell: 'None.', condition: { type: 'reach', sites: { ids: ['base3'] }, count: 1 } } };
  return createMatch(s, { seed: 2 });
}
const view = (m) => m.view('humans');
const legal = (m) => m.legalMoves('humans');
const wing = (m) => view(m).units.find((x) => x.id === 'wing');
const next = (m) => {
  do m.apply(m.active, { type: 'endTurn' });
  while (m.active && m.active !== 'humans');
};
const move = (m, unit, q) => m.apply('humans', { type: 'move', unit, path: [at(q)] });
const ferry = (m, q) => m.apply('humans', { type: 'transfer', unit: 'wing', to: at(q) });
const reason = (m, id, mode) => abilities(view(m), legal(m), id).find((a) => a.mode === mode).reason;

test('two unarmed turns off the board, no research, no replacement, private manifest, reproducible arrival', () => {
  for (const classic of [true, false]) {
    const m = match({ classic });
    assert.equal(reason(m, 'wing', 'transfer'), null);
    assert.throws(() => ferry(m, 3), /Illegal/);
    assert.throws(() => ferry(m, 11), /Illegal/);
    ferry(m, 14);
    for (let i = 0; i < 2; i++) {
      assert.equal(view(m).own.transfers[0].readyRound, 3);
      assert.equal(wing(m), undefined);
      assert.equal(view(m).units.filter((x) => x.kind === 'aircraft').length, 0);
      assert(!legal(m).some((x) => x.unit === 'wing'));
      assert.throws(() => m.apply('humans', { type: 'mark', unit: 'wing' }), /Illegal/);
      for (const seat of ['titan', 'flyer', 'burrower']) {
        assert.equal(m.view(seat).own.transfers, undefined);
        assert(!m.view(seat).sightings.some((s) => s.text.includes('Ferry')));
      }
      assert.deepEqual(view(loadMatch(m.save())), view(m));
      next(m);
    }
    assert.equal(view(m).round, 3);
    assert.deepEqual(wing(m).at, at(14));
    assert.equal(view(m).own.actionsLeft.wing, 6);
    assert.equal(view(m).own.samples.banked, 0);
    if (!classic) assert.equal(wing(m).strength, 3);
  }
});
test('a moving deck receives its transfer, carries landed wings and releases them on launch', () => {
  const m = match();
  ferry(m, 20);
  move(m, 'ship', 21);
  assert.deepEqual(view(m).own.transfers[0].to, at(21));
  next(m);
  move(m, 'ship', 22);
  next(m);
  assert.equal(wing(m).aboard, 'ship');
  assert.deepEqual(wing(m).at, at(22));
  move(m, 'ship', 21);
  assert.deepEqual(wing(m).at, at(21));
  assert.equal(view(m).own.actionsLeft.wing, 6);
  move(m, 'wing', 22);
  assert.equal(wing(m).aboard, undefined);
  move(m, 'ship', 20);
  assert.deepEqual(wing(m).at, at(22));
  for (const q of [21, 20]) move(m, 'wing', q);
  assert.equal(wing(m).aboard, 'ship');
  move(m, 'ship', 19);
  assert.deepEqual(wing(m).at, at(19));
  ferry(m, 3);
  next(m);
  next(m);
  assert.deepEqual(wing(m).at, at(3));
});
test('a destroyed airfield diverts to the nearest live deck', () => {
  const m = match({ lose: [14] });
  ferry(m, 14);
  next(m);
  next(m);
  assert.equal(wing(m).aboard, 'ship');
  assert(view(m).sightings.some((s) => s.text.includes('diverted')));
});
test('ability reasons follow the active unit, AP, strength, cooldown and private flight orders', () => {
  const m = match({ start: 4 });
  assert.match(reason(m, 'wing', 'transfer'), /Land/);
  assert.match(reason(m, 'tank', 'barrage'), /strength 3/);
  assert.match(reason(m, 'tank', 'merge'), /exceeds/);
  assert.equal(reason(m, 'second', 'barrage'), null);
  move(m, 'second', 3);
  assert.match(reason(m, 'second', 'barrage'), /full/);
  move(m, 'wing', 3);
  assert.equal(reason(m, 'wing', 'transfer'), null);
  m.apply('humans', { type: 'mark', unit: 'wing' });
  assert.match(reason(m, 'wing', 'transfer'), /research/);
  assert.throws(() => ferry(m, 14), /Illegal/);
  m.apply(
    'humans',
    legal(m).find((x) => x.type === 'attack' && x.unit === 'wing'),
  );
  next(m);
  assert.match(reason(m, 'wing', 'transfer'), /Refuelling/);
  m.apply('humans', { type: 'endTurn' });
  const surge = m.legalMoves('titan').find((x) => x.type === 'breath');
  m.apply('titan', surge);
  next(m);
  m.apply('humans', { type: 'endTurn' });
  assert.match(
    abilities(m.view('titan'), m.legalMoves('titan'), 'titan').find((a) => a.mode === 'breath').reason,
    /Ready in/,
  );
});

test('loss of every landing site clears the manifest and reports the loss to humans only', () => {
  const m = match({ carrier: false, lose: [3, 14] });
  ferry(m, 14);
  next(m);
  next(m);
  assert.deepEqual(view(m).own.transfers, []);
  assert.equal(wing(m), undefined);
  assert(view(m).sightings.some((s) => s.text.includes('Squadron lost')));
  assert(!m.view('titan').sightings.some((s) => s.text.includes('Squadron lost')));
});

test('transfers close when the flight cannot arrive in time', () => {
  const m = match();
  while (m.active && view(m).round < view(m).publicLevers.roundLimit - 2) next(m);
  assert.equal(reason(m, 'wing', 'transfer'), null);
  next(m);
  assert.match(reason(m, 'wing', 'transfer'), /Too late/);
  assert.throws(() => ferry(m, 14), /Illegal/);
});
