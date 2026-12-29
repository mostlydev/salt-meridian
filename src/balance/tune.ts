import type { LeverId, Levers, Scenario } from '../scenario/types.ts';
import { LEVERS, TARGETS } from '../scenario/catalogue.ts';
import { checkScenario } from '../scenario/check.ts';
import { seeded } from '../generate/random.ts';
import { simulate, STYLES, type BalanceReport, type Pool } from './simulate.ts';

/** How far a report is from the targets. Zero means every target is met. */
export function distanceFromTargets(r: BalanceReport): number {
  const outside = (x: number, [lo, hi]: readonly [number, number]) => Math.max(0, lo - x, x - hi);
  const deals = Object.values(r.byDeal);
  const style = Math.max(...STYLES.map(s => r.byStyle[s].titan - STYLES.filter(x => x !== s).reduce((a, x) => a + r.byStyle[x].titan, 0) / (STYLES.length - 1)));
  return 2 * outside(r.overall.titan, TARGETS.titanWinOverall)
    + deals.reduce((a, d) => a + outside(d.titan, TARGETS.titanWinPerDeal), 0) / deals.length * 3
    + Math.max(0, style - TARGETS.maxStyleAdvantage)
    + Math.max(0, r.timeoutShareOfAllianceWins - TARGETS.maxTimeoutShare) * .5;
}

/** Changes levers only, never the map, story or paths. samplesNeeded stays put: paths depend on it. */
export function withLevers(scenario: Scenario, levers: Levers): Scenario { return { ...scenario, levers }; }

export interface TuneResult { scenario: Scenario; report: BalanceReport; tried: number; changes: Partial<Record<LeverId, [number, number]>>; score: number }

export async function tune(scenario: Scenario, options: { pool: Pool; seed?: number; steps?: number; batch?: number; matches?: number; finalMatches?: number; log?: (line: string) => void }): Promise<TuneResult> {
  const random = seeded(options.seed ?? 1); const ids = (Object.keys(LEVERS) as LeverId[]).filter(l => l !== 'samplesNeeded');
  const quick = options.matches ?? 30; const seen = new Set<string>(); let tried = 0;
  const measure = async (levers: Levers, matches: number, seed = options.seed ?? 1) => { const report = await simulate(withLevers(scenario, levers), { matches, seed, pool: options.pool }); return { levers, report, score: distanceFromTargets(report) }; };
  let best = await measure(scenario.levers, quick);
  for (let step = 0; step < (options.steps ?? 40) && best.score > 0; step++) {
    const batch: Levers[] = [];
    for (let guard = 0; batch.length < (options.batch ?? 8) && guard < 200; guard++) {
      const next = { ...best.levers };
      // Early on push the losing side hard; later make small moves
      const size = step < 12 ? 3 : 1;
      for (let i = random.int(1, 3); i > 0; i--) {
        const id = random.pick(ids); const l = LEVERS[id]; const off = best.report.overall.titan - .5;
        const helps = l.raises === 'titan' ? 1 : l.raises === 'alliance' ? -1 : 0;
        const way = helps && Math.abs(off) > .1 && random.next() < .8 ? -Math.sign(off) * helps : random.next() < .5 ? -1 : 1;
        next[id] = Math.min(l.max, Math.max(l.min, next[id] + way * l.step * random.int(1, size)));
      }
      const k = JSON.stringify(next); if (seen.has(k)) continue; seen.add(k);
      if (checkScenario(withLevers(scenario, next)).ok) batch.push(next);
    }
    if (!batch.length) break;
    const results = []; for (const l of batch) results.push(await measure(l, quick));
    tried += results.length; const top = results.sort((a, b) => a.score - b.score)[0]!;
    if (top.score < best.score) { best = top; options.log?.(`step ${step + 1}: score ${top.score.toFixed(3)}, Titan ${(top.report.overall.titan * 100).toFixed(0)}%`); }
  }
  // Evaluate on seeds not used to select the levers.
  const firstUnseen = (options.seed ?? 1) + Math.ceil(quick / STYLES.length);
  const final = await measure(best.levers, options.finalMatches ?? TARGETS.minMatches, firstUnseen);
  const changes = Object.fromEntries(ids.filter(i => final.levers[i] !== scenario.levers[i]).map(i => [i, [scenario.levers[i], final.levers[i]]]));
  return { scenario: withLevers(scenario, final.levers), report: final.report, tried, changes, score: final.score };
}
