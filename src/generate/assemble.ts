import type { Condition, Deal, Hex, Path, Plan, Reward, Scenario, Seat, Site, SiteKind, Step, StoryEvent, Terrain, UnitStart } from '../scenario/types.ts';
import { startingLevers } from '../scenario/catalogue.ts';
import { buildGrid, distance, forgetRoutes, fromColRow, key, neighbours, routes, toColRow, type Grid } from '../scenario/hex.ts';
import { checkScenario, type CheckReport } from '../scenario/check.ts';
import { seeded, type Random } from './random.ts';

const NAMES: Record<SiteKind, string[]> = {
  district: [], base: ['Fort Alder', 'Gannet Field', 'Station Rook', 'Camp Tern'],
  town: ['Salt Steps', 'Loft', 'Haven', 'Quarry End', 'Millrace', 'Nine Wells', 'Saffron', 'Low Bridge'],
  reactor: ['Weir', 'Needle', 'Lantern', 'Cinder', 'Halyard', 'Marrow'],
  shrine: ['Wind Shrine', 'Reed Shrine', 'Ash Shrine', 'Moss Shrine', 'Heron Shrine', 'Bell Shrine'],
  relic: ['The Sunken Hall', 'The Glass Cairn', 'The Long Barrow', 'The Tide Vault'],
  feeding: ['Ochre Flats', 'Brine Pools', 'Flint Vents', 'Amber Fen', 'Sulphur Cut', 'Kelp Reach'],
  lair: ['The High Roost', 'The Deep Warren'], landmark: ['The Lighthouse'],
};
const PLACES = ['Meridian', 'Harbour', 'Shelf', 'Strait', 'Lowlands', 'Archipelago', 'Causeway', 'Reach'];
const MOODS = ['Salt', 'Copper', 'Quiet', 'Winter', 'Lantern', 'Hollow', 'Cobalt', 'Paper'];
const INTROS = [
  'The tide went out this morning and did not come back. By noon the old bells were ringing by themselves, the reactors had gone to half power, and something had come up from the shelf.',
  'For a month the fishing boats have come home early and will not say why. Now the towns are emptying, the shrines are lit, and the radar shows three shapes where there should be none.',
  'The survey team drilled one core too many. The lights flickered from the coast to the hills, birds left the feeding grounds, and the sea began to move against the wind.',
];

interface Ground { map: Scenario['map']; grid: Grid; land: Hex[]; main: Set<string>; capital: Hex; names: Record<SiteKind, string[]> }

/** Smooth random height field: random bumps, summed. */
function field(random: Random, width: number, height: number, bumps: number, size: number): (c: number, r: number) => number {
  const list = Array.from({ length: bumps }, () => ({ c: random.next() * width, r: random.next() * height, s: size * (0.6 + random.next() * 0.8) }));
  return (c, r) => list.reduce((a, b) => a + Math.exp(-((c - b.c) ** 2 + (r - b.r) ** 2) / (2 * b.s ** 2)), 0);
}

