import { z } from 'zod';
import type { LeverId, Plan, Scenario } from './types.ts';
import { LEVERS, LIMITS } from './catalogue.ts';

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const text = z.string().trim().min(1).max(1200);
const label = z.string().trim().min(1).max(80);
const int = z.number().int();
const seat = z.enum(['titan', 'humans', 'flyer', 'burrower']);
const terrain = z.enum(['plains', 'city', 'mountain', 'sea']);
const siteKind = z.enum(['district', 'town', 'reactor', 'shrine', 'relic', 'feeding', 'lair', 'base', 'landmark']);
const unitKind = z.enum(['titan', 'flyer', 'burrower', 'tank', 'aircraft', 'ship', 'carrier']);
const hex = z.strictObject({ q: int, r: int });
const count = int.min(1).max(30);
const sites = z.union([z.strictObject({ ids: z.array(id).min(1) }), z.strictObject({ kind: siteKind })]);
const leverId = z.enum(Object.keys(LEVERS) as [LeverId, ...LeverId[]]);
const leverRef = z.strictObject({ lever: leverId });
const audience = z.union([z.array(seat).min(1), z.literal('all')]);

const condition = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('reach'), sites, count }),
  z.strictObject({ type: z.literal('hold'), site: id, rounds: int.min(1).max(6) }),
  z.strictObject({ type: z.literal('destroy'), sites, count }),
  z.strictObject({ type: z.literal('interact'), sites, count, cost: int.min(1).max(4) }),
  z.strictObject({ type: z.literal('carry'), from: id, to: id }),
  z.strictObject({ type: z.literal('sample'), method: z.enum(['close', 'standoff']), count }),
  z.strictObject({ type: z.literal('protect'), sites, count }),
]);
const step = z.strictObject({ id, privateText: text, condition, tell: text });
const plan: z.ZodType<Plan> = z.lazy(() => z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('step'), step }),
  z.strictObject({ type: z.literal('sequence'), plans: z.array(plan).min(1).max(6) }),
  z.strictObject({ type: z.literal('anyOf'), need: int.min(1).max(6), plans: z.array(plan).min(1).max(6) }),
]));
const reward = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('win') }),
  z.strictObject({ type: z.literal('weapon'), site: id, damage: leverRef, range: int.min(1).max(30) }),
  z.strictObject({ type: z.literal('upgrade'), attack: leverRef, health: leverRef }),
  z.strictObject({ type: z.literal('none') }),
]);
const trigger = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('round'), round: int.min(1).max(16) }),
  z.strictObject({ type: z.literal('stepDone'), step: id }),
  z.strictObject({ type: z.literal('siteEntered'), site: id, by: z.union([seat, z.literal('anyone')]) }),
  z.strictObject({ type: z.literal('sitesDestroyed'), sites, count }),
  z.strictObject({ type: z.literal('healthBelow'), seat: z.enum(['titan', 'flyer', 'burrower']), percent: int.min(5).max(95) }),
  z.strictObject({ type: z.literal('eventFired'), event: id, delay: int.min(0).max(6) }),
]);
const effect = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('spawn'), seat, kind: unitKind, at: id, count: int.min(1).max(4) }),
  z.strictObject({ type: z.literal('reveal'), site: id, to: audience }),
  z.strictObject({ type: z.literal('terrain'), at: hex, becomes: terrain }),
  z.strictObject({ type: z.literal('damageSite'), site: id }),
  z.strictObject({ type: z.literal('bonus'), seat, bonus: z.enum(['scout', 'target']), uses: int.min(1).max(3) }),
  z.strictObject({ type: z.literal('shift'), lever: leverId, by: int.min(-6).max(6) }),
  z.strictObject({ type: z.literal('announce'), to: audience, text }),
]);
const levers = z.strictObject(Object.fromEntries(
  Object.entries(LEVERS).map(([k, s]) => [k, int.min(s.min).max(s.max)]),
) as Record<LeverId, z.ZodNumber>);
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const monster = z.strictObject({ name: label, silhouette: text });
const size = int.min(LIMITS.map.min).max(LIMITS.map.max);

export const scenarioSchema = z.strictObject({
  version: z.literal(1), formations: z.boolean().optional(), id, title: label, intro: text,
  map: z.strictObject({
    width: size, height: size, base: terrain,
    tiles: z.array(z.strictObject({ q: int, r: int, terrain })).max(LIMITS.map.max ** 2),
    sites: z.array(z.strictObject({ id, kind: siteKind, at: hex, name: label })).max(LIMITS.sites),
  }),
  units: z.array(z.strictObject({ id, seat, kind: unitKind, at: hex, name: label.optional(), strength: int.min(1).max(5).optional() })).min(4).max(40),
  paths: z.array(z.strictObject({ id, seat, title: label, privateIntro: text, plan, reward })).min(8).max(24),
  events: z.array(z.strictObject({
    id, title: label, after: z.array(id).max(6), trigger, effects: z.array(effect).min(1).max(LIMITS.effectsPerEvent),
  })).max(LIMITS.events),
  deals: z.array(z.strictObject({
    id, weight: z.number().positive().max(100),
    paths: z.strictObject({ titan: id, humans: id, flyer: id, burrower: id }),
    events: z.array(id).max(LIMITS.eventsPerDeal),
  })).min(LIMITS.deals.min).max(LIMITS.deals.max),
  levers,
  art: z.strictObject({
    palette: z.strictObject({ land: colour, sea: colour, city: colour, titan: colour, humans: colour, sites: colour }),
    monsters: z.strictObject({ titan: monster, flyer: monster, burrower: monster }),
  }),
  source: z.enum(['handmade', 'assembled', 'model']),
});

/** JSON Schema for a model's structured output, or for editors. */
export const scenarioJsonSchema = () => z.toJSONSchema(scenarioSchema, { io: 'input' });
export const parseScenario = (input: unknown) => scenarioSchema.safeParse(input) as
  { success: true; data: Scenario } | { success: false; error: z.ZodError };
