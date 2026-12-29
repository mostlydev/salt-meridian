import { DIRECTIONS, distance, neighbours as adjacent, key, buildGrid } from '../scenario/hex.ts';
import { describeCombat } from './combat.ts';
import type {
  Combat,
  MatchResult,
  Move,
  SeatView,
  LastSeen,
  Sighting,
  SeenUnit,
  CreateMatch,
} from './api.ts';
import { MOVE_COST, LEVERS, RULES, FLYER_LANDED_COST } from '../scenario/catalogue.ts';
import type { Hex, Scenario, Seat, UnitStart, Site, Terrain, Trigger, Effect } from '../scenario/types.ts';
import { Objectives, select } from './objectives.ts';
import { createForecast } from './possible.ts';

const order: Seat[] = ['humans', 'titan', 'flyer', 'burrower'];
const point = ({ q, r }: Hex) => ({ q, r });

const same = (a: Hex, b: Hex) => a.q === b.q && a.r === b.r;

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function perSeat<T>(make: (seat: Seat) => T) {
  return Object.fromEntries(order.map((s) => [s, make(s)])) as Record<Seat, T>;
}
type Unit = UnitStart & {
  hp: number;
  max: number;
  ap: number;
  stance?: SeenUnit['stance'];
  spent: boolean;
  sortie?: NonNullable<SeenUnit['sortie']>;
};
type SiteState = 'used' | 'destroyed' | 'intact';
type Options = { seed: number; deal?: string };
type Logged = { seat: Seat; move: Move };
export function randomSource(seed: number) {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}
function equivalent(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([k, v]) => Object.hasOwn(b, k) && equivalent(v, (b as Record<string, unknown>)[k]),
    )
  );
}

