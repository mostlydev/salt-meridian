import assert from 'node:assert/strict';
import test from 'node:test';
import formationsScenario from '../../scenarios/formations.json' with { type: 'json' };
import { createMatch } from '../../src/engine/index.ts';
import type { Scenario } from '../../src/scenario/types.ts';
import { hexKey } from '../../src/web/hex.ts';
import {
  isTypingElement,
  mapKeyToIntent,
  RevealKeyGuard,
  stepHexCursor,
  targetHexesForMode,
} from '../../src/web/keyboard.ts';
import { reachable } from '../../src/web/route.ts';

test('RevealKeyGuard blocks held and repeated Space presses until all keys are released', () => {
  const guard = new RevealKeyGuard();
  guard.onKeyDown('Enter');
  guard.enterCurtain();

  assert.equal(guard.canReveal({ key: ' ', repeat: false }), false, 'held key from prior turn must block reveal');
  guard.onKeyUp('Enter');
  assert.equal(guard.canReveal({ key: ' ', repeat: true }), false, 'key repeat must never reveal');
  assert.equal(guard.canReveal({ key: ' ', repeat: false }), true, 'fresh Space after release reveals');
});

test('mapKeyToIntent keeps reveal separate from endTurn and covers keyboard-only play', () => {
  assert.deepEqual(mapKeyToIntent({ key: ' ' }, 'curtain'), { type: 'reveal' });
  assert.equal(mapKeyToIntent({ key: 'Enter', shiftKey: true }, 'curtain'), null);
  assert.deepEqual(mapKeyToIntent({ key: 'Enter', shiftKey: true }, 'turn'), { type: 'endTurn' });
  assert.deepEqual(mapKeyToIntent({ key: 'Enter' }, 'turn'), { type: 'confirm' });
  assert.deepEqual(mapKeyToIntent({ key: '.' }, 'turn'), { type: 'cycleTarget', delta: 1 });
  assert.deepEqual(mapKeyToIntent({ key: ',' }, 'turn'), { type: 'cycleTarget', delta: -1 });
  assert.deepEqual(mapKeyToIntent({ key: 'Tab' }, 'turn'), { type: 'nextUnit', reverse: false });
  assert.deepEqual(mapKeyToIntent({ key: 'm' }, 'turn'), { type: 'instantMark' });
  assert.deepEqual(mapKeyToIntent({ key: 't' }, 'turn'), { type: 'setMode', mode: 'transfer' });
  assert.deepEqual(mapKeyToIntent({ key: '?' }, 'turn'), { type: 'toggleHelp' });
});

test('isTypingElement ignores shortcuts inside visible form controls, not hidden overlays', () => {
  assert.equal(isTypingElement({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isTypingElement({ tagName: 'SELECT' } as unknown as EventTarget), true);
  assert.equal(
    isTypingElement({ tagName: 'SELECT', closest: () => ({}) } as unknown as EventTarget),
    false,
    'hidden setup select must never swallow Tab during play',
  );
  assert.equal(isTypingElement({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget), true);
  assert.equal(isTypingElement({ tagName: 'BUTTON' } as unknown as EventTarget), false);
});

test('stepHexCursor steps across flat-top hexes and stays within map bounds', () => {
  const valid = new Set([hexKey({ q: 2, r: 2 }), hexKey({ q: 3, r: 2 }), hexKey({ q: 2, r: 1 })]);
  assert.deepEqual(stepHexCursor({ q: 2, r: 2 }, 'ArrowRight', valid), { q: 3, r: 2 });
  assert.deepEqual(stepHexCursor({ q: 2, r: 2 }, 'ArrowUp', valid), { q: 2, r: 1 });
  assert.deepEqual(stepHexCursor({ q: 2, r: 2 }, 'ArrowLeft', valid), { q: 2, r: 2 });
});

test('targetHexesForMode returns valid move destinations for real formations scenario', () => {
  const match = createMatch(formationsScenario as unknown as Scenario, { seed: 5 });
  const view = match.view('humans');
  const legal = match.legalMoves('humans');
  const mover = legal.find((m) => m.type === 'move');
  assert.ok(mover && mover.type === 'move');
  const targets = targetHexesForMode(legal, view, 'move', mover.unit);
  assert.ok(targets.length > 0);
});

test('move targets can all be acted on', () => {
  for (const seat of ['titan', 'humans'] as const) {
    const match = createMatch(formationsScenario as unknown as Scenario, { seed: 5 });
    while (match.active !== seat) match.apply(match.active!, { type: 'endTurn' });
    const view = match.view(seat), legal = match.legalMoves(seat);
    for (const unit of view.units.filter((u) => u.seat === seat)) {
      const reach = reachable(view, legal, unit.id);
      const targets = targetHexesForMode(legal, view, 'move', unit.id);
      for (const h of targets) {
        const enemy = legal.some((m) => m.type === 'attack' && m.unit === unit.id &&
          view.units.some((u) => u.id === m.target && hexKey(u.at) === hexKey(h)));
        assert.ok(enemy || reach.has(hexKey(h)), `${unit.kind} cannot act on ${hexKey(h)}`);
      }
      if (reach.size > 0) assert.ok(targets.length > 0);
    }
  }
});

test('keyboard launch skips a friendly ship but permits a return to a carrier', () => {
  const s = structuredClone(formationsScenario) as unknown as Scenario;
  const wing = s.units.find((u) => u.kind === 'aircraft')!;
  const ship = s.units.find((u) => u.kind === 'ship')!;
  const carrier = s.units.find((u) => u.kind === 'carrier')!;
  wing.at = { q: 14, r: 2 };
  ship.at = { q: 15, r: 2 };
  carrier.at = { q: 13, r: 2 };
  const m = createMatch(s, { seed: 12 });
  const legal = m.legalMoves('humans');
  const targets = targetHexesForMode(legal, m.view('humans'), 'move', wing.id).map(hexKey);
  assert.ok(!targets.includes(hexKey(ship.at)));
  assert.ok(targets.includes(hexKey(carrier.at)));
  m.apply('humans', { type: 'move', unit: wing.id, path: [carrier.at] });
  assert.equal(m.view('humans').units.find((u) => u.id === wing.id)?.aboard, carrier.id);
  const transfers = targetHexesForMode(m.legalMoves('humans'), m.view('humans'), 'transfer', wing.id);
  assert.ok(transfers.length > 0);
  assert.ok(transfers.every((hex) => hexKey(hex) !== hexKey(carrier.at)));
});
