import type { Condition, Hex, Path, Plan, Scenario, Seat, Site, SiteSet, Step, UnitKind } from './types.ts';
import { LEVERS, LIMITS, MOVE_COST, RULES } from './catalogue.ts';
import { buildGrid, distance, key, neighbours, routes, type Grid } from './hex.ts';
import { parseScenario } from './schema.ts';

/** `where` and `message` are written so a model can act on them when revising. */
export interface Problem { code: string; where: string; message: string }
export interface PathEstimate { path: string; seat: Seat; finishRound: number | null; clueRound: number | null; detail: string }
/** Share of rounds in which two monsters are close enough to see each other, if everyone just follows their path. */
export interface Crowding { deal: string; titanSeen: number; alliesSeen: number }
export interface CheckReport { ok: boolean; problems: Problem[]; warnings: Problem[]; estimates: PathEstimate[]; crowding: Crowding[] }

/** Above this the map is too small or its objectives too bunched for anyone to wonder what the others are doing. */
export const MAX_CROWDING = 0.35;

const SEATS: Seat[] = ['titan', 'humans', 'flyer', 'burrower'];
export const stepsOf = (p: Plan): Step[] => (p.type === 'step' ? [p.step] : p.plans.flatMap(stepsOf));
export const sitesIn = (s: Scenario, set: SiteSet): Site[] =>
  'kind' in set ? s.map.sites.filter(x => x.kind === set.kind) : s.map.sites.filter(x => set.ids.includes(x.id));

function conditionSites(s: Scenario, c: Condition): Site[] {
  switch (c.type) {
    case 'sample': return [];
    case 'hold': return sitesIn(s, { ids: [c.site] });
    case 'carry': return sitesIn(s, { ids: [c.from, c.to] });
    default: return sitesIn(s, c.sites);
  }
}

/** Walks one unit through a plan with unused points lost each round. A constructive upper bound. */
class Walker {
  round = 1; clue: number | null = null; stops = 0; afterRoundOne: Hex | null = null;
  /** Where the unit stood at the end of each round. */
  trail: Hex[] = [];
  private left: number;
  private readonly s: Scenario; private readonly grid: Grid; private readonly kind: UnitKind; at: Hex; private readonly ap: number;
  private readonly visited = new Set<string>();
  private readonly levelled = new Set<string>();
  constructor(s: Scenario, grid: Grid, kind: UnitKind, at: Hex, ap: number) {
    this.s = s; this.grid = grid; this.kind = kind; this.at = at; this.ap = ap; this.left = ap;
  }
  clone(): Walker {
    const w = new Walker(this.s, this.grid, this.kind, this.at, this.ap);
    Object.assign(w, { round: this.round, clue: this.clue, stops: this.stops, afterRoundOne: this.afterRoundOne, left: this.left, trail: [...this.trail] });
    for (const v of this.visited) w.visited.add(v);
    for (const v of this.levelled) w.levelled.add(v);
    return w;
  }
  private nextRound(): void { this.afterRoundOne ??= this.at; this.trail.push(this.at); this.round++; this.left = this.ap; }
  private spend(cost: number): boolean {
    if (cost > this.ap) return false;
    if (cost > this.left) this.nextRound();
    this.left -= cost;
    return true;
  }
  /** `load` is the extra cost of each step while carrying something. */
  go(to: Hex, load = 0): boolean {
    let path = routes(this.grid, this.kind, this.at).pathTo(to);
    if (!path) return false;
    if (!path.length && !this.visited.has(key(to))) {
      // Only entering a tile counts, so a unit already there has to step out and back
      const out = neighbours(to).find(h => { const c = this.grid.get(key(h)); return c && MOVE_COST[this.kind][c.terrain] !== null; });
      if (out) path = [out, to];
    }
    for (const h of path) {
      const base = MOVE_COST[this.kind][this.grid.get(key(h))!.terrain];
      const cost = base === null ? null : base + load;
      if (cost == null || !this.spend(cost)) return false;
      this.at = h; this.visited.add(key(h));
    }
    return true;
  }
  private stop(): void { this.stops++; if (this.stops === 2) this.clue = this.round; }
  private tour(sites: Site[], count: number, each: (site: Site) => boolean, passing: boolean): boolean {
    const todo = sites.filter(x => !this.levelled.has(x.id)); let done = 0;
    this.visited.clear();
    while (done < count) {
      if (passing) {
        const hit = todo.findIndex(x => this.visited.has(key(x.at)));
        if (hit >= 0) { const [x] = todo.splice(hit, 1); if (x!.kind === 'district') this.levelled.add(x!.id); done++; this.stop(); continue; }
      }
      const cost = routes(this.grid, this.kind, this.at).cost;
      const next = todo.filter(x => cost.has(key(x.at))).sort((a, b) => cost.get(key(a.at))! - cost.get(key(b.at))!)[0];
      if (!next) return false;
      if (passing) { if (!this.go(next.at) || !this.visited.has(key(next.at))) return false; continue; }
      if (key(next.at) !== key(this.at) && !this.go(next.at)) return false;
      if (!each(next)) return false;
      todo.splice(todo.indexOf(next), 1); done++; this.stop();
    }
    return true;
  }
  condition(c: Condition): boolean {
    switch (c.type) {
      case 'reach': return this.tour(sitesIn(this.s, c.sites), c.count, () => true, true);
      case 'destroy': {
        const sites = sitesIn(this.s, c.sites);
        const districts = sites.every(x => x.kind === 'district');
        return this.tour(sites, c.count, () => this.spend(2), districts);
      }
      case 'interact': return this.tour(sitesIn(this.s, c.sites), c.count, () => this.spend(c.cost), false);
      case 'hold': {
        const site = this.s.map.sites.find(x => x.id === c.site);
        if (!site || (key(site.at) !== key(this.at) && !this.go(site.at))) return false;
        this.stop();
        for (let i = 0; i < c.rounds; i++) this.nextRound();
        return true;
      }
      case 'carry': {
        const [from, to] = [c.from, c.to].map(i => this.s.map.sites.find(x => x.id === i));
        if (!from || !to || (key(from.at) !== key(this.at) && !this.go(from.at)) || !this.spend(1)) return false;
        this.stop();
        if (!this.go(to.at, 1) || !this.spend(1)) return false;
        this.stop();
        return true;
      }
      default: return false;
    }
  }
  plan(p: Plan): Walker | null {
    if (p.type === 'step') return this.condition(p.step.condition) ? this : null;
    if (p.type === 'sequence') { let w: Walker | null = this; for (const x of p.plans) { w = w.plan(x); if (!w) return null; } return w; }
    let current: Walker = this; const rest = [...p.plans];
    for (let i = 0; i < p.need; i++) {
      const tries = rest.map(x => ({ x, w: current.clone().plan(x) })).filter((t): t is { x: Plan; w: Walker } => !!t.w)
        .sort((a, b) => a.w.round - b.w.round || b.w.left - a.w.left);
      if (!tries[0]) return null;
      current = tries[0].w; rest.splice(rest.indexOf(tries[0].x), 1);
    }
    return current;
  }
}

