import assert from 'node:assert/strict';
import test from 'node:test';
import firstScenario from '../../scenarios/first.json' with { type: 'json' };
import formationsScenario from '../../scenarios/formations.json' with { type: 'json' };
import { chooseMove } from '../../src/bots/index.ts';
import { createMatch } from '../../src/engine/index.ts';
import type { Scenario } from '../../src/scenario/types.ts';
import { HotSeatController } from '../../src/web/hotseat.ts';
import { createStubMatch } from '../../src/web/stubMatch.ts';

test('curtain hides active view and sightings until Reveal Turn is called', () => {
  const ctrl = new HotSeatController();
  const match = createStubMatch();
  const snap1 = ctrl.startMatch(match, {
    titan: 'human',
    humans: 'human',
    flyer: 'bot',
    burrower: 'bot',
  });

  assert.equal(snap1.phase, 'curtain');
  assert.equal(snap1.pendingSeat, 'titan');
  assert.equal(snap1.view, null, 'view must be null during curtain');
  assert.equal(snap1.recentSightings.length, 0, 'sightings must be hidden during curtain');

  const snap2 = ctrl.revealTurn();
  assert.equal(snap2.phase, 'turn');
  assert.ok(snap2.view !== null);
  assert.equal(snap2.view.seat, 'titan');
  assert.ok(snap2.recentSightings.length > 0);
  assert.ok(snap2.legalMoves.length > 0);
});

test('ending a human turn wipes private view immediately before next seat curtain', () => {
  const ctrl = new HotSeatController();
  const match = createStubMatch();
  ctrl.startMatch(match, {
    titan: 'human',
    humans: 'human',
    flyer: 'bot',
    burrower: 'bot',
  });
  ctrl.revealTurn();

  const afterEnd = ctrl.applyHumanMove({ type: 'endTurn' });
  assert.equal(afterEnd.phase, 'curtain');
  assert.equal(afterEnd.pendingSeat, 'humans');
  assert.equal(afterEnd.view, null, 'previous seat view must be wiped');
  assert.equal(afterEnd.legalMoves.length, 0);

  const humansTurn = ctrl.revealTurn();
  assert.equal(humansTurn.phase, 'turn');
  assert.equal(humansTurn.view?.seat, 'humans');
});

test('bot seats advance automatically between human turns', () => {
  const ctrl = new HotSeatController();
  const match = createStubMatch();
  ctrl.startMatch(match, {
    titan: 'human',
    humans: 'bot',
    flyer: 'bot',
    burrower: 'bot',
  });
  ctrl.revealTurn();

  const next = ctrl.applyHumanMove({ type: 'endTurn' });
  assert.equal(next.phase, 'curtain');
  assert.equal(next.pendingSeat, 'titan');
  assert.equal(next.round, 2, 'bots should have played their turns and advanced to round 2');
});

test('real engine and bots run a full hot-seat handoff cycle on scenarios/first.json', () => {
  let s = 12345;
  const rng = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const ctrl = new HotSeatController((view, legal) => chooseMove(view, [...legal], 'mixed', rng));
  const match = createMatch(firstScenario as unknown as Scenario, { seed: 42 });
  const init = ctrl.startMatch(match, {
    titan: 'human',
    humans: 'human',
    flyer: 'bot',
    burrower: 'bot',
  });
  assert.equal(init.phase, 'curtain');
  assert.equal(init.view, null);
  assert.equal(init.pendingSeat, 'humans');

  const humans = ctrl.revealTurn();
  assert.equal(humans.phase, 'turn');
  assert.equal(humans.view?.seat, 'humans');
  assert.ok(humans.legalMoves.length > 0);

  const toTitan = ctrl.applyHumanMove({ type: 'endTurn' });
  assert.equal(toTitan.phase, 'curtain');
  assert.equal(toTitan.view, null);
  assert.equal(toTitan.pendingSeat, 'titan');

  const titan = ctrl.revealTurn();
  assert.equal(titan.phase, 'turn');
  assert.equal(titan.view?.seat, 'titan');
  assert.equal(titan.view?.own.markedUnit, undefined);
});

test('G4 formations scenario exposes strength, sortie, and recon privately with clean curtain wipe', () => {
  let s = 999;
  const rng = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const ctrl = new HotSeatController((view, legal) => chooseMove(view, [...legal], 'mixed', rng));
  const match = createMatch(formationsScenario as unknown as Scenario, { seed: 77 });
  ctrl.startMatch(match, {
    titan: 'human',
    humans: 'human',
    flyer: 'bot',
    burrower: 'bot',
  });
  const humans = ctrl.revealTurn();
  assert.equal(humans.view?.formations, true);
  const humanUnits = humans.view?.units.filter((u) => u.seat === 'humans') ?? [];
  assert.ok(humanUnits.some((u) => u.strength !== undefined && u.strength >= 1 && u.strength <= 5));
  assert.ok(humans.view?.own.recon !== undefined);

  const curtain = ctrl.applyHumanMove({ type: 'endTurn' });
  assert.equal(curtain.phase, 'curtain');
  assert.equal(curtain.view, null);

  const titan = ctrl.revealTurn();
  assert.equal(titan.view?.seat, 'titan');
  assert.equal(titan.view?.own.recon, undefined, 'recon clue must stay private to humans');
});