function makeGround(random: Random, width: number, height: number): Ground | null {
  const rough = field(random, width, height, 14, 3.5); const peaks = field(random, width, height, 7, 1.6);
  const tiles: Scenario['map']['tiles'] = [];
  for (let col = 0; col < width; col++) for (let row = 0; row < height; row++) {
    const edge = Math.min(col, row, width - 1 - col, height - 1 - row);
    const land = rough(col, row) * 0.55 + Math.min(edge, 5) * 0.2;
    const terrain: Terrain = edge === 0 || land < 0.75 ? 'sea' : peaks(col, row) > 0.62 ? 'mountain' : 'plains';
    if (terrain !== 'plains') tiles.push({ ...fromColRow(col, row), terrain });
  }
  const map: Scenario['map'] = { width, height, base: 'plains', tiles, sites: [] };
  const grid = buildGrid(map);
  // Largest area a crawling monster can walk
  let main = new Set<string>(); const seen = new Set<string>();
  for (const [k, cell] of grid) {
    if (cell.terrain !== 'plains' || seen.has(k)) continue;
    const area = new Set(routes(grid, 'burrower', cell.at).cost.keys());
    area.forEach(x => seen.add(x));
    if (area.size > main.size) main = area;
  }
  if (main.size < width * height * 0.35) return null;
  const land = [...main].map(k => grid.get(k)!.at);
  // Capital: 20 connected tiles, away from the edges but not always central
  const starts = land.filter(h => { const p = toColRow(h); return p.col > 6 && p.col < width - 7 && p.row > 5 && p.row < height - 6; });
  if (!starts.length) return null;
  const capital = random.pick(starts); const city = [capital]; const inCity = new Set([key(capital)]);
  while (city.length < 20) {
    const edge = city.flatMap(neighbours).filter(h => main.has(key(h)) && !inCity.has(key(h)))
      .sort((a, b) => distance(a, capital) - distance(b, capital));
    if (!edge.length) return null;
    const next = random.pick(edge.slice(0, 4)); city.push(next); inCity.add(key(next));
  }
  city.forEach((at, i) => {
    tiles.push({ ...at, terrain: 'city' }); grid.get(key(at))!.terrain = 'city';
    forgetRoutes(grid);
    map.sites.push({ id: `district${i}`, kind: 'district', at, name: `Ward ${i + 1}` });
  });
  const names = Object.fromEntries(Object.entries(NAMES).map(([k, v]) => [k, random.shuffle(v)])) as Record<SiteKind, string[]>;
  return { map, grid, land, main, capital, names };
}

/** Places sites one at a time, each as far as practical from the others and from the capital. */
function placeSites(random: Random, g: Ground): boolean {
  const wanted: Array<[SiteKind, number]> = [['base', 3], ['reactor', 4], ['town', 5], ['shrine', 5], ['feeding', 5], ['relic', 3], ['lair', 2]];
  const order = random.shuffle(wanted.flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ({ kind, i }))));
  for (const { kind, i } of order) {
    const others = g.map.sites.filter(x => x.kind !== 'district');
    const same = others.filter(x => x.kind === kind);
    let best: Hex | null = null; let score = -1;
    for (let t = 0; t < 40; t++) {
      const at = random.pick(g.land);
      if (g.grid.get(key(at))!.terrain !== 'plains' || distance(at, g.capital) < 5) continue;
      const near = Math.min(99, ...others.map(x => distance(x.at, at)));
      if (near < 3) continue;
      const kin = Math.min(12, ...same.map(x => distance(x.at, at)));
      const value = Math.min(near, 5) + kin + random.next() * 2;
      if (value > score) { score = value; best = at; }
    }
    if (!best) return false;
    g.map.sites.push({ id: `${kind}${i}`, kind, at: best, name: g.names[kind][i] ?? `${kind} ${i + 1}` });
  }
  return true;
}

function placeUnits(random: Random, g: Ground, formations: boolean): UnitStart[] | null {
  const by = (k: SiteKind) => g.map.sites.filter(x => x.kind === k);
  const [roost, warren] = by('lair'); const bases = by('base');
  const sea = [...g.grid.values()].filter(c => c.terrain === 'sea').map(c => c.at);
  // The Titan comes from open water, well away from the capital and both lairs
  const far = sea.filter(h => distance(h, g.capital) >= 9 && distance(h, roost!.at) >= 9 && distance(h, warren!.at) >= 9);
  if (!far.length) return null;
  const titan = random.pick(far);
  const docks = sea.filter(h => distance(h, titan) >= 6 && neighbours(h).filter(n => g.grid.get(key(n))?.terrain === 'sea').length >= 4);
  if (!docks.length) return null;
  const dock = random.pick(docks);
  const escort = neighbours(dock).find(n => g.grid.get(key(n))?.terrain === 'sea')!;
  const beside = (s: Site, n: number) => neighbours(s.at).filter(h => g.main.has(key(h))).slice(0, n);
  const units: UnitStart[] = [
    { id: 'titan', seat: 'titan', kind: 'titan', at: titan },
    { id: 'flyer', seat: 'flyer', kind: 'flyer', at: roost!.at },
    { id: 'burrower', seat: 'burrower', kind: 'burrower', at: warren!.at },
    { id: 'carrier', seat: 'humans', kind: 'carrier', at: dock },
    { id: 'ship', seat: 'humans', kind: 'ship', at: escort },
  ];
  bases.forEach((b, i) => {
    const [a, t] = beside(b, 2);
    if (a) units.push({ id: `jets${i}`, seat: 'humans', kind: 'aircraft', at: a });
    if (t && (formations || i < 2)) units.push({ id: `tanks${i}`, seat: 'humans', kind: 'tank', at: t });
  });
  return formations ? units.map(u => (u.seat === 'humans' ? { ...u, strength: 5 } : u)) : units;
}

