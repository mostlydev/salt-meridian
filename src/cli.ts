import { Pool, simulate } from './balance/simulate.ts';
import { tune } from './balance/tune.ts';
import type { Scenario } from './scenario/types.ts';
import { readFileSync } from 'node:fs';
import { assemble } from './generate/assemble.ts';
import { LEVERS, LIMITS, MOVE_COST, RULES, TARGETS } from './scenario/catalogue.ts';
import { checkScenario } from './scenario/check.ts';
import { scenarioJsonSchema } from './scenario/schema.ts';

const HELP = `kaiju <command>   JSON on stdout, exit code 1 when a scenario fails

  simulate <file|->      Measure each deal with three bot styles
  tune <file|->          Search lever settings, then run a fresh evaluation
    --seed N             First seed (default 1)
    --workers 1..3       Parallel workers (default 3)
    --matches N          Games per deal, rounded up to a multiple of three
                         (simulate default 30, tune screening default 9)
    --steps N --batch N  Tuning iterations and candidates per iteration (defaults 4, 3)
    --final N            Fresh games per deal after tuning (default 400)
  generate --seed N      Have Claude write a scenario on a random board
    --formations         Finite human divisions, no replacements (also for assemble)
    --theme "..."        What it should be about
    --attempts N         Drafts before giving up (default 5)
    --matches N          Also play N matches per deal on each valid draft and send
                         back what is unbalanced (default 0, which skips this)
                         Needs a Claude API key or sign-in, and each draft is billed
  catalogue              Pieces, levers, limits and balance targets
  schema                 JSON Schema for a scenario
  assemble --seed N      Build a random valid scenario
  check <file|->         Is it valid, winnable and mysterious enough?`;

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest[i + 1]; };
const number = (name: string, otherwise: number): number => {
  const raw = flag(name); if (raw === undefined && !rest.includes(`--${name}`)) return otherwise;
  const n = Number(raw); if (!Number.isInteger(n)) throw new Error(`--${name} needs a whole number`);
  return n;
};
const print = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); };
const readJson = (): unknown => {
  const file = rest.find((x, i) => !x.startsWith('--') && !rest[i - 1]?.startsWith('--'));
  if (!file) throw new Error('Name a scenario file, or - for stdin');
  return JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
};

try {
  switch (command) {
    case 'simulate':
    case 'tune': {
      const bounded = (name: string, fallback: number, min: number, max: number) => {
        const value = number(name, fallback);
        if (value < min || value > max) throw new Error('--' + name + ' must be in ' + min + '..' + max);
        return value;
      };
      const workers = bounded('workers', 3, 1, 3);
      const seed = bounded('seed', 1, 0, 0xffffffff);
      const matches = bounded('matches', command === 'simulate' ? 30 : 9, 1, 100000);
      const input = readJson();
      const check = checkScenario(input);
      if (!check.ok) {
        print(check);
        process.exitCode = 1;
        break;
      }
      const scenario = input as Scenario;
      const pool = new Pool(workers);
      try {
        const outcome = command === 'simulate'
          ? await simulate(scenario, { pool, seed, matches })
          : await tune(scenario, { pool, seed, matches, steps: bounded('steps', 4, 0, 1000),
              batch: bounded('batch', 3, 1, 100), finalMatches: bounded('final', TARGETS.minMatches, 1, 100000) });
        print(outcome);
        const report = 'report' in outcome ? outcome.report : outcome;
        if (!report.ok) process.exitCode = 1;
      } finally {
        await pool.close();
      }
      break;
    }
    case 'generate': {
      const seed = number('seed', 1); const matches = number('matches', 0); const attempts = number('attempts', 5); const workers = number('workers', 3);
      if (attempts < 1 || attempts > 10 || matches < 0 || workers < 1 || workers > 3) throw new Error('--attempts must be in 1..10, --workers in 1..3, and --matches 0 or more');
      const theme = flag('theme');
      // Loaded here so the other commands do not need the SDK
      const { claude, writeScenario } = await import('./generate/model.ts');
      const pool = matches ? new Pool(workers) : null;
      try {
        const out = await writeScenario(assemble(seed, { formations: rest.includes('--formations') }).scenario, {
          ask: claude(), id: `model-${seed}`, attempts, ...(theme ? { theme } : {}), log: line => process.stderr.write(`${line}\n`),
          ...(pool ? { measure: async (s: Scenario) => (await simulate(s, { pool, seed, matches })).problems.map(message => ({ code: 'balance', where: 'matches', message })) } : {}),
        });
        process.stderr.write(`${out.accepted ? 'Accepted' : 'Not accepted'} after ${out.rounds.length} draft${out.rounds.length === 1 ? '' : 's'}; ${out.tokens.input} tokens read, ${out.tokens.output} written\n`);
        if (out.scenario) print(out.scenario);
        if (!out.accepted) process.exitCode = 1;
      } finally { await pool?.close(); }
      break;
    }
    case 'catalogue': print({ levers: LEVERS, limits: LIMITS, moveCost: MOVE_COST, rules: RULES, targets: TARGETS }); break;
    case 'schema': print(scenarioJsonSchema()); break;
    case 'assemble': print(assemble(number('seed', 1), { formations: rest.includes('--formations') }).scenario); break;
    case 'check': { const report = checkScenario(readJson()); print(report); if (!report.ok) process.exitCode = 1; break; }
    default: process.stderr.write(`${HELP}\n`); process.exitCode = command === undefined || command === 'help' ? 0 : 2;
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2;
}
