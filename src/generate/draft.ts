import { z } from 'zod';
import type { Condition, Deal, Effect, LeverId, Path, Plan, Reward, Scenario, Seat, SiteKind, SiteSet, StoryEvent, Trigger } from '../scenario/types.ts';
import { LEVERS } from '../scenario/catalogue.ts';
import { MAX_CROWDING, checkScenario, measureCrowding, type Problem } from '../scenario/check.ts';
import { seeded } from './random.ts';

/**
 * What a language model writes: story, secrets, events and lever settings for a
 * board that already exists. Flat on purpose, because structured outputs allow no
 * recursive schemas. The board and the deals are ours, since code is better at both.
 */
const seat = z.enum(['titan', 'humans', 'flyer', 'burrower']);
const human = z.enum(['tank', 'aircraft', 'ship', 'carrier']);
const lever = z.enum(Object.keys(LEVERS) as [LeverId, ...LeverId[]]);
const id = z.string().describe('Lower-case letters, digits and hyphens');
const sites = z.array(z.string()).describe('Site ids, or a single site kind such as "district" to mean every site of that kind');
const colour = z.string().describe('#rrggbb');
const monster = z.strictObject({ name: z.string(), silhouette: z.string() });

const step = z.strictObject({
  id,
  privateText: z.string().describe('What the owner is told to do'),
  tell: z.string().describe('What an attentive opponent could notice'),
  task: z.enum(['reach', 'hold', 'destroy', 'interact', 'carry', 'sample-close', 'sample-standoff', 'protect']),
  sites: sites.describe('hold: one id. carry: from, then to. sample: empty. Otherwise ids, or one kind'),
  count: z.number().int().describe('How many of the sites or samples; for hold, how many rounds; for carry, 1'),
  cost: z.number().int().describe('Action points per site for interact, 1-4; otherwise 0'),
});

export const draftSchema = z.strictObject({
  title: z.string(),
  intro: z.string().describe('Public story. Hints at every path about equally'),
  siteNames: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  palette: z.strictObject({ land: colour, sea: colour, city: colour, titan: colour, humans: colour, sites: colour }),
  monsters: z.strictObject({ titan: monster, flyer: monster, burrower: monster }),
  paths: z.array(z.strictObject({
    id, seat, title: z.string(), privateIntro: z.string(),
    launchBase: z.string().nullable().describe('Humans with a weapon: the base it is fired from. Otherwise null'),
    needed: z.number().int().describe('Same as the number of steps: do them all, in order. Fewer: any that many, in any order'),
    steps: z.array(step),
  })),
  events: z.array(z.strictObject({
    id, title: z.string(), after: z.array(z.string()).describe('Events that must have happened first'),
    trigger: z.union([
      z.strictObject({ type: z.literal('round'), round: z.number().int() }),
      z.strictObject({ type: z.literal('stepDone'), step: z.string() }),
      z.strictObject({ type: z.literal('sitesDestroyed'), sites, count: z.number().int() }),
      z.strictObject({ type: z.literal('healthBelow'), seat: z.enum(['titan', 'flyer', 'burrower']), percent: z.number().int() }),
      z.strictObject({ type: z.literal('eventFired'), event: z.string(), delay: z.number().int() }),
    ]),
    effects: z.array(z.union([
      z.strictObject({ type: z.literal('announce'), text: z.string() }),
      z.strictObject({ type: z.literal('spawn'), kind: human, at: z.string(), count: z.number().int() }),
      z.strictObject({ type: z.literal('reveal'), site: z.string() }),
      z.strictObject({ type: z.literal('damageSite'), site: z.string() }),
      z.strictObject({ type: z.literal('bonus'), seat, bonus: z.enum(['scout', 'target']), uses: z.number().int() }),
      z.strictObject({ type: z.literal('shift'), lever, by: z.number().int() }),
    ])),
  })),
  levers: z.array(z.strictObject({ lever, value: z.number().int() })).describe('Only the levers you want to change'),
});
export type Draft = z.infer<typeof draftSchema>;

const KINDS: string[] = ['district', 'town', 'reactor', 'shrine', 'relic', 'feeding', 'lair', 'base', 'landmark'] satisfies SiteKind[];
const siteSet = (list: string[]): SiteSet => (list.length === 1 && KINDS.includes(list[0]!) ? { kind: list[0] as SiteKind } : { ids: list });