function walk(s: Scenario, grid: Grid, path: Path): Walker | null {
  const start = s.units.find(u => u.seat === path.seat);
  if (!start) return null;
  return new Walker(s, grid, start.kind, start.at, path.seat === 'titan' ? s.levers.titanActions : s.levers.allyActions).plan(path.plan);
}

/**
 * How often monsters see each other in each deal. Leaves out deals with a path that
 * cannot be walked. Needs a scenario whose references are already known to be good.
 */
export function measureCrowding(s: Scenario, deals: Scenario['deals'], known?: Map<string, Walker>): Crowding[] {
  const walks = known ?? new Map<string, Walker>();
  if (!known) { const grid = buildGrid(s.map); for (const p of s.paths) if (p.seat !== 'humans') { const w = walk(s, grid, p); if (w) walks.set(p.id, w); } }
  const share = (a: Walker, b: Walker, sight: number) => {
    const n = Math.min(a.trail.length, b.trail.length); let close = 0;
    for (let i = 0; i < n; i++) if (distance(a.trail[i]!, b.trail[i]!) <= sight) close++;
    return n ? close / n : 0;
  };
  return deals.flatMap(d => {
    const [t, f, b] = [walks.get(d.paths.titan), walks.get(d.paths.flyer), walks.get(d.paths.burrower)];
    return t && f && b ? [{ deal: d.id, titanSeen: Math.max(share(t, f, s.levers.titanSight), share(t, b, s.levers.titanSight)), alliesSeen: share(f, b, s.levers.allySight) }] : [];
  });
}