const step = (id: string, privateText: string, tell: string, condition: Condition): Plan => ({ type: 'step', step: { id, privateText, tell, condition } satisfies Step });
const sequence = (plans: Plan[]): Plan => ({ type: 'sequence', plans });

function monsterPaths(random: Random, g: Ground, units: UnitStart[], samples: number): Path[] {
  const by = (k: SiteKind) => g.map.sites.filter(x => x.kind === k);
  const startOf = (seat: Seat) => units.find(u => u.seat === seat)!;
  /** Three sites of a kind in a sensible walking order, not always the closest three. */
  const trio = (seat: Seat, kind: SiteKind): Site[] => {
    const u = startOf(seat); let at = u.at; let pool = random.shuffle(by(kind)).slice(0, 3); const out: Site[] = [];
    while (out.length < 3 && pool.length) {
      const cost = routes(g.grid, u.kind, at).cost;
      pool = pool.filter(x => cost.has(key(x.at))).sort((a, b) => cost.get(key(a.at))! - cost.get(key(b.at))!);
      const next = pool.shift(); if (!next) break;
      out.push(next); at = next.at;
    }
    return out;
  };
  const visits = (prefix: string, sites: Site[], cost: number, say: (s: Site, i: number) => [string, string]): Plan =>
    sequence(sites.map((s, i) => { const [text, tell] = say(s, i); return step(`${prefix}${i}`, text, tell, { type: 'interact', sites: { ids: [s.id] }, count: 1, cost }); }));
  const win: Reward = { type: 'win' };
  const paths: Path[] = [
    { id: 'ruin', seat: 'titan', title: 'An empty skyline', reward: win,
      privateIntro: 'The city was built on your back. Stand up.',
      plan: sequence([
        step('ruin0', 'Level six wards of the capital.', 'Wards go dark one after another.', { type: 'destroy', sites: { kind: 'district' }, count: 6 }),
        step('ruin1', 'Level eight more wards.', 'Wards go dark one after another.', { type: 'destroy', sites: { kind: 'district' }, count: 8 }),
      ]) },
    { id: 'drain', seat: 'titan', title: 'Three hearts', reward: win,
      privateIntro: 'They buried three burning hearts in the hills. They were yours first.',
      plan: visits('drain', trio('titan', 'reactor'), 4, s => [`Drain the reactor at ${s.name}.`, `The lights around ${s.name} fail.`]) },
    { id: 'hunt', seat: 'titan', title: 'The last witness', reward: win,
      privateIntro: 'A thousand years ago one family bound you. One of them is still alive. You can smell it.',
      plan: visits('hunt', trio('titan', 'town'), 4, (s, i) => i < 2 ? [`Follow the scent through ${s.name}.`, `${s.name} is searched and left standing.`] : [`Take the last of the family at ${s.name}.`, `Refugees gather at ${s.name}.`]) },
  ];
  const upgrade: Reward = { type: 'upgrade', attack: { lever: 'upgradeAttack' }, health: { lever: 'upgradeHealth' } };
  for (const seat of ['flyer', 'burrower'] as const) {
    const lair = by('lair')[seat === 'flyer' ? 0 : 1]!;
    const relic = random.pick(by('relic').filter(x => distance(x.at, lair.at) >= 6).concat(by('relic').slice(0, 1)));
    paths.push(
      { id: `${seat}-shrines`, seat, title: 'The sleeping bells', reward: upgrade, privateIntro: 'Three bells were hung to keep you asleep. Take back what they hold.',
        plan: visits(`${seat}-shrine`, trio(seat, 'shrine'), 2, s => [`Wake the ${s.name}.`, `The ${s.name} is found spent.`]) },
      { id: `${seat}-hunger`, seat, title: 'Hunger tide', reward: upgrade, privateIntro: 'You are too small for what is coming. Eat.',
        plan: visits(`${seat}-feed`, trio(seat, 'feeding'), 2, s => [`Feed at ${s.name}.`, `${s.name} is stripped bare.`]) },
      { id: `${seat}-relic`, seat, title: 'The long return', reward: upgrade, privateIntro: 'Something of yours was taken and put on show. Bring it home.',
        plan: sequence([
          step(`${seat}-relic0`, `Find what was hidden in ${relic.name}.`, `${relic.name} is broken open.`, { type: 'reach', sites: { ids: [relic.id] }, count: 1 }),
          step(`${seat}-relic1`, `Carry it back to ${lair.name}.`, `Something heavy is carried towards ${lair.name}.`, { type: 'carry', from: relic.id, to: lair.id }),
        ]) },
    );
  }
  const site = random.pick(by('base')).id;
  const weapon: Reward = { type: 'weapon', site, damage: { lever: 'weaponDamage' }, range: 30 };
  const research = (id: string, title: string, method: 'close' | 'standoff', intro: string): Path => ({
    id, seat: 'humans', title, reward: weapon, privateIntro: intro,
    plan: sequence([
      step(`${id}0`, 'Bring home one reading.', 'A squad attacks and heads for base.', { type: 'sample', method, count: 1 }),
      step(`${id}1`, 'Bring home the rest.', 'Squads keep attacking the same way.', { type: 'sample', method, count: samples - 1 }),
    ]),
  });
  paths.push(
    research('needle', 'Glass needle', 'close', 'There is a gap in its hide. Fly close enough to find it.'),
    research('echo', 'Echo net', 'standoff', 'Its bones ring when it is struck. Listen from two tiles away.'),
    { id: 'lights', seat: 'humans', title: 'Keep the lights on', reward: { type: 'none' }, privateIntro: 'There is no weapon. There is you, and there are the others. Buy them time.',
      plan: sequence([
        step('lights0', 'Bring home one reading, so it keeps wondering.', 'A squad attacks and heads for base.', { type: 'sample', method: 'close', count: 1 }),
        step('lights1', 'Keep at least one base standing.', 'Squads stay near the bases.', { type: 'protect', sites: { kind: 'base' }, count: 1 }),
      ]) },
  );
  return paths;
}