function condition(s: Draft['paths'][number]['steps'][number]): Condition {
  switch (s.task) {
    case 'hold': return { type: 'hold', site: s.sites[0] ?? '', rounds: s.count };
    case 'carry': return { type: 'carry', from: s.sites[0] ?? '', to: s.sites[1] ?? '' };
    case 'sample-close': return { type: 'sample', method: 'close', count: s.count };
    case 'sample-standoff': return { type: 'sample', method: 'standoff', count: s.count };
    case 'interact': return { type: 'interact', sites: siteSet(s.sites), count: s.count, cost: s.cost };
    default: return { type: s.task, sites: siteSet(s.sites), count: s.count };
  }
}

function reward(p: Draft['paths'][number]): Reward {
  if (p.seat === 'titan') return { type: 'win' };
  if (p.seat !== 'humans') return { type: 'upgrade', attack: { lever: 'upgradeAttack' }, health: { lever: 'upgradeHealth' } };
  return p.launchBase === null ? { type: 'none' } : { type: 'weapon', site: p.launchBase, damage: { lever: 'weaponDamage' }, range: 30 };
}

function toPath(p: Draft['paths'][number]): Path {
  const plans: Plan[] = p.steps.map(s => ({ type: 'step', step: { id: s.id, privateText: s.privateText, tell: s.tell, condition: condition(s) } }));
  const plan: Plan = p.needed < plans.length ? { type: 'anyOf', need: p.needed, plans } : { type: 'sequence', plans };
  return { id: p.id, seat: p.seat, title: p.title, privateIntro: p.privateIntro, plan, reward: reward(p) };
}

function toEvent(e: Draft['events'][number]): StoryEvent {
  const trigger: Trigger = e.trigger.type === 'sitesDestroyed' ? { ...e.trigger, sites: siteSet(e.trigger.sites) } : e.trigger;
  const effects = e.effects.map((f): Effect => {
    if (f.type === 'announce' || f.type === 'reveal') return { ...f, to: 'all' };
    return f.type === 'spawn' ? { ...f, seat: 'humans' } : f;
  });
  return { id: e.id, title: e.title, after: e.after, trigger, effects };
}

const SEATS: Seat[] = ['titan', 'humans', 'flyer', 'burrower'];

/**
 * Pairs up the paths. Uses only combinations in which the monsters stay out of each
 * other's sight, spreads the paths evenly, and avoids pairings that give a secret away.
 */
export function dealOut(scenario: Scenario, wanted = 9): { deals: Deal[]; problems: Problem[] } {
  const of = (s: Seat) => scenario.paths.filter(p => p.seat === s).map(p => p.id);
  const all: Deal[] = of('titan').flatMap(titan => of('humans').flatMap(humans => of('flyer').flatMap(flyer => of('burrower').map(burrower =>
    ({ id: `${titan}/${humans}/${flyer}/${burrower}`, weight: 1, paths: { titan, humans, flyer, burrower }, events: [] })))));
  const crowd = new Map(measureCrowding(scenario, all).map(c => [c.deal, Math.max(c.titanSeen, c.alliesSeen)]));
  // A deal that could not be measured is not usable
  const open = all.filter(d => (crowd.get(d.id) ?? 1) <= MAX_CROWDING);
  const problems: Problem[] = [];
  for (const p of scenario.paths) if (!open.some(d => d.paths[p.seat] === p.id))
    problems.push({ code: 'crowded', where: `paths.${p.id}`, message: `Whatever the others draw, monsters can see each other in more than ${MAX_CROWDING * 100}% of rounds. Send this path to sites further from the other monsters' targets.` });
  // Greedy choices depend on where they start, so try many and keep the least revealing
  const pairsOf = (d: Deal) => SEATS.flatMap((a, i) => SEATS.slice(i + 1).map(b => `${d.paths[a]} ${d.paths[b]}`));
  const revealing = (list: Deal[]) => scenario.paths.reduce((n, p) => n + SEATS.filter(o => o !== p.seat && new Set(list.filter(d => d.paths[p.seat] === p.id).map(d => d.paths[o])).size < 2).length, 0);
  let deals: Deal[] = []; let least = Infinity; const random = seeded(1);
  for (let run = 0; run < 60 && least > 0; run++) {
    const left = random.shuffle(open); const chosen: Deal[] = []; const uses = new Map<string, number>(); const pairs = new Map<string, number>();
    while (chosen.length < wanted && left.length) {
      const cost = (d: Deal) => SEATS.reduce((a, s) => a + 3 * (uses.get(d.paths[s]) ?? 0), 0) + pairsOf(d).reduce((a, k) => a + 4 * (pairs.get(k) ?? 0), 0);
      const costs = left.map(cost); const [d] = left.splice(costs.indexOf(Math.min(...costs)), 1); chosen.push(d!);
      for (const s of SEATS) uses.set(d!.paths[s], (uses.get(d!.paths[s]) ?? 0) + 1);
      for (const k of pairsOf(d!)) pairs.set(k, (pairs.get(k) ?? 0) + 1);
    }
    const score = revealing(chosen); if (score < least) { least = score; deals = chosen.map((d, i) => ({ ...d, id: `deal${i}` })); }
  }
  return { deals, problems };
}

