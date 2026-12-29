import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Scenario } from '../scenario/types.ts';
import { LEVERS, LIMITS, MOVE_COST, RULES, TARGETS } from '../scenario/catalogue.ts';
import { MAX_CROWDING, type Problem } from '../scenario/check.ts';
import { buildGrid, key, routes, toColRow } from '../scenario/hex.ts';
import { build, draftSchema } from './draft.ts';

type Message = Anthropic.Beta.BetaMessageParam;
export interface Reply { stop: string | null; text: string; content: Anthropic.Beta.BetaContentBlockParam[]; tokens: { input: number; output: number } }
/** One request to a model. Tests pass a scripted one. */
export type Ask = (system: string, messages: Message[]) => Promise<Reply>;

/**
 * Finds credentials the way the SDK does: an environment key or a signed-in profile.
 * If a safety check declines the request, the API retries it on a fallback model.
 */
export function claude(model = 'claude-opus-5-6'): Ask {
  const client = new Anthropic(); const { type, schema } = zodOutputFormat(draftSchema);
  return async (system, messages) => {
    const m = await client.beta.messages.stream({
      model, max_tokens: 64000, thinking: { type: 'adaptive' }, cache_control: { type: 'ephemeral' },
      output_config: { effort: 'medium', format: { type, schema } },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', system, messages,
    }).finalMessage();
    const text = m.content.filter(b => b.type === 'text').at(-1)?.text ?? '';
    return { stop: m.stop_reason, text, content: m.content as Anthropic.Beta.BetaContentBlockParam[], tokens: { input: m.usage.input_tokens + (m.usage.cache_read_input_tokens ?? 0) + (m.usage.cache_creation_input_tokens ?? 0), output: m.usage.output_tokens } };
  };
}

const SYSTEM = `You write scenarios for an original turn-based strategy game about giant monsters. You are given a finished board. You write its story, its secret objectives and its events.

One Titan plays against three allies: the humans, a Flyer and a Burrower. Every seat secretly draws one path to victory. Allies cannot talk, so they must infer each other's plans, and the Titan's, from what they see. That uncertainty is the heart of the game.

How a match works
- The Titan wins the moment its path is finished. The alliance wins by killing the Titan, or by lasting until the round limit.
- A finished Flyer or Burrower path makes that monster stronger. It does not win the match.
- A human path either builds a weapon, by bringing home samples, or has no weapon and only buys time. The Titan must never be sure which. The weapon wounds; it cannot kill from full health.
- Humans see every unit through satellites. Monsters see only a few tiles.

What you write
- Three paths for each seat, two to six steps each. Give each path its own idea and its own places.
- Titan steps: reach, hold, destroy, interact, carry. Flyer and Burrower steps: reach, hold, interact, carry. Human steps: sample-close, sample-standoff, protect.
- At least one human path with a weapon and one without. In a weapon path the sample counts add up to exactly the samplesNeeded lever.
- "destroy" on districts happens by entering them. "interact" costs action points at each site. A carried object slows the carrier.
- A step's tell is what others could notice. It should fit at least two paths until late, so it is a clue and not an answer.
- Two to six events. They are the same whichever paths are drawn, so their text must not give a secret away.
- Every id is unique across the whole scenario.

What makes it work
- All Titan paths should take about as long as each other, and long enough that the alliance can respond: at least two rounds between the second noticeable stop and the finish.
- In round one, the way to one path's first site should also lead towards the first site of another path for the same seat.
- Keep the Titan, the Flyer and the Burrower in different parts of the map most of the time.
- Invent the monsters, places and names. Do not borrow characters, names or looks from existing films or games.
- Write short, concrete sentences.

After each draft you may get a list of problems found by a checker or measured over many matches. Fix the cause of each one, keep what already works, and return the whole draft again.`;

