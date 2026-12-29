import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chooseMove } from '../../src/bots/index.ts';
import { createMatch } from '../../src/engine/index.ts';
import type { Scenario } from '../../src/scenario/types.ts';
import { reachable } from '../../src/web/route.ts';

const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../scenarios/${name}.json`, import.meta.url), 'utf8')) as Scenario;

/**
 * Play real matches and compare every plan with the engine: the first steps
 * must be exactly the legal ones, and walking a route must cost what it said.
 */
for (const name of ['formations', 'first']) {
  test(`routes agree with the engine on ${name}`, () => {
    let walked = 0, longest = 0;
    const states = { returning: 0, tunnel: 0, landed: 0, sea: 0 };
    for (const seed of [1, 2, 3, 4]) {
      const scenario = read(name);
      const match = createMatch(scenario, { seed });
      let r = seed;
      const random = () => ((r = (r * 48271) % 2147483647) / 2147483647);
      for (let turn = 0; match.active && turn < 700; turn++) {
        const seat = match.active, view = match.view(seat), legal = match.legalMoves(seat);
        for (const unit of view.units.filter((u) => u.seat === seat)) {
          const plan = reachable(view, legal, unit.id);
          const near = [...plan.values()].filter((p) => p.path.length === 1).map((p) => `${p.hex.q},${p.hex.r}`);
          const steps = legal.flatMap((m) => (m.type === 'move' && m.unit === unit.id ? [`${m.path[0]!.q},${m.path[0]!.r}`] : []));
          for (const s of near) assert.ok(steps.includes(s));
          for (const s of steps) assert.ok(plan.has(s), `${unit.kind} can step to ${s}`);
        }
        const movers = view.units.filter((u) => u.seat === seat && reachable(view, legal, u.id).size > 0);
        // Flights heading home are rare and have their own rules, so take every one.
        const homeward = movers.find((u) => u.sortie === 'returning');
        const unit = homeward ?? movers[Math.floor(random() * movers.length)];
        if (unit && (homeward || turn % 4 === 0)) {
          const options = [...reachable(view, legal, unit.id).values()];
          const goal = options[Math.floor(random() * options.length)]!;
          if (unit.sortie === 'returning') states.returning++;
          if (unit.stance === 'tunnel') states.tunnel++;
          if (unit.stance === 'landed') states.landed++;
          if (unit.kind === 'titan' && goal.cost % 1) states.sea++;
          const before = view.own.actionsLeft[unit.id]!;
          // A step can end the match, when it leaves the Titan too little time.
          for (const hex of goal.path) if (match.active) match.apply(seat, { type: 'move', unit: unit.id, path: [hex] });
          if (!match.active) break;
          walked++;
          longest = Math.max(longest, goal.path.length);
          const after = match.view(seat), now = after.units.find((u) => u.id === unit.id);
          if (match.active === seat && now?.sortie !== 'refuel')
            assert.equal(after.own.actionsLeft[unit.id], before - goal.cost);
        } else match.apply(seat, legal.length === 1 ? legal[0]! : chooseMove(view, [...legal], 'mixed', random));
      }
    }
    assert.ok(walked > 50 && longest > 3, `${walked} walks, longest ${longest}`);
    if (name === 'formations')
      assert.ok(states.returning >= 5, JSON.stringify(states));
  });
}
