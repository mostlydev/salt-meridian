import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import type { MatchResult } from '../engine/api.ts';
import { runMatch, type Style } from '../bots/index.ts';
import type { Scenario } from '../scenario/types.ts';
import { TARGETS } from '../scenario/catalogue.ts';

export const STYLES: Style[] = ['ignore', 'mixed', 'swat'];
interface Job { scenario: Scenario; deal: string; style: Style; seeds: number[] }
interface Done { deal: string; style: Style; results: MatchResult[] }

const play = (j: Job): Done => ({ deal: j.deal, style: j.style, results: j.seeds.map(seed => runMatch(j.scenario, { seed, deal: j.deal, style: j.style })) });

/** Titan win rate with a 95% Wilson interval. */
export interface Rate { matches: number; titan: number; low: number; high: number }
export const rate = (wins: number, n: number): Rate => {
  if (!n) return { matches: 0, titan: 0, low: 0, high: 1 };
  const z = 1.96; const p = wins / n; const d = 1 + z * z / n;
  const mid = (p + z * z / (2 * n)) / d; const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return { matches: n, titan: p, low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
};

export interface BalanceReport {
  ok: boolean;
  /** Enough matches for the verdict to count. */
  conclusive: boolean;
  problems: string[];
  overall: Rate;
  byDeal: Record<string, Rate>;
  byStyle: Record<Style, Rate>;
  /** How matches ended, as shares of all matches. */
  endings: Record<string, number>;
  averageRounds: number;
  timeoutShareOfAllianceWins: number;
  note: string;
}

export class Pool {
  private readonly workers: Worker[] = []; private readonly idle: Worker[] = [];
  private readonly queue: Array<{ job: Job; resolve: (d: Done) => void; reject: (e: Error) => void }> = [];
  private readonly busy = new Map<Worker, { resolve: (d: Done) => void; reject: (e: Error) => void }>();
  constructor(size = Math.max(1, Math.floor(availableParallelism() / 2))) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL(import.meta.url));
      w.on('message', (m: { done?: Done; error?: string }) => {
        const t = this.busy.get(w); this.busy.delete(w); this.idle.push(w);
        if (m.done) t?.resolve(m.done); else t?.reject(new Error(m.error ?? 'Match failed'));
        this.next();
      });
      w.on('error', e => { this.busy.get(w)?.reject(e instanceof Error ? e : new Error(String(e))); this.busy.delete(w); });
      this.workers.push(w); this.idle.push(w);
    }
  }
  private next(): void {
    while (this.idle.length && this.queue.length) { const w = this.idle.pop()!; const q = this.queue.shift()!; this.busy.set(w, q); w.postMessage(q.job); }
  }
  run(job: Job): Promise<Done> { return new Promise((resolve, reject) => { this.queue.push({ job, resolve, reject }); this.next(); }); }
  async close(): Promise<void> { await Promise.all(this.workers.map(w => w.terminate())); }
}

export async function simulate(scenario: Scenario, options: { matches: number; seed?: number; pool: Pool }): Promise<BalanceReport> {
  const each = Math.max(1, Math.ceil(options.matches / STYLES.length)); const first = options.seed ?? 1;
  const jobs: Job[] = [];
  for (const d of scenario.deals) for (const style of STYLES) for (let i = 0; i < each; i += 10)
    jobs.push({ scenario, deal: d.id, style, seeds: Array.from({ length: Math.min(10, each - i) }, (_, k) => first + i + k) });
  const done = await Promise.all(jobs.map(j => options.pool.run(j)));

  const count = (list: Done[]): Rate => { const r = list.flatMap(d => d.results); return rate(r.filter(x => x.winner === 'titan').length, r.length); };
  // Deals are drawn by weight, so the overall rate is weighted the same way
  const byDeal = Object.fromEntries(scenario.deals.map(d => [d.id, count(done.filter(x => x.deal === d.id))]));
  const byStyle = Object.fromEntries(STYLES.map(s => [s, count(done.filter(x => x.style === s))])) as Record<Style, Rate>;
  const all = done.flatMap(d => d.results); const weights = scenario.deals.reduce((a, d) => a + d.weight, 0);
  const share = scenario.deals.reduce((a, d) => a + byDeal[d.id]!.titan * d.weight, 0) / weights;
  const overall = rate(share * all.length, all.length);
  const endings: Record<string, number> = {};
  for (const r of all) { const k = `${r.winner} by ${r.how}`; endings[k] = (endings[k] ?? 0) + 1 / all.length; }
  const alliance = all.filter(r => r.winner === 'alliance'); const timeout = alliance.length ? alliance.filter(r => r.how === 'time' || r.how === 'impossible').length / alliance.length : 0;

  const problems: string[] = []; const pc = (x: number) => `${Math.round(x * 100)}%`;
  const [lo, hi] = TARGETS.titanWinOverall; const [dlo, dhi] = TARGETS.titanWinPerDeal;
  if (overall.titan < lo || overall.titan > hi) problems.push(`The Titan wins ${pc(overall.titan)} overall; aim for ${pc(lo)}-${pc(hi)}.`);
  for (const d of scenario.deals) { const r = byDeal[d.id]!; if (r.titan < dlo || r.titan > dhi) problems.push(`In ${d.id} (${Object.values(d.paths).join(', ')}) the Titan wins ${pc(r.titan)}; aim for ${pc(dlo)}-${pc(dhi)}.`); }
  for (const s of STYLES) {
    const others = STYLES.filter(x => x !== s).reduce((a, x) => a + byStyle[x].titan, 0) / (STYLES.length - 1);
    if (byStyle[s].titan - others > TARGETS.maxStyleAdvantage) problems.push(`A Titan that plays "${s}" wins ${pc(byStyle[s].titan)}, against ${pc(others)} for the other styles. One style should not dominate.`);
  }
  if (timeout > TARGETS.maxTimeoutShare) problems.push(`${pc(timeout)} of alliance wins come only from the clock; aim for at most ${pc(TARGETS.maxTimeoutShare)}.`);
  const conclusive = Object.values(byDeal).every(r => r.matches >= TARGETS.minMatches);
  return {
    ok: problems.length === 0 && conclusive, conclusive, problems, overall, byDeal, byStyle, endings,
    averageRounds: all.reduce((a, r) => a + r.round, 0) / all.length, timeoutShareOfAllianceWins: timeout,
    note: 'Measured with bots. It says nothing about bluffing or fun; people have to test those.',
  };
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  port.on('message', (job: Job) => { try { port.postMessage({ done: play(job) }); } catch (e) { port.postMessage({ error: e instanceof Error ? e.message : String(e) }); } });
}
