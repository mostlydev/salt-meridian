/** Run the same deals and seeds against three baselines and one additional policy. */
import { readFileSync } from 'node:fs';
import { createMatch, randomSource } from '../engine/index.ts';
import { chooseMove } from '../bots/index.ts';
import { intercept } from '../bots/intercept.ts';
import { parseArgs } from 'node:util';
import { checkScenario } from '../scenario/check.ts';
import type { Scenario } from '../scenario/types.ts';

const { positionals } = parseArgs({ allowPositionals: true });
const [file = 'scenarios/formations.json', count = '30', start = '1'] = positionals;
const runs = Number(count),
  first = Number(start);
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10000 || !Number.isSafeInteger(first))
  throw Error('Expected scenario path, 1–10000 seeds per deal, first seed');
const scenario: Scenario = JSON.parse(readFileSync(file, 'utf8'));
if (!scenario.formations || !checkScenario(scenario).ok) throw Error('Expected a valid formation scenario');
const results = [];
for (const style of ['ignore', 'mixed', 'swat', 'intercept'] as const) {
  let wins = 0,
    swats = 0,
    games = 0,
    weighted = 0,
    total = 0;
  const rates: Record<string, number> = {};
  for (const deal of scenario.deals) {
    let won = 0;
    for (let seed = first; seed < first + runs; seed++) {
      const match = createMatch(scenario, { deal: deal.id, seed });
      const rand = randomSource(seed ^ 0x7a3d52b1);
      for (let n = 0; match.active; n++) {
        if (n > 8000) throw Error('Move budget exceeded');
        const seat = match.active,
          moves = match.legalMoves(seat);
        const v = match.view(seat);
        const m =
          moves.length === 1
            ? moves[0]!
            : style === 'intercept'
              ? intercept(v, moves, rand)
              : chooseMove(v, moves, style, rand);
        if (
          seat === 'titan' &&
          m.type === 'attack' &&
          v.units.some((u) => u.id === m.target && u.seat === 'humans')
        )
          swats++;
        match.apply(seat, m);
      }
      if (match.result?.winner === 'titan') won++;
      games++;
    }
    rates[deal.id] = won / runs;
    wins += won;
    weighted += (deal.weight * won) / runs;
    total += deal.weight;
  }
  results.push({ style, wins, games, weightedRate: weighted / total, swatsPerGame: swats / games, rates });
}
console.log(JSON.stringify({ scenario: scenario.id, first, runs, results }, null, 2));