export const createMatch: CreateMatch = (original, options) => {
  // Capture replay inputs before any effects change levers or conditions.
  const initial = JSON.stringify({ scenario: original, options });
  const sc: Scenario = JSON.parse(initial).scenario,
    formations = sc.formations === true,
    L = sc.levers,
    sites = sc.map.sites;
  let roll = randomSource(options.seed)() * sc.deals.reduce((sum, d) => sum + d.weight, 0);
  const deal =
    options.deal === undefined
      ? sc.deals.find((d) => (roll -= d.weight) < 0)
      : sc.deals.find((d) => d.id === options.deal);
  if (!deal) throw new Error('Unknown or empty deal');
  const objectives = perSeat(
    (seat) =>
      new Objectives(
        sc.paths.find((p) => p.id === deal.paths[seat] && p.seat === seat)!,
        sites,
        L.samplesNeeded,
      ),
  );
  const events = sc.events.filter(
    (e) => deal.events.includes(e.id) || !sc.deals.some((d) => d.events.includes(e.id)),
  );
  const fired = new Map<string, number>();
  const log: Logged[] = [];
  const grid = buildGrid(sc.map);
  const terrain = new Map(Array.from(grid, ([k, cell]) => [k, cell.terrain]));
  let satelliteTiles: SeatView['tiles'] | undefined;
  function visibleTiles(seat: Seat) {
    const satellites = seat === 'humans' && RULES.humansSeeAll;
    if (satellites && satelliteTiles) return satelliteTiles;
    const tiles = Array.from(terrain, ([n, t]) => {
      const h = grid.get(n)!.at;
      return { ...h, terrain: t, visible: satellites || canSee(seat, h) };
    });
    if (satellites) {
      tiles.forEach(Object.freeze);
      Object.freeze(tiles);
      satelliteTiles = tiles;
    }
    return tiles;
  }
  const siteAt = (h: Hex) => sites.find((s) => same(h, s.at));
  const site = (id: string) => sites.find((s) => s.id === id)!;
  const states = new Map(sites.map((s) => [s.id, 'intact' as SiteState]));
  const intact = (id: string) => states.get(id) !== 'destroyed';
  const units: Unit[] = [];
  const ids = new Set(sc.units.map((u) => u.id));
  function freshId() {
    let id;
    do {
      id = 'reserve-' + ++serial;
    } while (ids.has(id));
    ids.add(id);
    return id;
  }
  const squad = (u: Unit) => u.seat === 'humans' && u.kind !== 'carrier';
  function spawn(start: UnitStart) {
    const hp =
      start.seat === 'titan'
        ? L.titanHealth
        : start.seat === 'humans'
          ? formations
            ? (start.strength ?? 5)
            : start.kind === 'carrier'
              ? 3
              : 1
          : L.allyHealth;
    units.push({
      ...start,
      ...(formations && start.kind === 'aircraft' ? { sortie: 'ready' as const } : {}),
      hp,
      max: formations && start.seat === 'humans' ? 5 : hp,
      ap: 0,
      spent: false,
      stance: start.kind === 'flyer' ? 'air' : start.kind === 'burrower' ? 'surface' : undefined,
    });
  }
  sc.units.forEach(spawn);
  const byId = (id: string) => units.find((u) => u.id === id);
  const own = (seat: Seat) => units.filter((u) => u.seat === seat);
  const titan = () => units.find((u) => u.seat === 'titan')!;
  const airfields = sites.filter((s) => s.kind === 'base');
  const bases = () => [
    ...airfields.filter((s) => intact(s.id)),
    ...units.filter((u) => u.kind === 'carrier'),
  ];
  // Keep a reference to the actual destination, so a moving carrier is followed
  // and a sunk carrier cannot be mistaken for another ship at its old position.
  const transfers: Array<{ unit: Unit; destination: Unit | Site; readyRound: number }> = [];
  function arrivals() {
    const live = bases();
    for (const flight of transfers.slice()) {
      if (flight.readyRound > round) continue;
      transfers.splice(transfers.indexOf(flight), 1);
      const { unit, destination } = flight;
      const divert = !live.includes(destination);
      const dock = divert
        ? live.slice().sort((a, b) => distance(a.at, destination.at) - distance(b.at, destination.at))[0]
        : destination;
      if (!dock) {
        tell('Squadron lost. No landing sites remain.', destination.at, ['humans']);
        continue;
      }
      unit.at = dock.at;
      units.push(unit);
      tell(divert ? 'Squadron diverted to alternate base.' : 'Squadron ready for launch.', dock.at, [
        'humans',
      ]);
    }
  }
  const covered = (p: Hex) =>
    airfields.some((b) => intact(b.id) && distance(p, b.at) <= 6) ||
    units.some((u) => u.kind === 'carrier' && distance(p, u.at) <= 6);
  const stranded = (u: Unit) => u.kind === 'aircraft' && !covered(u.at);
  const homeDistance = (p: Hex) => bases().reduce((best, b) => Math.min(best, distance(b.at, p)), Infinity);
  // Only surviving observers count towards intelligence, once per round.
  const observers = new Set<string>();
  let recon = 0,
    pressure = 0;
  let strikes = 0;
  const suppression = () => (strikes < 2 ? 0 : Math.min(2, Math.floor(pressure / 10)));
  const sightLoss = () => Math.min(suppression(), L.titanSight - 1);
  const kaijuDamage = (seat: Seat) => (seat === 'titan' ? L.titanAttack : L.allyAttack) + boost[seat];
  const sight = () => L.titanSight - sightLoss();
  let round = 1,
    active: Seat = 'humans',
    outcome: MatchResult | null = null,
    serial = 0;
  let marked: string | null = null,
    returning: string | null = null,
    banked = 0,
    sampled = false,
    taken = false;
  let barrage: SeatView['barrages'][number] | undefined,
    barragesUsed = 0,
    breathAt = 1;
  let launchRound = 0,
    launcher: SeatView['launcher'] = null;
  let entry: { site: string; by: Seat } | undefined;
  const bonus = perSeat(() => ({ scout: 0, target: 0 }));
  const boost = perSeat(() => 0);
  const scouts = perSeat(() => [] as Hex[]);
  const intel = perSeat(() => ({
    seen: new Map<
      string,
      { alias: string; at: Hex; previous?: Hex; round: number; kind: Unit['kind']; seat: Seat }
    >(),
    stamps: [] as LastSeen[],
    known: new Map<string, SiteState>(),
    log: [] as Sighting[],
    counter: 0,
  }));
  const canSee = (seat: Seat, p: Hex) =>
    (seat === 'humans' && RULES.humansSeeAll) ||
    scouts[seat].some((h) => distance(p, h) <= 2) ||
    units.some(
      (u) =>
        u.seat === seat && !stranded(u) && distance(u.at, p) <= (seat === 'titan' ? sight() : L.allySight),
    );
  function refresh() {
    for (const seat of order) {
      const i = intel[seat];
      for (const s of sites)
        if (canSee(seat, s.at) || s.kind === 'district' || s.kind === 'base')
          i.known.set(s.id, states.get(s.id)!);
      i.stamps = i.stamps.filter((s) => round - s.round < 3);
      for (const [id, old] of i.seen) {
        const u = byId(id);
        if (!u || u.stance === 'tunnel' || !canSee(seat, u.at)) {
          if (u || !canSee(seat, old.at)) {
            const { alias, ...stamp } = old;
            i.stamps.push(stamp);
          }
          i.seen.delete(id);
        }
      }
      for (const u of units) {
        if (u.seat === seat || u.stance === 'tunnel' || !canSee(seat, u.at)) continue;
        const old = i.seen.get(u.id);
        let alias = old?.alias;
        while (!alias || ids.has(alias)) alias = 'contact-' + ++i.counter;
        const prev = old && (same(old.at, u.at) ? old.previous : old.at);
        i.seen.set(u.id, {
          alias,
          at: u.at,
          round,
          seat: u.seat,
          kind: u.kind,
          ...(prev ? { previous: prev } : {}),
        });
      }
    }
  }
  function tell(text: string, at?: Hex, to: Seat[] | 'all' = 'all') {
    for (const s of to === 'all' ? order : to) {
      const list = intel[s].log;
      list.push({ round, text, ...(at ? { at: point(at) } : {}) });
      // Match length is bounded. Hot seat uses the length as a per-seat cursor.
    }
  }
  function finish(winner: MatchResult['winner'], how: MatchResult['how']) {
    outcome ??= { winner, how, round };
  }
  function destroy(s: Site, credit: boolean) {
    if (!intact(s.id)) return;
    states.set(s.id, 'destroyed');
    if (credit) objectives.titan.credit('destroy', s.id);
    if (launcher && same(launcher.at, s.at)) launcher = null;
    tell(s.name + ' fell.', s.at);
  }
  function hit(u: Unit, n: number) {
    u.hp -= n;
    if (n >= Math.ceil(u.max / 3))
      for (const [step, id] of objectives[u.seat].carrying)
        if (id === u.id) objectives[u.seat].carrying.delete(step);
    if (u.hp > 0) return;
    units.splice(units.indexOf(u), 1);
    if (u.id === returning) returning = null;
    if (u.id === marked) marked = null;
    if (u.seat === 'titan') finish('alliance', 'kill');
  }
  // Take the visibility snapshot before damage removes an observer or
  // suppression shrinks its sight. No internal ids leave this closure.
  function impact(kind: Combat['kind'], tiles: Hex[], actor?: Unit, origin?: Hex) {
    const startPressure = pressure,
      startLoss = sightLoss();
    const reports = perSeat((seat): Combat => {
      const knows = actor && (actor.seat === seat || intel[seat].seen.has(actor.id));
      return {
        kind,
        ...(knows ? { from: point(actor.at), attacker: actor.kind } : origin ? { from: point(origin) } : {}),
        tiles: tiles
          .filter(
            (h) =>
              // Crossings and targeting flares have always given the whole
              // table a location. record() still withholds unseen victims.
              kind === 'barrage' ||
              kind === 'target' ||
              actor?.seat === seat ||
              canSee(seat, h) ||
              own(seat).some((u) => same(u.at, h)),
          )
          .map(point),
        hits: [],
      };
    });
    function record(
      at: Hex,
      kind: Combat['hits'][number]['kind'],
      before: number,
      after: number,
      victim?: Unit,
    ) {
      const remaining = Math.max(0, after);
      for (const seat of order) {
        const report = reports[seat];
        if (!report.tiles.some((h) => same(h, at))) continue;
        if (victim && victim.seat !== seat && !intel[seat].seen.has(victim.id)) continue;
        report.hits.push({ at: point(at), kind, damage: before - remaining, remaining });
      }
    }
    return {
      record,
      strike(v: Unit, amount: number) {
        const before = v.hp;
        if (amount) hit(v, amount);
        record(v.at, v.kind, before, v.hp, v);
      },
      emit() {
        for (const seat of order) {
          const combat = reports[seat],
            at = combat.tiles[0];
          if (!at) continue;
          if (pressure > startPressure && seat === 'humans') combat.pressure = pressure - startPressure;
          if (sightLoss() > startLoss && (seat === 'humans' || seat === 'titan'))
            combat.sightLost = sightLoss() - startLoss;
          // A view can share immutable history without copying every nested
          // impact for every bot decision.
          if (combat.from) Object.freeze(combat.from);
          combat.tiles.forEach(Object.freeze);
          for (const h of combat.hits) {
            Object.freeze(h.at);
            Object.freeze(h);
          }
          Object.freeze(combat.tiles);
          Object.freeze(combat.hits);
          intel[seat].log.push({
            round,
            at,
            text: describeCombat(combat, formations),
            combat: Object.freeze(combat),
          });
        }
      },
    };
  }
  function reward() {
    for (const s of order) {
      const o = objectives[s];
      if (o.rewarded || !o.done()) continue;
      o.rewarded = true;
      const r = o.path.reward;
      if (r.type === 'win') finish('titan', 'path');
      if (r.type === 'weapon') launchRound = round + RULES.launcherDelay;
      if (r.type === 'upgrade') {
        boost[s] += L[r.attack.lever];
        for (const u of own(s)) {
          if (formations && u.seat === 'humans') continue;
          u.max += L[r.health.lever];
          u.hp += L[r.health.lever];
        }
      }
      tell('Objective completed.', undefined, [s]);
    }
  }
  function matches(t: Trigger): boolean {
    switch (t.type) {
      case 'round':
        return round >= t.round;
      case 'eventFired':
        return round >= (fired.get(t.event) ?? Infinity) + t.delay;
      case 'siteEntered':
        return entry?.site === t.site && (t.by === 'anyone' || entry.by === t.by);
      case 'sitesDestroyed':
        return select(sites, t.sites).filter((s) => !intact(s.id)).length >= t.count;
      case 'healthBelow':
        return own(t.seat).some((u) => u.hp * 100 < u.max * t.percent);
      case 'stepDone':
        return order.some((s) =>
          objectives[s].steps.some(
            (p) => p.id === t.step && objectives[s].progress(p) >= objectives[s].need(p),
          ),
        );
    }
  }
  function effect(e: Effect) {
    switch (e.type) {
      case 'announce':
        tell(e.text, undefined, e.to);
        break;
      case 'reveal':
        for (const s of e.to === 'all' ? order : e.to) {
          intel[s].known.set(e.site, states.get(e.site)!);
          tell(site(e.site).name + ' located.', site(e.site).at, [s]);
        }
        break;
      case 'terrain':
        terrain.set(key(e.at), e.becomes);
        satelliteTiles = undefined;
        break;
      case 'bonus':
        bonus[e.seat][e.bonus] += e.uses;
        break;
      case 'damageSite':
        destroy(site(e.site), false);
        break;
      case 'spawn':
        if (formations && e.seat === 'humans') break;
        for (let i = 0; i < e.count; i++)
          spawn({ id: freshId(), seat: e.seat, kind: e.kind, at: site(e.at).at });
        break;
      case 'shift': {
        const spec = LEVERS[e.lever];
        L[e.lever] = Math.min(spec.max, Math.max(spec.min, L[e.lever] + e.by));
        L.weaponDamage = Math.min(L.weaponDamage, L.titanHealth - 1);
        break;
      }
    }
  }
  function settle() {
    // A fired id is recorded before its effects, bounding even zero-delay chains.
    let again = true;
    while (again && !outcome) {
      again = false;
      for (const e of events)
        if (!fired.has(e.id) && e.after.every((id) => fired.has(id)) && matches(e.trigger)) {
          fired.set(e.id, round);
          e.effects.forEach(effect);
          again = true;
        }
    }
    entry = undefined;
    reward();
    refresh();
  }
  const carrying = (u: Unit) => [...objectives[u.seat].carrying.values()].includes(u.id);
  function cost(u: Unit, h: Hex) {
    const t = terrain.get(key(h));
    if (!t) return Infinity;
    if (u.kind === 'aircraft' && !covered(h)) return Infinity;
    if (u.sortie === 'returning' && homeDistance(h) >= homeDistance(u.at)) return Infinity;
    const step =
      u.stance === 'landed'
        ? t === 'sea'
          ? null
          : FLYER_LANDED_COST
        : u.stance === 'tunnel'
          ? t === 'sea'
            ? null
            : 2
          : MOVE_COST[u.kind][t];
    if (step === null) return Infinity;
    return (
      step +
      Number(carrying(u)) +
      Number((u.seat === 'titan' && barrage && same(barrage.from, u.at) && same(barrage.to, h)) || false)
    );
  }
  function ready() {
    if (active === 'humans') {
      arrivals();
      strikes = pressure = 0;
      observers.clear();
      taken = false;
      sampled = false;
      marked = null;
      if (round === launchRound) {
        const w = objectives.humans.path.reward;
        if (w.type === 'weapon' && intact(w.site)) {
          launcher = { at: site(w.site).at, health: L.launcherHealth, firesAfterRound: round + 1 };
          tell('Launcher deployed.', launcher.at);
        }
      }
      const b = bases();
      if (!formations && round > 1 && b.length)
        for (
          let i = 0;
          i < L.squadsPerRound && units.filter(squad).length + transfers.length < L.squadCap;
          i++
        )
          spawn({ seat: 'humans', kind: 'aircraft', at: b[(round + i) % b.length]!.at, id: freshId() });
    }
    scouts[active] = [];
    for (const u of own(active)) {
      u.ap =
        active === 'humans'
          ? u.kind === 'aircraft'
            ? 6
            : formations && u.kind === 'tank'
              ? 2
              : 3
          : active === 'titan'
            ? L.titanActions
            : L.allyActions;
      u.spent = false;
      if (u.sortie === 'refuel') u.sortie = 'ready';
    }
    land();
    bank();
  }
  // Make a marked sortie indistinguishable from ordinary strikes. A launch
  // from the base itself still exposes the flight until the Titan responds.
  function land() {
    if (active !== 'humans' || !formations) return;
    for (const u of own('humans')) {
      if (u.sortie === 'returning' && !u.spent && homeDistance(u.at) === 0) {
        u.sortie = 'refuel';
        u.ap = 0;
      }
    }
  }
  function bank() {
    const u = returning && byId(returning);
    if (!u || active !== 'humans' || !bases().some((b) => same(b.at, u.at))) return;
    returning = null;
    taken = true;
    banked++;
    u.ap = 0;
    objectives.humans.credit('sample', String(banked));
    bonus.humans.target += L.sampleBonusUses;
    tell('Observation returned to base.', u.at, ['humans']);
  }
  function end() {
    if (active === 'humans' && marked && sampled) returning = marked;
    if (active === 'titan') {
      if (formations && [...observers].some((id) => byId(id))) recon++;
      const w = objectives.humans.path.reward;
      if (launcher && launcher.firesAfterRound <= round && w.type === 'weapon') {
        if (distance(titan().at, launcher.at) <= w.range) {
          const report = impact('weapon', [titan().at], undefined, launcher.at);
          report.strike(titan(), L[w.damage.lever]);
          report.emit();
        } else tell('The shot fell short.');
        launcher = null;
      }
    }
    if (outcome) return;
    if (active === 'burrower') {
      for (const seat of order) objectives[seat].endRound(own(seat), intact, round >= L.roundLimit);
      reward();
      if (round >= L.roundLimit) finish('alliance', 'time');
      if (outcome) return;
      round++;
      barrage = undefined;
    }
    active = order[(order.indexOf(active) + 1) % 4]!;
    ready();
  }
  function deck(u: Unit) {
    if (u.kind !== 'aircraft' || u.spent || u.sortie === 'returning' || u.id === returning) return;
    return units.find((ship) => ship.kind === 'carrier' && same(ship.at, u.at));
  }
  const attackCost = (a: Unit, b: Unit) =>
    b.seat === 'humans' ? RULES.swatCost : a.seat === 'humans' ? 1 : 2;
  const canMark = (u: Unit) =>
    (formations ? u.sortie === 'ready' : squad(u)) && !u.spent && !taken && !marked && !returning;
  function moves(seat: Seat): Move[] {
    if (outcome || seat !== active) return [];
    const list: Move[] = [{ type: 'endTurn' }],
      o = objectives[seat],
      steps = o.active();
    const actors = own(seat).filter((u) => u.ap > 0 && !stranded(u));
    const visible = intel[seat].seen;
    for (const u of actors) {
      const unit = u.id;
      for (const h of adjacent(u.at)) if (cost(u, h) <= u.ap) list.push({ type: 'move', unit, path: [h] });
      if (u.sortie === 'returning') continue;
      if (
        u.kind === 'aircraft' &&
        !u.spent &&
        unit !== marked &&
        unit !== returning &&
        !carrying(u) &&
        homeDistance(u.at) === 0 &&
        round + 2 <= L.roundLimit
      ) {
        const offered = new Set([key(u.at)]);
        for (const b of bases()) {
          if (offered.has(key(b.at))) continue;
          list.push({ type: 'transfer', unit, to: point(b.at) });
          offered.add(key(b.at));
        }
      }
      if (formations && squad(u) && !u.spent && !carrying(u) && unit !== marked && unit !== returning) {
        for (const v of actors) {
          if (
            u !== v &&
            u.kind === v.kind &&
            u.hp + v.hp <= 5 &&
            distance(u.at, v.at) <= 1 &&
            !v.spent &&
            !carrying(v) &&
            v.id !== marked &&
            v.id !== returning &&
            v.sortie !== 'returning'
          )
            list.push({ type: 'merge', unit, target: v.id });
        }
        if (
          u.kind === 'tank' &&
          u.ap === 2 &&
          u.hp >= 3 &&
          !barrage &&
          barragesUsed < L.barrages &&
          visible.has(titan().id) &&
          distance(u.at, titan().at) <= 2
        ) {
          for (const to of adjacent(titan().at))
            if (terrain.has(key(to)) && distance(to, u.at) <= 1)
              list.push({ type: 'barrage', unit, from: point(titan().at), to });
        }
      }
      if (canMark(u)) list.push({ type: 'mark', unit });
      if (u.kind === 'burrower' && (u.stance !== 'tunnel' || terrain.get(key(u.at)) !== 'mountain'))
        list.push({ type: 'stance', unit, stance: u.stance === 'tunnel' ? 'surface' : 'tunnel' });
      if (u.kind === 'flyer' && terrain.get(key(u.at)) !== 'sea')
        list.push({ type: 'stance', unit, stance: u.stance === 'air' ? 'landed' : 'air' });
      if (u.stance === 'tunnel') continue;
      for (const [id, contact] of visible) {
        const v = byId(id)!;
        if ((seat === 'titan') === (v.seat === 'titan')) continue;
        if (seat === 'humans' && (u.spent || u.kind === 'carrier' || unit === returning)) continue;
        if (
          u.ap >= attackCost(u, v) &&
          distance(u.at, v.at) <= (seat === 'humans' || v.seat === 'humans' ? 2 : 1)
        )
          list.push({ type: 'attack', unit, target: contact.alias });
      }
      if (seat === 'titan') {
        for (const s of sites)
          if (
            distance(s.at, u.at) <= 1 &&
            intact(s.id) &&
            ((launcher && same(s.at, launcher.at)) ||
              s.kind === 'base' ||
              s.kind === 'district' ||
              steps.some(({ condition: c }) => c.type === 'destroy' && select(sites, c.sites).includes(s)))
          ) {
            const isLauncher = launcher && same(s.at, launcher.at);
            if (u.ap >= (isLauncher ? 1 : 2)) list.push({ type: 'attackSite', unit, site: s.id });
          }
        if (suppression() < 2 && round >= breathAt && u.ap >= RULES.breath.cost && u.ap === L.titanActions)
          for (const d of DIRECTIONS) {
            const tiles = [1, 2]
              .map((k) => ({ q: u.at.q + k * d.q, r: u.at.r + k * d.r }))
              .filter((h) => terrain.has(key(h)));
            if (tiles.length) list.push({ type: 'breath', unit, tiles });
          }
      }
      const s = siteAt(u.at);
      if (!s || !intact(s.id)) continue;
      for (const step of steps) {
        const c = step.condition;
        if (
          c.type === 'interact' &&
          select(sites, c.sites).includes(s) &&
          u.ap >= c.cost &&
          !o.credited.get(step.id)!.has(s.id)
        )
          list.push({ type: 'interact', unit, site: s.id });
        // Sea leaves half points over. They don't pay for lifting or dropping.
        if (c.type === 'carry' && u.ap >= 1) {
          if (c.from === s.id && !o.carrying.has(step.id)) list.push({ type: 'pickUp', unit, site: s.id });
          if (c.to === s.id && o.carrying.get(step.id) === unit)
            list.push({ type: 'drop', unit, site: s.id });
        }
      }
    }
    if (
      !formations &&
      seat === 'humans' &&
      !barrage &&
      barragesUsed < L.barrages &&
      visible.has(titan().id) &&
      actors.some(
        (u) =>
          squad(u) && !u.spent && u.id !== marked && u.id !== returning && distance(u.at, titan().at) <= 2,
      )
    )
      for (const to of adjacent(titan().at))
        if (terrain.has(key(to))) list.push({ type: 'barrage', from: point(titan().at), to });
    if (bonus[seat].target > 0 && seat !== 'titan' && visible.has(titan().id))
      list.push({ type: 'useBonus', bonus: 'target', at: point(titan().at) });
    if (bonus[seat].scout > 0)
      for (const s of sites) list.push({ type: 'useBonus', bonus: 'scout', at: point(s.at) });
    return list;
  }
  function execute(m: Move) {
    const seat = active,
      o = objectives[seat];
    if (m.type === 'endTurn') {
      end();
      return;
    }
    if (m.type === 'barrage') {
      const actor =
        m.unit !== undefined
          ? byId(m.unit)!
          : own('humans').find(
              (u) =>
                squad(u) &&
                u.ap > 0 &&
                !stranded(u) &&
                !u.spent &&
                u.id !== marked &&
                u.id !== returning &&
                distance(u.at, titan().at) <= 2,
            )!;
      actor.ap = 0;
      actor.spent = true;
      barrage = { from: m.from, to: m.to };
      barragesUsed++;
      impact('barrage', [m.to], actor).emit();
      return;
    }
    if (m.type === 'useBonus') {
      bonus[seat][m.bonus]--;
      if (m.bonus === 'scout') scouts[seat].push(m.at);
      else {
        const report = impact('target', [m.at]);
        report.strike(titan(), 1);
        report.emit();
      }
      return;
    }
    const u = byId(m.unit)!;
    switch (m.type) {
      case 'transfer': {
        const destination = bases().find((b) => same(b.at, m.to))!;
        transfers.push({ unit: u, destination, readyRound: round + 2 });
        units.splice(units.indexOf(u), 1);
        tell('Ferry load, no weapons. Ready in round ' + (round + 2) + '.', m.to, ['humans']);
        return;
      }
      case 'merge': {
        const target = byId(m.target)!;
        target.hp += u.hp;
        target.ap = 0;
        target.spent = true;
        units.splice(units.indexOf(u), 1);
        tell('Formations merged.', target.at, ['humans']);
        return;
      }
      case 'mark':
        marked = u.id;
        return;
      case 'stance':
        u.stance = m.stance;
        u.ap--;
        return;
      case 'move': {
        const h = m.path[0]!;
        u.ap -= cost(u, h);
        if (seat === 'titan' && barrage && same(u.at, barrage.from) && same(h, barrage.to))
          barrage = undefined;
        if (u.kind === 'carrier') {
          for (const wing of own('humans')) {
            // An attacking sortie is still exposed until the Titan responds.
            if (deck(wing) === u) wing.at = h;
          }
        }
        u.at = h;
        const s = siteAt(h);
        if (s) {
          entry = { site: s.id, by: seat };
          o.credit('reach', s.id);
          if (seat === 'titan' && s.kind === 'district') destroy(s, true);
        }
        land();
        bank();
        if (u.stance !== 'tunnel')
          tell(
            u.kind + ' moved.',
            h,
            order.filter((a) => a !== seat && canSee(a, h)),
          );
        return;
      }
      case 'attack': {
        const v = byId([...intel[seat].seen].find(([, value]) => value.alias === m.target)![0])!;
        const report = impact('attack', [v.at], u);
        u.ap -= attackCost(u, v);
        u.spent = true;
        if (seat === 'humans') {
          if (formations) {
            // Massed fire needs two formations. Close passes count double.
            strikes++;
            pressure += u.hp * (distance(u.at, v.at) <= 1 ? 2 : 1);
            if (u.kind === 'aircraft') {
              observers.add(u.id);
              u.sortie = 'returning';
              u.ap = 0;
            }
          }
          const c = o.active().find((s) => s.condition.type === 'sample')?.condition;
          if (
            u.id === marked &&
            (c?.type !== 'sample' || distance(u.at, v.at) === RULES.sampleRange[c.method])
          )
            sampled = true;
          report.strike(v, 0);
        } else if (v.seat === 'humans') {
          report.strike(v, formations && squad(v) ? (distance(u.at, v.at) <= 1 ? 3 : 2) : 1);
        } else report.strike(v, kaijuDamage(seat));
        report.emit();
        return;
      }
      case 'attackSite': {
        const s = site(m.site);
        const report = impact('attackSite', [s.at], u);
        if (launcher && same(launcher.at, s.at)) {
          u.ap--;
          report.record(s.at, 'launcher', launcher.health, launcher.health - 1);
          if (--launcher.health <= 0) launcher = null;
        } else {
          u.ap -= 2;
          report.record(s.at, 'site', 1, 0);
          destroy(s, true);
        }
        report.emit();
        return;
      }
      case 'interact': {
        const s = site(m.site);
        const c = o
          .active()
          .map((p) => p.condition)
          .find((c) => c.type === 'interact' && select(sites, c.sites).includes(s))!;
        if (c.type !== 'interact') throw new Error('Missing interaction');
        u.ap -= c.cost;
        o.credit('interact', s.id);
        states.set(s.id, 'used');
        tell(
          s.name + (s.kind === 'town' ? ' searched.' : ' activated.'),
          s.at,
          order.filter((a) => canSee(a, s.at)),
        );
        return;
      }
      case 'pickUp':
      case 'drop': {
        const step = o
          .active()
          .find(
            // Two loads may share a place. Settle the one this unit has in hand.
            ({ id, condition: c }) =>
              c.type === 'carry' &&
              (m.type === 'pickUp'
                ? c.from === m.site && !o.carrying.has(id)
                : c.to === m.site && o.carrying.get(id) === u.id),
          )!;
        u.ap--;
        if (m.type === 'pickUp') o.carrying.set(step.id, u.id);
        else {
          o.carrying.delete(step.id);
          o.credited.get(step.id)!.add(m.site);
        }
        return;
      }
      case 'breath': {
        const report = impact('breath', m.tiles, u);
        u.ap -= RULES.breath.cost;
        breathAt = round + L.breathCooldown;
        for (const h of m.tiles) {
          const s = siteAt(h);
          if (s?.kind === 'district' && intact(s.id) && !(launcher && same(launcher.at, s.at))) {
            report.record(s.at, 'site', 1, 0);
            destroy(s, true);
          }
          for (const v of [...units])
            if (v.seat !== 'titan' && v.stance !== 'tunnel' && same(h, v.at))
              report.strike(v, v.seat === 'humans' ? v.hp : L.titanAttack);
        }
        report.emit();
      }
    }
  }
  function view(seat: Seat): SeatView {
    const i = intel[seat],
      o = objectives[seat];
    const seen: SeenUnit[] = [];
    for (const u of units) {
      const id = u.seat === seat ? u.id : i.seen.get(u.id)?.alias;
      const carrier = seat === 'humans' && deck(u);
      if (id)
        seen.push({
          id,
          seat: u.seat,
          kind: u.kind,
          at: point(u.at),
          health: u.hp,
          maxHealth: u.max,
          ...(formations && u.seat === 'titan' ? { suppression: suppression(), sightLost: sightLoss() } : {}),
          ...(formations && u.seat === 'humans' ? { strength: u.hp } : {}),
          ...(carrier ? { aboard: carrier.id } : {}),
          ...(seat === 'humans' && u.seat === seat && u.spent ? { fired: true } : {}),
          ...(seat === 'humans' && u.sortie ? { sortie: u.sortie } : {}),
          ...(u.stance ? { stance: u.stance } : {}),
          ...(seat === u.seat ? { stranded: stranded(u), carrying: carrying(u) } : {}),
        });
    }
    return {
      seat,
      round,
      active: outcome ? null : active,
      title: sc.title,
      intro: sc.intro,
      tiles: visibleTiles(seat),
      sites: sites.map((s) => ({
        ...s,
        at: point(s.at),
        state: i.known.get(s.id) ?? 'intact',
        stateKnown: i.known.has(s.id),
      })),
      units: seen,
      lastSeen: copy(i.stamps),
      barrages: barrage ? [copy(barrage)] : [],
      launcher: copy(launcher),
      sightings: i.log.map((s) => ({ ...s, ...(s.at ? { at: point(s.at) } : {}) })),
      ...(formations ? { formations: true } : {}),
      publicLevers: {
        ...L,
        ...(formations && (seat === 'titan' || seat === 'humans') ? { titanSight: sight() } : {}),
      },
      result: outcome ? { ...outcome } : null,
      own: {
        ...(formations && (seat === 'humans' || seat === 'titan') ? { suppression: suppression() } : {}),
        ...(formations && seat === 'humans'
          ? {
              fire: { pressure, strikes },
              recon: { rounds: recon, ...(recon >= 3 ? { clue: objectives.titan.path.title } : {}) },
            }
          : {}),
        attackDamage: seat === 'humans' ? 0 : kaijuDamage(seat),
        pathTitle: o.path.title,
        intro: o.path.privateIntro,
        steps: copy(o.view()),
        bonuses: { ...bonus[seat] },
        actionsLeft: Object.fromEntries(
          own(seat).map((u) => [u.id, seat === active && !stranded(u) ? u.ap : 0]),
        ),
        ...(seat === 'titan' ? { breathReadyIn: Math.max(0, breathAt - round) } : {}),
        ...(seat === 'humans'
          ? {
              transfers: transfers.map(({ unit, destination, readyRound }) => ({
                unit: {
                  id: unit.id,
                  kind: unit.kind,
                  at: point(unit.at),
                  seat,
                  health: unit.hp,
                  maxHealth: unit.max,
                  ...(formations ? { strength: unit.hp } : {}),
                },
                to: point(destination.at),
                readyRound,
              })),
              markedUnit: marked,
              returningUnit: returning,
              barragesLeft: Math.max(0, L.barrages - barragesUsed),
              samples: { banked, need: o.path.reward.type === 'weapon' ? L.samplesNeeded : null },
            }
          : {}),
      },
    };
  }
  const forecast = createForecast();
  let pressed = true;
  const ruins = () => sites.reduce((n, s) => n + Number(!intact(s.id)), 0);
  /** Stop as soon as nothing the Titan could still do would win. */
  function conclude() {
    const { verdict, spare } = forecast({
      objectives: objectives.titan,
      terrain,
      intact,
      levers: L,
      waiting: events.filter((e) => !fired.has(e.id)),
      titans: own('titan'),
      round,
      points: active === 'humans' ? null : active === 'titan' ? titan().ap : 0,
    });
    // With turns to spare, looking again when the turn ends is soon enough.
    pressed = spare < 2;
    if (verdict !== 'possible') finish('alliance', verdict === 'time' ? 'time' : 'impossible');
  }
  ready();
  settle();
  return {
    get active() {
      return outcome ? null : active;
    },
    get result() {
      return outcome ? { ...outcome } : null;
    },
    view,
    legalMoves: moves,
    apply(seat, move) {
      const selected = moves(seat).find((m) => equivalent(m, move));
      if (!selected) throw new Error('Illegal move');
      log.push({ seat, move: selected });
      const before = ruins();
      execute(selected);
      settle();
      if (!outcome && ((seat === 'titan' && pressed) || selected.type === 'endTurn' || ruins() > before)) conclude();
    },
    save() {
      return JSON.stringify({ version: 1, ...JSON.parse(initial), log });
    },
  };
};
export function loadMatch(save: string): import('./api.ts').Match {
  const data = JSON.parse(save) as { version: number; scenario: Scenario; options: Options; log: Logged[] };
  if (data.version !== 1) throw new Error('Unsupported save version');
  const match = createMatch(data.scenario, data.options);
  for (const { seat, move } of data.log) match.apply(seat, move);
  return match;
}