function story(random: Random, g: Ground, paths: Path[], formations: boolean): StoryEvent[] {
  const bases = g.map.sites.filter(x => x.kind === 'base');
  const refuge = paths.find(p => p.id === 'hunt')!.plan;
  const last = refuge.type === 'sequence' ? refuge.plans.at(-1) : undefined;
  const pool: StoryEvent[] = [
    { id: 'reserves', title: 'The reserves', after: [], trigger: { type: 'round', round: random.int(4, 6) }, effects: [
      { type: 'spawn', seat: 'humans', kind: 'aircraft', at: random.pick(bases).id, count: 1 },
      { type: 'announce', to: 'all', text: 'Reserve squadrons are in the air.' }] },
    { id: 'blackout', title: 'Blackout', after: [], trigger: { type: 'sitesDestroyed', sites: { kind: 'district' }, count: 5 }, effects: [
      { type: 'announce', to: 'all', text: 'The capital has lost power. The evacuation is over.' },
      { type: 'bonus', seat: 'humans', bonus: 'target', uses: 1 }] },
    { id: 'stormfront', title: 'Storm front', after: [], trigger: { type: 'round', round: random.int(6, 9) }, effects: [
      { type: 'shift', lever: 'titanSight', by: -1 }, { type: 'shift', lever: 'allySight', by: -1 },
      { type: 'announce', to: 'all', text: 'A storm front is crossing the country. Nobody can see far.' }] },
    { id: 'oldwound', title: 'The old wound', after: [], trigger: { type: 'healthBelow', seat: 'titan', percent: 50 }, effects: [
      { type: 'announce', to: 'all', text: 'It is bleeding. It can be hurt.' }] },
  ];
  const usable = formations ? pool.filter(e => !e.effects.some(f => f.type === 'spawn')) : pool;
  const events = random.shuffle(usable).slice(0, 3);
  if (last?.type === 'step' && last.step.condition.type === 'interact' && 'ids' in last.step.condition.sites) {
    const site = last.step.condition.sites.ids[0]!; const name = g.map.sites.find(x => x.id === site)!.name;
    events.push({ id: 'refuge', title: 'The last refuge', after: [], trigger: { type: 'stepDone', step: 'hunt1' }, effects: [
      { type: 'reveal', site, to: 'all' }, { type: 'announce', to: 'all', text: `Every road out of the hills is full. They are all going to ${name}.` }] });
  }
  return events;
}