export function checkScenario(input: unknown): CheckReport {
  const parsed = parseScenario(input);
  if (!parsed.success) {
    const problems = parsed.error.issues.slice(0, 40).map(i => ({ code: 'shape', where: i.path.join('.') || 'scenario', message: i.message }));
    return { ok: false, problems, warnings: [], estimates: [], crowding: [] };
  }
  const s = parsed.data;
  const problems: Problem[] = []; const warnings: Problem[] = [];
  const bad = (code: string, where: string, message: string) => problems.push({ code, where, message });
  const warn = (code: string, where: string, message: string) => warnings.push({ code, where, message });

  // References
  const unique = (what: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const i of ids) { if (seen.has(i)) bad('duplicate', `${what}.${i}`, `The id "${i}" is used more than once.`); seen.add(i); }
    return seen;
  };
  const siteIds = unique('sites', s.map.sites.map(x => x.id));
  unique('units', s.units.map(x => x.id));
  const pathIds = unique('paths', s.paths.map(x => x.id));
  const eventIds = unique('events', s.events.map(x => x.id));
  unique('deals', s.deals.map(x => x.id));
  const allSteps = s.paths.flatMap(p => stepsOf(p.plan));
  const stepIds = unique('steps', allSteps.map(x => x.id));
  const needSite = (id: string, where: string) => { if (!siteIds.has(id)) bad('reference', where, `There is no site "${id}".`); };
  const needSet = (set: SiteSet, count: number, where: string) => {
    if ('ids' in set) set.ids.forEach(i => needSite(i, where));
    const n = sitesIn(s, set).length;
    if (n < count) bad('count', where, `Needs ${count} sites but only ${n} match.`);
  };

  const grid = buildGrid(s.map);
  for (const t of s.map.tiles) if (!grid.has(key(t))) bad('off-map', `map.tiles ${key(t)}`, 'This tile is outside the map.');
  const occupied = new Set<string>();
  for (const x of s.map.sites) {
    const cell = grid.get(key(x.at));
    if (!cell) { bad('off-map', `sites.${x.id}`, 'This site is outside the map.'); continue; }
    if (occupied.has(key(x.at))) bad('overlap', `sites.${x.id}`, 'Two sites share this tile.');
    occupied.add(key(x.at));
    if (x.kind === 'district' && cell.terrain !== 'city') bad('terrain', `sites.${x.id}`, 'A district must be on a city tile.');
  }
  for (const u of s.units) {
    const cell = grid.get(key(u.at));
    if (!cell) bad('off-map', `units.${u.id}`, 'This unit starts outside the map.');
    else if (MOVE_COST[u.kind][cell.terrain] === null) bad('terrain', `units.${u.id}`, `A ${u.kind} cannot start on ${cell.terrain}.`);
    const human = !['titan', 'flyer', 'burrower'].includes(u.kind);
    if (human ? u.seat !== 'humans' : u.seat !== u.kind) bad('seat', `units.${u.id}`, `A ${u.kind} cannot belong to ${u.seat}.`);
  }
  for (const seat of ['titan', 'flyer', 'burrower'] as const)
    if (s.units.filter(u => u.seat === seat).length !== 1) bad('seat', `units (${seat})`, 'This seat needs exactly one unit.');
  if (!s.map.sites.some(x => x.kind === 'base')) bad('reference', 'map.sites', 'Humans need at least one base to return samples to.');
  if (s.units.filter(u => u.seat === 'humans' && u.kind !== 'carrier').length < 3) bad('seat', 'units (humans)', 'Humans need at least three units, or the marked one is easy to find.');

  // Paths
  for (const p of s.paths) {
    const steps = stepsOf(p.plan); const where = `paths.${p.id}`;
    if (steps.length > LIMITS.stepsPerPath.max) bad('steps', where, `At most ${LIMITS.stepsPerPath.max} steps.`);
    if ((p.seat === 'titan') !== (p.reward.type === 'win')) bad('reward', where, 'Only Titan paths win the match, and every Titan path must.');
    if (p.reward.type === 'weapon') { needSite(p.reward.site, where); if (p.seat !== 'humans') bad('reward', where, 'Only humans can have a weapon.'); }
    if (p.reward.type === 'upgrade' && !['flyer', 'burrower'].includes(p.seat)) bad('reward', where, 'Only the Flyer and Burrower can be upgraded.');
    const anyOf = (x: Plan): void => {
      if (x.type === 'step') return;
      if (x.type === 'anyOf' && x.need > x.plans.length) bad('count', where, `"anyOf" needs ${x.need} but offers ${x.plans.length}.`);
      x.plans.forEach(anyOf);
    };
    anyOf(p.plan);
    const branches = (x: Plan): boolean => x.type === 'anyOf' || (x.type === 'sequence' && x.plans.some(branches));
    if (steps.some(x => x.condition.type === 'sample') && branches(p.plan)) bad('steps', where, 'A path with samples must be a plain sequence.');
    for (const st of steps) {
      const c = st.condition; const at = `${where}.${st.id}`;
      if (c.type === 'hold') needSite(c.site, at);
      else if (c.type === 'carry') { needSite(c.from, at); needSite(c.to, at); }
      else if (c.type !== 'sample') needSet(c.sites, c.count, at);
      if ((c.type === 'sample' || c.type === 'protect') !== (p.seat === 'humans')) bad('seat', at, 'Humans use "sample" and "protect"; monsters use the other conditions.');
      if (c.type === 'destroy' && p.seat !== 'titan') bad('seat', at, 'Only the Titan can have a "destroy" step.');
    }
  }
  for (const p of s.paths) {
    const total = stepsOf(p.plan).reduce((a, x) => a + (x.condition.type === 'sample' ? x.condition.count : 0), 0);
    if (p.reward.type === 'weapon' && total !== s.levers.samplesNeeded)
      bad('lever', `paths.${p.id}`, `Its sample steps add up to ${total}, but the samplesNeeded lever is ${s.levers.samplesNeeded}. Make them equal.`);
  }
  if (s.levers.weaponDamage >= s.levers.titanHealth) bad('lever', 'levers.weaponDamage', 'The weapon must wound, not kill: keep it below titanHealth.');

  // Finite forces: what the humans start with is all they ever get
  if (s.formations && s.levers.squadsPerRound !== 0) bad('forces', 'levers.squadsPerRound', 'With formations there are no replacements, so this must be 0.');
  for (const u of s.units) if (u.strength !== undefined && (!s.formations || u.seat !== 'humans')) bad('forces', `units.${u.id}`, 'Only human units in a scenario with formations have strength.');

  // Events: known references and no cycles
  for (const e of s.events) {
    const where = `events.${e.id}`; const t = e.trigger;
    for (const a of e.after) if (!eventIds.has(a)) bad('reference', where, `There is no event "${a}".`);
    if (t.type === 'stepDone' && !stepIds.has(t.step)) bad('reference', where, `There is no step "${t.step}".`);
    if (t.type === 'siteEntered') needSite(t.site, where);
    if (t.type === 'sitesDestroyed') needSet(t.sites, t.count, where);
    if (t.type === 'eventFired' && !eventIds.has(t.event)) bad('reference', where, `There is no event "${t.event}".`);
    for (const f of e.effects) {
      if ('site' in f) needSite(f.site, where);
      if (s.formations && (f.type === 'spawn' || (f.type === 'shift' && f.lever === 'squadsPerRound'))) bad('forces', where, 'With formations no new units may appear during a match.');
      if (f.type === 'spawn') {
        needSite(f.at, where);
        if (f.seat !== 'humans' || ['titan', 'flyer', 'burrower'].includes(f.kind)) bad('seat', where, 'Only human units can be spawned.');
        const site = s.map.sites.find(x => x.id === f.at); const cell = site && grid.get(key(site.at));
        if (cell && MOVE_COST[f.kind][cell.terrain] === null) bad('terrain', where, `A ${f.kind} cannot appear on ${cell.terrain}.`);
      }
      if (f.type === 'terrain' && !grid.has(key(f.at))) bad('off-map', where, 'The changed tile is outside the map.');
      if (f.type === 'shift' && f.lever === 'samplesNeeded') bad('lever', where, 'samplesNeeded cannot change during a match.');
      if (f.type === 'shift') {
        const l = LEVERS[f.lever]; const v = s.levers[f.lever] + f.by;
        if (v < l.min || v > l.max) bad('lever', where, `This would push ${f.lever} to ${v}, outside ${l.min}-${l.max}.`);
      }
    }
  }
  const before = new Map(s.events.map(e => [e.id, [...e.after, ...(e.trigger.type === 'eventFired' ? [e.trigger.event] : [])]]));
  const state = new Map<string, 'open' | 'done'>();
  const cyclic = (id: string): boolean => {
    if (state.get(id) === 'done') return false;
    if (state.get(id) === 'open') return true;
    state.set(id, 'open'); const c = (before.get(id) ?? []).some(cyclic); state.set(id, 'done'); return c;
  };
  for (const e of s.events) if (cyclic(e.id)) bad('cycle', `events.${e.id}`, 'This event waits on itself, so it can never fire.');

  // Deals
  for (const d of s.deals) {
    const where = `deals.${d.id}`;
    for (const seat of SEATS) {
      const p = s.paths.find(x => x.id === d.paths[seat]);
      if (!pathIds.has(d.paths[seat])) bad('reference', where, `There is no path "${d.paths[seat]}".`);
      else if (p!.seat !== seat) bad('seat', where, `Path "${p!.id}" belongs to ${p!.seat}, not ${seat}.`);
    }
    for (const e of d.events) if (!eventIds.has(e)) bad('reference', where, `There is no event "${e}".`);
  }
  for (const seat of SEATS) {
    const used = new Set(s.deals.map(d => d.paths[seat]));
    if (used.size < 2) bad('variety', `deals (${seat})`, 'Each seat needs at least two paths in play, or its secret is known.');
    for (const id of used) for (const other of SEATS) {
      if (other === seat) continue;
      if (new Set(s.deals.filter(d => d.paths[seat] === id).map(d => d.paths[other])).size < 2)
        warn('deduction', `paths.${id}`, `Whoever draws this path can work out the ${other} path before the match starts.`);
    }
  }
  const noWeapon = s.deals.some(d => s.paths.find(p => p.id === d.paths.humans)?.reward.type === 'none');
  const weapon = s.deals.some(d => s.paths.find(p => p.id === d.paths.humans)?.reward.type === 'weapon');
  if (!noWeapon || !weapon) bad('variety', 'deals (humans)', 'Some deals need a weapon and some must have none, or the Titan is never unsure.');
  if (problems.length) return { ok: false, problems, warnings, estimates: [], crowding: [] };

  // Possible, noticeable, and slow enough to answer
  const estimates: PathEstimate[] = [];
  const walks = new Map<string, Walker>();
  for (const p of s.paths) {
    const where = `paths.${p.id}`;
    if (p.seat === 'humans') {
      const n = stepsOf(p.plan).reduce((a, x) => a + (x.condition.type === 'sample' ? x.condition.count : 0), 0);
      const weapon = p.reward.type === 'weapon';
      const fire = weapon ? 2 * n + 2 * RULES.launcherDelay : null;
      estimates.push({ path: p.id, seat: p.seat, finishRound: fire, clueRound: weapon ? 2 * n + RULES.launcherDelay : null,
        detail: weapon ? 'Earliest possible shot, ignoring travel. Real matches take longer' : 'No finish: buys time' });
      if (fire && fire > s.levers.roundLimit) bad('too-slow', where, `The weapon cannot fire before round ${fire}.`);
      continue;
    }
    const w = walk(s, grid, p);
    estimates.push({ path: p.id, seat: p.seat, finishRound: w?.round ?? null, clueRound: w?.clue ?? null, detail: 'One route with nobody interfering' });
    if (!w) { bad('unreachable', where, `The ${p.seat} cannot finish this path on this map.`); continue; }
    walks.set(p.id, w);
    if (w.round > s.levers.roundLimit) bad('too-slow', where, `Takes ${w.round} rounds undisturbed; the limit is ${s.levers.roundLimit}.`);
    else if (w.round > s.levers.roundLimit - 2) warn('tight', where, `Finishes in round ${w.round} undisturbed, leaving little room for interference.`);
    if (w.clue === null) bad('no-clue', where, 'There are fewer than two noticeable stops.');
    else if (w.round - w.clue < 2) bad('no-response', where, `The second clue comes in round ${w.clue} and the path ends in round ${w.round}. Leave at least two rounds.`);
  }
  const used = s.paths.filter(p => s.deals.some(d => d.paths[p.seat] === p.id));
  for (const p of used) {
    const w = walks.get(p.id); const start = s.units.find(u => u.seat === p.seat)!.at;
    if (!w?.afterRoundOne) continue;
    const here = w.afterRoundOne;
    const fits = used.some(o => o.seat === p.seat && o.id !== p.id && stepsOf(o.plan)[0] &&
      conditionSites(s, stepsOf(o.plan)[0]!.condition).some(x => distance(here, x.at) < distance(start, x.at)));
    if (!fits) bad('obvious', `paths.${p.id}`, `The first round heads away from every other ${p.seat} path, which gives the secret away.`);
  }
  const titan = estimates.filter(e => e.seat === 'titan' && e.finishRound !== null).map(e => e.finishRound!);
  if (Math.max(...titan) - Math.min(...titan) > 2) warn('uneven', 'paths (titan)', `Titan paths finish between rounds ${Math.min(...titan)} and ${Math.max(...titan)}. The faster ones are probably stronger.`);

  const crowding = measureCrowding(s, s.deals, walks);
  for (const c of crowding) {
    const worst = Math.max(c.titanSeen, c.alliesSeen);
    if (worst > MAX_CROWDING) bad('crowded', `deals.${c.deal}`, `Two monsters can see each other in ${Math.round(worst * 100)}% of rounds; the limit is ${MAX_CROWDING * 100}%. Spread their targets or start them further apart.`);
  }
  return { ok: problems.length === 0, problems, warnings, estimates, crowding };
}