/** Puts a draft on a board. Always returns a scenario or the reasons it cannot be one. */
export function build(board: Scenario, draft: Draft, scenarioId: string): { scenario: Scenario | null; problems: Problem[]; warnings: Problem[] } {
  const problems: Problem[] = []; const bad = (where: string, message: string) => problems.push({ code: 'draft', where, message });
  for (const s of SEATS) { const n = draft.paths.filter(p => p.seat === s).length; if (n < 2 || n > 4) bad(`paths (${s})`, `Write two to four paths for this seat; there are ${n}. Three is best.`); }
  const known = new Set(board.map.sites.map(s => s.id));
  for (const n of draft.siteNames) if (!known.has(n.id)) bad('siteNames', `There is no site "${n.id}".`);
  for (const p of draft.paths) {
    if (p.seat !== 'humans' && p.launchBase !== null) bad(`paths.${p.id}`, 'Only a human path can have a launchBase.');
    if (p.launchBase !== null && !board.map.sites.some(s => s.id === p.launchBase && s.kind === 'base')) bad(`paths.${p.id}`, `launchBase must be a base; "${p.launchBase}" is not.`);
    if (p.needed < 1 || p.needed > p.steps.length) bad(`paths.${p.id}`, `"needed" is ${p.needed} but there are ${p.steps.length} steps.`);
    for (const s of p.steps) if ((s.task === 'hold' && s.sites.length !== 1) || (s.task === 'carry' && s.sites.length !== 2)) bad(`paths.${p.id}.${s.id}`, s.task === 'hold' ? 'hold takes exactly one site.' : 'carry takes exactly two sites: from, then to.');
  }
  if (problems.length) return { scenario: null, problems, warnings: [] };
  const names = new Map(draft.siteNames.map(n => [n.id, n.name]));
  const scenario: Scenario = {
    ...board, id: scenarioId, title: draft.title, intro: draft.intro, source: 'model',
    map: { ...board.map, sites: board.map.sites.map(s => ({ ...s, name: names.get(s.id) ?? s.name })) },
    paths: draft.paths.map(toPath), events: draft.events.map(toEvent), deals: [],
    levers: { ...board.levers, ...Object.fromEntries(draft.levers.map(l => [l.lever, l.value])) },
    art: { palette: draft.palette, monsters: draft.monsters },
  };
  // Placeholder deals let the checker judge everything else first
  const first = (s: Seat, n: number) => { const list = scenario.paths.filter(p => p.seat === s); return list[n % list.length]!.id; };
  const trial = { ...scenario, deals: Array.from({ length: 12 }, (_, n) => ({ id: `deal${n}`, weight: 1, events: [], paths: { titan: first('titan', n), humans: first('humans', n), flyer: first('flyer', n), burrower: first('burrower', n) } })) };
  const before = checkScenario(trial).problems.filter(p => p.code !== 'crowded');
  if (before.length) return { scenario: null, problems: before, warnings: [] };
  const dealt = dealOut(scenario);
  if (dealt.problems.length) return { scenario: null, problems: dealt.problems, warnings: [] };
  const done = { ...scenario, deals: dealt.deals }; const report = checkScenario(done);
  return { scenario: report.ok ? done : null, problems: report.problems, warnings: report.warnings };
}
