import { LEVERS, MOVE_COST, RULES } from '../scenario/catalogue.ts';
import { DIRECTIONS, distance } from '../scenario/hex.ts';
import type { Hex, Levers, Plan, Site, Step, StoryEvent, Terrain, UnitStart } from '../scenario/types.ts';
import type { Objectives } from './objectives.ts';
import { select } from './objectives.ts';

/**
 * Can the Titan still finish its mission? A match ends early only on "no", so
 * every estimate here is the best case for the Titan: nobody blocks it, no
 * point is wasted, and every event still to come goes its way.
 *
 * There is no matching test for the alliance. It wins when the clock runs out,
 * so it can win for as long as the Titan might fail to act.
 */

export interface Situation {
  objectives: Objectives;
  /** Current terrain, by hex key. */
  terrain: ReadonlyMap<string, Terrain>;
  intact: (site: string) => boolean;
  levers: Levers;
  /** Events that have not happened yet. */
  waiting: readonly StoryEvent[];
  titans: ReadonlyArray<Pick<UnitStart, 'at'>>;
  round: number;
  /** Titan points left this round, or null when its turn is still to come. */
  points: number | null;
}

/** 'time': the targets are there but the clock is not. 'targets': too few are left at any speed. */
export type Verdict = 'possible' | 'time' | 'targets';
/** `spare` is how many whole turns the Titan could still waste, at best. */
export interface Forecast { verdict: Verdict; spare: number }
const OPEN: Forecast = { verdict: 'possible', spare: 0 };

const key = (h: Hex) => `${h.q},${h.r}`;
/** Somewhere the Titan can do a job from. The id names it in the cache. */
interface Place { id: string; tiles: Hex[] }
/** The least time to have finished, by the place where the Titan ends up. */
type Front = Map<string, { place: Place; time: number }>;
/** A condition this file does not reason about, so the answer has to be "possible". */
class Unsure extends Error {}

const least = (front: Front) => Math.min(Infinity, ...Array.from(front.values(), (f) => f.time));

