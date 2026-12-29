import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { assemble } from '../../src/generate/assemble.ts';
import { build, dealOut, draftSchema, type Draft } from '../../src/generate/draft.ts';
import { describeBoard, writeScenario, type Ask, type Reply } from '../../src/generate/model.ts';
import { MAX_CROWDING, checkScenario, measureCrowding, stepsOf } from '../../src/scenario/check.ts';
import type { Condition, Scenario } from '../../src/scenario/types.ts';

const board = assemble(1).scenario;
/** Writes an existing scenario the way a model would, so a good draft is known to be possible. */
function draftOf(s: Scenario): Draft {
  const set = (c: Condition): Pick<Draft['paths'][number]['steps'][number], 'task' | 'sites' | 'count' | 'cost'> => {
    switch (c.type) {
      case 'hold': return { task: 'hold', sites: [c.site], count: c.rounds, cost: 0 };
      case 'carry': return { task: 'carry', sites: [c.from, c.to], count: 1, cost: 0 };
      case 'sample': return { task: `sample-${c.method}`, sites: [], count: c.count, cost: 0 };
      default: return { task: c.type, sites: 'kind' in c.sites ? [c.sites.kind] : c.sites.ids, count: c.count, cost: c.type === 'interact' ? c.cost : 0 };
    }
  };
  return {
    title: 'A quiet shelf', intro: s.intro, siteNames: [{ id: 'base0', name: 'Fort Test' }], palette: s.art.palette, monsters: s.art.monsters,
    paths: s.paths.map(p => { const steps = stepsOf(p.plan); return {
      id: p.id, seat: p.seat, title: p.title, privateIntro: p.privateIntro, launchBase: p.reward.type === 'weapon' ? p.reward.site : null, needed: steps.length,
      steps: steps.map(x => ({ id: x.id, privateText: x.privateText, tell: x.tell, ...set(x.condition) })),
    }; }),
    events: [{ id: 'reserves', title: 'The reserves', after: [], trigger: { type: 'round', round: 5 }, effects: [{ type: 'spawn', kind: 'aircraft', at: 'base0', count: 1 }, { type: 'announce', text: 'Reserves are up.' }] }],
    levers: [{ lever: 'titanHealth', value: 32 }],
  };
}
const good = draftOf(board);
const reply = (text: string, stop = 'end_turn'): Reply => ({ stop, text, content: [{ type: 'text', text }], tokens: { input: 10, output: 5 } });
const script = (replies: Reply[]) => { const seen: number[] = []; const last: unknown[] = []; const ask: Ask = async (_s, m) => { seen.push(m.length); last.push(m.at(-1)!.content); return replies.shift()!; }; return { ask, seen, last }; };