/** The board as text: where things are and what it costs each monster to get around. */
export function describeBoard(board: Scenario): string {
  const grid = buildGrid(board.map); const places = board.map.sites.filter(s => s.kind !== 'district');
  const wards = board.map.sites.filter(s => s.kind === 'district');
  const at = (h: { q: number; r: number }) => { const p = toColRow(h); return `column ${p.col}, row ${p.row}`; };
  const travel = (kind: 'titan' | 'flyer' | 'burrower') => {
    const start = board.units.find(u => u.kind === kind)!; const targets = wards[0] ? [...places, wards[0]] : places;
    const row = (name: string, from: { q: number; r: number }) => {
      const cost = routes(grid, kind, from).cost;
      return `${name}: ${targets.filter(t => t.id !== name).map(t => `${t.id} ${cost.get(key(t.at)) ?? 'no route'}`).join(', ')}`;
    };
    return [`${kind}, action points to travel`, row('start', start.at), ...targets.map(t => row(t.id, t.at))].join('\n');
  };
  return [
    `Map: ${board.map.width} columns by ${board.map.height} rows.`,
    `Capital: ${wards.length} wards, ${wards[0]?.id} to ${wards.at(-1)?.id}, around ${wards[0] ? at(wards[0].at) : 'nowhere'}. Use the kind "district" for all of them.`,
    `Sites\n${places.map(s => `${s.id} (${s.kind}): ${s.name}, ${at(s.at)}`).join('\n')}`,
    `Units\n${board.units.map(u => `${u.id} (${u.seat} ${u.kind}): ${at(u.at)}`).join('\n')}`,
    ...(board.formations ? ['Finite forces: human units are divisions with a strength of 1 to 5 and are never replaced. Do not use spawn effects, and leave squadsPerRound at 0.'] : []),
    travel('titan'), travel('flyer'), travel('burrower'),
    `Levers, with this board's values\n${Object.entries(LEVERS).map(([k, l]) => `${k}: ${board.levers[k as keyof typeof board.levers]} (${l.min}-${l.max}). ${l.about}`).join('\n')}`,
    `Fixed rules: ${JSON.stringify({ moveCost: MOVE_COST, ...RULES })}`,
    `Limits: at most ${LIMITS.effectsPerEvent} effects per event; monsters may see each other in at most ${MAX_CROWDING * 100}% of rounds; the Titan should win ${TARGETS.titanWinOverall.map(x => x * 100).join('-')}% of matches.`,
  ].join('\n\n');
}

export interface Round { attempt: number; stage: 'shape' | 'check' | 'balance' | 'done'; problems: Problem[] }
export interface Written { scenario: Scenario | null; accepted: boolean; rounds: Round[]; warnings: Problem[]; tokens: { input: number; output: number } }

const list = (p: Problem[]) => p.slice(0, 25).map(x => `- ${x.where}: ${x.message}`).join('\n');

/**
 * Writes a scenario on `board`, sending every problem back until it passes or
 * attempts run out. `measure` plays matches and returns what is unbalanced.
 * `scenario` is the last one that passed the checker, even if it is not balanced.
 */
export async function writeScenario(board: Scenario, options: {
  ask: Ask; id: string; theme?: string; attempts?: number;
  measure?: (s: Scenario) => Promise<Problem[]>; log?: (line: string) => void;
}): Promise<Written> {
  const log = options.log ?? (() => {}); const rounds: Round[] = []; const tokens = { input: 0, output: 0 };
  const messages: Message[] = [{ role: 'user', content: `${describeBoard(board)}\n\n${options.theme ? `Theme for this scenario: ${options.theme}` : 'Choose a theme of your own.'}\n\nWrite the scenario.` }];
  let best: Scenario | null = null; let warnings: Problem[] = [];
  for (let attempt = 1; attempt <= (options.attempts ?? 5); attempt++) {
    log(`Draft ${attempt}: writing`);
    const reply = await options.ask(SYSTEM, messages);
    tokens.input += reply.tokens.input; tokens.output += reply.tokens.output;
    if (reply.stop === 'refusal') throw new Error('The model declined to write this scenario. Try another theme.');
    if (reply.stop === 'max_tokens') throw new Error('The draft was cut off at the length limit.');
    // Nothing usable came back, so ask again without adding it to the conversation
    if (reply.stop !== 'end_turn') { rounds.push({ attempt, stage: 'shape', problems: [{ code: 'shape', where: 'draft', message: `No usable draft (${reply.stop}).` }] }); continue; }

    let stage: Round['stage'] = 'shape'; let problems: Problem[];
    let raw: unknown; try { raw = JSON.parse(reply.text); } catch { raw = undefined; }
    const draft = draftSchema.safeParse(raw);
    if (!draft.success) problems = draft.error.issues.map(i => ({ code: 'shape', where: i.path.join('.') || 'draft', message: i.message }));
    else {
      stage = 'check'; const built = build(board, draft.data, options.id); problems = built.problems;
      if (built.scenario) {
        best = built.scenario; warnings = built.warnings;
        if (options.measure) { log(`Draft ${attempt}: passed the checker, playing matches`); stage = 'balance'; problems = await options.measure(best); }
      }
    }
    if (!problems.length) { rounds.push({ attempt, stage: 'done', problems: [] }); return { scenario: best, accepted: true, rounds, warnings, tokens }; }
    rounds.push({ attempt, stage, problems }); log(`Draft ${attempt}: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n${list(problems)}`);
    messages.push({ role: 'assistant', content: reply.content }, { role: 'user', content: `${stage === 'balance' ? 'Matches between bots show' : 'The checker found'} these problems:\n${list(problems)}\n\nReturn the whole draft again with them fixed.` });
  }
  return { scenario: best, accepted: false, rounds, warnings, tokens };
}