/** Nine deals in which no path tells its owner what any other seat drew. */
function deals(random: Random, paths: Path[]): Deal[] {
  const of = (seat: Seat) => random.shuffle(paths.filter(p => p.seat === seat).map(p => p.id));
  const [t, h, f, b] = [of('titan'), of('humans'), of('flyer'), of('burrower')];
  return Array.from({ length: 9 }, (_, n) => {
    const i = Math.floor(n / 3); const j = n % 3;
    return { id: `deal${n}`, weight: 1, paths: { titan: t[i]!, humans: h[j]!, flyer: f[(i + j) % 3]!, burrower: b[(i + 2 * j) % 3]! }, events: [] };
  });
}

export interface Assembled { scenario: Scenario; report: CheckReport; attempts: number }

/** Builds random scenarios until one passes the checker. Needs no language model. */
export function assemble(seed: number, options: { width?: number; height?: number; maxAttempts?: number; formations?: boolean; onReject?: (r: CheckReport | null) => void } = {}): Assembled {
  const random = seeded(seed); const max = options.maxAttempts ?? 300; const formations = options.formations ?? false;
  for (let attempts = 1; attempts <= max; attempts++) {
    const g = makeGround(random, options.width ?? 32, options.height ?? 24);
    const units = g && placeSites(random, g) ? placeUnits(random, g, formations) : null;
    if (!g || !units) { options.onReject?.(null); continue; }
    // Good ground is slow to find, so try many sets of secrets on it
    for (let tries = 0; tries < 60; tries++) {
      const levers = { ...startingLevers(), ...(formations ? { squadsPerRound: 0 } : {}) };
      const paths = monsterPaths(random, g, units, levers.samplesNeeded);
      const scenario: Scenario = {
        version: 1, ...(formations ? { formations } : {}), id: `assembled-${seed}`, title: `${random.pick(MOODS)} ${random.pick(PLACES)}`, intro: random.pick(INTROS),
        map: g.map, units, paths, events: story(random, g, paths, formations), deals: deals(random, paths), levers,
        art: {
          palette: { land: '#31494a', sea: '#132934', city: '#ddaa5b', titan: '#94eeec', humans: '#fc745d', sites: '#f8d189' },
          monsters: {
            titan: { name: 'Sounder', silhouette: 'A walking reef with a high arched mantle' },
            flyer: { name: 'Veil', silhouette: 'A split-winged kite with a long forked keel' },
            burrower: { name: 'Gravel', silhouette: 'A broad six-legged excavator with shovel jaws' },
          },
        },
        source: 'assembled',
      };
      const report = checkScenario(scenario);
      if (report.ok) return { scenario, report, attempts };
      options.onReject?.(report);
    }
  }
  throw new Error(`No valid scenario in ${max} attempts for seed ${seed}`);
}