/** One per match: it remembers walking times until the ground can change. */
export function createForecast(): (now: Situation) => Forecast {
  let ground = '';
  let enter = new Map<string, number>();
  let walks = new Map<string, Map<string, number>>();

  function learn(now: Situation) {
    const changes = now.waiting.flatMap((e) => e.effects.filter((x) => x.type === 'terrain'));
    const mark = JSON.stringify([[...now.terrain.values()], changes]);
    if (mark === ground) return;
    ground = mark;
    walks = new Map();
    enter = new Map(Array.from(now.terrain, ([k, t]) => [k, MOVE_COST.titan[t] ?? Infinity]));
    for (const c of changes) {
      const k = key(c.at), t = MOVE_COST.titan[c.becomes];
      if (t !== null) enter.set(k, Math.min(t, enter.get(k) ?? Infinity));
    }
  }

  /** Points to walk from a place to every tile. */
  function walk(from: Place): Map<string, number> {
    const known = walks.get(from.id);
    if (known) return known;
    const cost = new Map<string, number>();
    // Costs are whole or half points, so tiles can be sorted into numbered bins.
    const bins: Hex[][] = [[]];
    for (const h of from.tiles)
      if (enter.has(key(h))) {
        cost.set(key(h), 0);
        bins[0]!.push(h);
      }
    for (let b = 0; b < bins.length; b++)
      for (const h of bins[b] ?? []) {
        if (cost.get(key(h))! * 2 < b) continue;
        for (const d of DIRECTIONS) {
          const to = { q: h.q + d.q, r: h.r + d.r }, k = key(to), step = enter.get(k);
          if (step === undefined || step === Infinity) continue;
          const total = b / 2 + step;
          if (total >= (cost.get(k) ?? Infinity)) continue;
          cost.set(k, total);
          (bins[total * 2] ??= []).push(to);
        }
      }
    walks.set(from.id, cost);
    return cost;
  }

  function travel(front: Front, to: Place): number {
    let best = Infinity;
    for (const { place, time } of front.values()) {
      const cost = walk(place);
      for (const h of to.tiles) best = Math.min(best, time + (cost.get(key(h)) ?? Infinity));
    }
    return best;
  }

  return (now) => {
    // Two Titans could share the work. No scenario has them, so don't guess.
    if (now.titans.length !== 1) return OPEN;
    if (now.waiting.some((e) => e.effects.some((x) => x.type === 'spawn' && x.seat === 'titan'))) return OPEN;
    if (now.objectives.path.reward.type !== 'win') return OPEN;
    learn(now);

    const highest = (lever: 'titanActions' | 'roundLimit') => {
      let value = now.levers[lever];
      for (const e of now.waiting)
        for (const x of e.effects)
          // Any change also pulls the value up to the lever's lowest setting.
          if (x.type === 'shift' && x.lever === lever) value = Math.max(LEVERS[lever].min, value + Math.max(0, x.by));
      return Math.max(now.levers[lever], Math.min(LEVERS[lever].max, value));
    };
    const turn = highest('titanActions');
    const budget = (now.points ?? turn) + Math.max(0, highest('roundLimit') - now.round) * turn;
    const { objectives: o } = now;

    // Time counts points, with each turn at its largest. Turns end at `first`,
    // `first + turn` and so on, and points left at the end of one are gone.
    const first = now.points ?? turn;
    const turnEnd = (t: number) => first + Math.max(0, Math.ceil((t - first) / turn)) * turn;
    /** An action has to fit into a single turn. */
    const act = (cost: number) => (t: number) => {
      // Points in hand may be more than any later turn will bring.
      if (t + cost <= first) return t + cost;
      if (cost > turn) return Infinity;
      const end = turnEnd(t);
      return t + cost <= end ? t + cost : end + cost;
    };

    /** Steps that share a site are paid for once, and it may be at the lower price. */
    const cheapest = (x: Site) => Math.min(...o.steps.flatMap(({ condition: c }) =>
      c.type === 'interact' && select(o.sites, c.sites).includes(x) ? [c.cost] : []));

    function visit(front: Front, jobs: Array<{ place: Place; done: (arrival: number) => number }>, count: number): Front {
      let last = front;
      for (let n = 0; n < count; n++) {
        const next: Front = new Map();
        for (const job of jobs) {
          // Each target counts once, so the next one is always a different one.
          const others = n === 0 ? last : new Map([...last].filter(([id]) => id !== job.place.id));
          const arrival = travel(others, job.place);
          if (arrival === Infinity) continue;
          const time = job.done(arrival);
          if (time < Infinity) next.set(job.place.id, { place: job.place, time });
        }
        last = next;
      }
      return last;
    }

    function step(s: Step, front: Front): Front {
      const c = s.condition, left = o.need(s) - o.progress(s);
      const on = (x: Site): Place => ({ id: x.id, tiles: [x.at] });
      switch (c.type) {
        case 'reach':
        case 'interact':
        case 'destroy': {
          const open = select(o.sites, c.sites).filter(
            (x) => !o.credited.get(s.id)!.has(x.id) && (c.type === 'reach' || now.intact(x.id)));
          if (open.length < left) return new Map();
          const jobs = open.map((x) => {
            if (c.type === 'reach') return { place: on(x), done: act(0) };
            if (c.type === 'interact') return { place: on(x), done: act(cheapest(x)) };
            // Districts also fall when it walks in, or to Surge from two tiles away.
            const district = x.kind === 'district', reach = district ? RULES.breath.districts : 1;
            const tiles: Hex[] = [];
            for (let q = -reach; q <= reach; q++)
              for (let r = -reach; r <= reach; r++) {
                const h = { q: x.at.q + q, r: x.at.r + r };
                if (distance(h, x.at) <= reach) tiles.push(h);
              }
            // Walking in can reach a district and level it in the same step.
            const cost = !district ? 2 : front.has(x.id) ? 0 : Math.min(2, enter.get(key(x.at)) ?? 2);
            return { place: { id: `${x.id}/near`, tiles }, done: act(cost) };
          });
          return visit(front, jobs, left);
        }
        case 'hold': {
          const x = o.sites.find((y) => y.id === c.site)!;
          // It counts at the end of the round it arrives in, then at the end of each one after.
          return now.intact(x.id) ? visit(front, [{ place: on(x), done: (t) => turnEnd(t) + (left - 1) * turn }], 1) : new Map();
        }
        case 'carry': {
          const from = o.sites.find((y) => y.id === c.from)!, to = o.sites.find((y) => y.id === c.to)!;
          if (!now.intact(to.id)) return new Map();
          if (o.carrying.has(s.id)) return visit(front, [{ place: on(to), done: act(1) }], 1);
          if (!now.intact(from.id)) return new Map();
          const loaded = visit(front, [{ place: on(from), done: act(1) }], 1);
          // Each tile costs one more with a load.
          return visit(loaded, [{ place: on(to), done: (t) => act(1)(t + distance(from.at, to.at)) }], 1);
        }
        default:
          throw new Unsure();
      }
    }

    function plan(p: Plan, front: Front): Front {
      if (o.done(p)) return front;
      if (p.type === 'step') return step(p.step, front);
      if (p.type === 'sequence') return p.plans.reduce((f, child) => plan(child, f), front);
      const open = p.plans.filter((child) => !o.done(child));
      const need = p.need - (p.plans.length - open.length);
      // Side by side, one action may serve several plans. So their times are
      // not added up: the total is at least the slowest one that is needed.
      const ends = open.map((child) => plan(child, front));
      const floor = ends.map(least).sort((a, b) => a - b)[need - 1] ?? Infinity;
      const all: Front = new Map();
      if (floor === Infinity) return all;
      for (const end of ends)
        for (const [id, { place, time }] of end) {
          const t = Math.max(floor, time);
          if (t < (all.get(id)?.time ?? Infinity)) all.set(id, { place, time: t });
        }
      return all;
    }

    try {
      const start: Place = { id: '$start', tiles: [now.titans[0]!.at] };
      walks.delete('$start');
      const time = least(plan(o.path.plan, new Map([['$start', { place: start, time: 0 }]])));
      return { verdict: time === Infinity ? 'targets' : time > budget ? 'time' : 'possible', spare: (budget - time) / turn };
    } catch (e) {
      if (e instanceof Unsure) return OPEN;
      throw e;
    }
  };
}