test('a good draft becomes a scenario that passes the checker', async () => {
  const out = await writeScenario(board, { ask: script([reply(JSON.stringify(good))]).ask, id: 'model-1' });
  assert.equal(out.accepted, true); assert.equal(checkScenario(out.scenario).ok, true);
  assert.equal(out.scenario!.source, 'model'); assert.equal(out.scenario!.levers.titanHealth, 32);
  assert.equal(out.scenario!.map.sites.find(s => s.id === 'base0')!.name, 'Fort Test');
  assert.equal(out.scenario!.deals.length, 9);
  for (const p of out.scenario!.paths) assert.ok(out.scenario!.deals.some(d => d.paths[p.seat] === p.id), `${p.id} is never dealt`);
});
test('problems go back to the model, and the conversation only grows', async () => {
  const wrong = structuredClone(good); wrong.paths[0]!.steps[0]!.sites = ['atlantis'];
  const s = script([reply('{"title":'), reply(JSON.stringify(wrong)), reply(JSON.stringify(good))]);
  const out = await writeScenario(board, { ask: s.ask, id: 'model-2' });
  assert.deepEqual(out.rounds.map(r => r.stage), ['shape', 'check', 'done']);
  assert.deepEqual(s.seen, [1, 3, 5]); assert.match(String(s.last[2]), /atlantis/);
  assert.deepEqual(out.tokens, { input: 30, output: 15 });
});
test('measured imbalance goes back too, and an unbalanced scenario is not accepted', async () => {
  const s = script([reply(JSON.stringify(good)), reply(JSON.stringify(good))]);
  const out = await writeScenario(board, { ask: s.ask, id: 'model-3', attempts: 2, measure: async () => [{ code: 'balance', where: 'matches', message: 'The Titan wins 98% overall.' }] });
  assert.equal(out.accepted, false); assert.equal(checkScenario(out.scenario).ok, true); assert.match(String(s.last[1]), /98%/);
});
test('an unusable reply is asked for again without entering the conversation', async () => {
  const s = script([reply('{"half', 'schema_enforcement_failed'), reply(JSON.stringify(good))]);
  assert.equal((await writeScenario(board, { ask: s.ask, id: 'model-4' })).accepted, true); assert.deepEqual(s.seen, [1, 1]);
});
test('a refusal or a cut-off draft stops with a clear message', async () => {
  await assert.rejects(writeScenario(board, { ask: script([reply('', 'refusal')]).ask, id: 'x' }), /declined/);
  await assert.rejects(writeScenario(board, { ask: script([reply('{', 'max_tokens')]).ask, id: 'x' }), /cut off/);
});
test('mistakes are named, not thrown', () => {
  const cases: Array<[(d: Draft) => void, RegExp]> = [
    [d => { d.paths = d.paths.filter(p => p.seat !== 'flyer'); }, /two to four/],
    [d => { d.paths.find(p => p.seat === 'humans' && p.launchBase)!.launchBase = 'town0'; }, /must be a base/],
    [d => { d.paths[0]!.needed = 9; }, /needed/],
    [d => { d.levers.push({ lever: 'roundLimit', value: 99 }); }, /24/],
    [d => { d.paths[1]!.id = d.paths[0]!.id; }, /more than once/],
  ];
  for (const [change, expected] of cases) { const d = structuredClone(good); change(d); const r = build(board, d, 'x'); assert.equal(r.scenario, null); assert.match(r.problems.map(p => p.message).join(' '), expected); }
});
test('the schema sent to the API uses only what it accepts', () => {
  const banned = ['oneOf', 'not', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems'];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    if (o['type'] === 'object') { assert.equal(o['additionalProperties'], false); Object.values(o['properties'] as object).forEach(walk); return; }
    for (const k of banned) assert.ok(!(k in o), k);
    Object.values(o).forEach(walk);
  };
  const schema = zodOutputFormat(draftSchema).schema as { $defs?: Record<string, unknown> };
  walk(schema); const defs = schema.$defs ?? {}; Object.values(defs).forEach(walk);
  // Shared definitions are allowed; recursive ones are not
  const refs = (x: unknown) => [...JSON.stringify(x).matchAll(/#\/\$defs\/([^"]+)/g)].map(m => m[1]!);
  const follow = (name: string, above: string[]): void => { assert.ok(!above.includes(name), `${name} is recursive`); refs(defs[name]).forEach(n => follow(n, [...above, name])); };
  Object.keys(defs).forEach(n => follow(n, []));
});
test('the board description covers every site and monster', () => {
  const text = describeBoard(board);
  for (const s of board.map.sites) if (s.kind !== 'district') assert.ok(text.includes(s.id)); assert.ok(text.includes('burrower, action points'));
});
test('dealt secrets never crowd the monsters, on a board where some pairings would', () => {
  const s = JSON.parse(readFileSync(new URL('../../scenarios/first.json', import.meta.url), 'utf8')) as Scenario;
  const of = (seat: 'titan' | 'flyer' | 'burrower') => s.paths.filter(p => p.seat === seat).map(p => p.id);
  const all = of('titan').flatMap(titan => of('flyer').flatMap(flyer => of('burrower').map(burrower => ({ id: `${titan}/${flyer}/${burrower}`, weight: 1, events: [], paths: { titan, humans: 'lights', flyer, burrower } }))));
  const crowded = new Set(measureCrowding(s, all).filter(c => Math.max(c.titanSeen, c.alliesSeen) > MAX_CROWDING).map(c => c.deal));
  assert.ok(crowded.size > 0, 'no pairing is crowded, so this proves nothing');
  const out = dealOut(s); assert.deepEqual(out.problems, []); assert.equal(out.deals.length, 9);
  for (const d of out.deals) assert.ok(!crowded.has(`${d.paths.titan}/${d.paths.flyer}/${d.paths.burrower}`));
  assert.deepEqual(checkScenario({ ...s, deals: out.deals }).problems, []);
});
