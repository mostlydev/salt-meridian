import type { LastSeen, Match, MatchResult, Move, SeatView, SeenUnit, Sighting } from '../engine/api.ts';
import { MOVE_COST, RULES, startingLevers } from '../scenario/catalogue.ts';
import { DIRECTIONS, distance, fromColRow, key } from '../scenario/hex.ts';
import type { Hex, Seat, Site, Terrain, UnitId, UnitKind } from '../scenario/types.ts';
import { hexEquals } from './hex.ts';

interface InternalUnit {
  id: UnitId;
  seat: Seat;
  kind: UnitKind;
  at: Hex;
  health: number;
  ap: number;
  stance: 'air' | 'landed' | 'surface' | 'tunnel';
}

interface InternalSite extends Site {
  state: 'intact' | 'used' | 'destroyed';
}

const SEAT_ORDER: readonly Seat[] = ['titan', 'humans', 'flyer', 'burrower'];

/**
 * Lightweight deterministic Match stub implementing `api.ts` on a rectangular
 * flat-top hex grid (`fromColRow`) for standalone web development and unit tests.
 */
export function createStubMatch(): Match {
  const tiles = new Map<string, Hex & { terrain: Terrain }>();
  const width = 20;
  const height = 14;

  for (let col = 0; col < width; col++) {
    for (let row = 0; row < height; row++) {
      const h = fromColRow(col, row);
      let terrain: Terrain = 'plains';
      // Western bay & southern cove
      if (col <= 3 || (col === 4 && (row <= 2 || row >= 10)) || (col === 5 && row >= 11)) {
        terrain = 'sea';
      } else if (col >= 6 && col <= 9 && row >= 4 && row <= 8) {
        terrain = 'city';
      } else if (
        (col >= 13 && col <= 15 && row >= 2 && row <= 6) ||
        (col === 12 && row >= 3 && row <= 5) ||
        (col >= 14 && col <= 16 && row >= 9 && row <= 11)
      ) {
        terrain = 'mountain';
      }
      tiles.set(key(h), { q: h.q, r: h.r, terrain });
    }
  }

  const sites: InternalSite[] = [];
  let districtIdx = 1;
  for (const t of tiles.values()) {
    if (t.terrain === 'city') {
      sites.push({
        id: `d${districtIdx}`,
        kind: 'district',
        at: { q: t.q, r: t.r },
        name: `Sector ${districtIdx}`,
        state: districtIdx === 1 || districtIdx === 6 ? 'destroyed' : 'intact',
      });
      districtIdx++;
    }
  }
  const place = (col: number, row: number): Hex => fromColRow(col, row);
  sites.push(
    { id: 'town-1', kind: 'town', at: place(5, 2), name: 'Kura Port', state: 'intact' },
    { id: 'town-2', kind: 'town', at: place(11, 9), name: 'Oka Valley', state: 'intact' },
    { id: 'reactor-1', kind: 'reactor', at: place(5, 7), name: 'Bay Reactor', state: 'intact' },
    { id: 'reactor-2', kind: 'reactor', at: place(11, 4), name: 'North Reactor', state: 'intact' },
    { id: 'shrine-1', kind: 'shrine', at: place(16, 3), name: 'Sky Shrine', state: 'intact' },
    { id: 'shrine-2', kind: 'shrine', at: place(17, 10), name: 'Basalt Shrine', state: 'used' },
    { id: 'base-1', kind: 'base', at: place(11, 11), name: 'Airbase Alpha', state: 'intact' },
  );

  const units: InternalUnit[] = [
    { id: 'titan-1', seat: 'titan', kind: 'titan', at: place(5, 5), health: 30, ap: 6, stance: 'surface' },
    { id: 'jet-1', seat: 'humans', kind: 'aircraft', at: place(7, 4), health: 1, ap: 4, stance: 'air' },
    { id: 'jet-2', seat: 'humans', kind: 'aircraft', at: place(8, 7), health: 1, ap: 4, stance: 'air' },
    { id: 'tank-1', seat: 'humans', kind: 'tank', at: place(6, 7), health: 1, ap: 3, stance: 'surface' },
    { id: 'tank-2', seat: 'humans', kind: 'tank', at: place(7, 6), health: 1, ap: 3, stance: 'surface' },
    { id: 'carrier-1', seat: 'humans', kind: 'carrier', at: place(2, 9), health: 3, ap: 2, stance: 'surface' },
    { id: 'ship-1', seat: 'humans', kind: 'ship', at: place(3, 6), health: 2, ap: 3, stance: 'surface' },
    { id: 'flyer-1', seat: 'flyer', kind: 'flyer', at: place(10, 3), health: 12, ap: 4, stance: 'air' },
    { id: 'burrower-1', seat: 'burrower', kind: 'burrower', at: place(10, 8), health: 12, ap: 4, stance: 'surface' },
  ];

  const levers = startingLevers();
  let round = 1;
  let activeIdx = 0;
  let result: MatchResult | null = null;
  let markedUnit: UnitId | null = 'jet-1';
  let barragesLeft = levers.barrages;
  let breathReadyIn = 0;
  let activeBarrages: Array<{ from: Hex; to: Hex }> = [
    { from: place(5, 5), to: place(6, 5) },
  ];
  const sightings: Record<Seat, Sighting[]> = {
    titan: [
      { round: 1, text: 'Landfall at the western harbor edge.', at: place(5, 5) },
      { round: 1, text: 'Artillery barrage laid across Sector 5 approach.', at: place(6, 5) },
    ],
    humans: [
      { round: 1, text: 'Satellite lock acquired across the theater.', at: place(5, 5) },
    ],
    flyer: [{ round: 1, text: 'Thermal plume detected over the bay.', at: place(10, 3) }],
    burrower: [{ round: 1, text: 'Seismic wave recorded from the western coast.', at: place(10, 8) }],
  };
  const lastSeenBySeat: Record<Seat, Map<UnitId, LastSeen>> = {
    titan: new Map([
      ['flyer-1', { kind: 'flyer', seat: 'flyer', at: place(10, 3), round: 1, previous: place(11, 2) }],
    ]),
    humans: new Map(),
    flyer: new Map(),
    burrower: new Map(),
  };

  function isVisibleTo(seat: Seat, h: Hex): boolean {
    if (seat === 'humans') return true;
    for (const u of units) {
      if (u.seat !== seat || u.health <= 0) continue;
      if (distance(u.at, h) <= 4) return true;
    }
    return false;
  }

  function refreshLastSeen(seat: Seat): void {
    const map = lastSeenBySeat[seat];
    for (const u of units) {
      if (u.seat === seat || u.health <= 0) continue;
      if (u.stance === 'tunnel') continue;
      if (isVisibleTo(seat, u.at)) {
        const existing = map.get(u.id);
        const entry: LastSeen = {
          kind: u.kind,
          seat: u.seat,
          at: { ...u.at },
          round,
          ...(existing && !hexEquals(existing.at, u.at) ? { previous: existing.at } : {}),
        };
        map.set(u.id, entry);
      }
    }
  }

  function siteAt(h: Hex): InternalSite | undefined {
    return sites.find((s) => hexEquals(s.at, h));
  }

  function checkVictory(): void {
    const destroyedDistricts = sites.filter((s) => s.kind === 'district' && s.state === 'destroyed').length;
    if (destroyedDistricts >= 14) {
      result = { winner: 'titan', how: 'path', round };
      return;
    }
    const titan = units.find((u) => u.seat === 'titan');
    if (!titan || titan.health <= 0) {
      result = { winner: 'alliance', how: 'kill', round };
      return;
    }
    if (round > levers.roundLimit) {
      result = { winner: 'alliance', how: 'time', round: levers.roundLimit };
    }
  }

  function startTurnFor(seat: Seat): void {
    if (seat === 'titan' && round > 1) {
      activeBarrages = [];
      if (breathReadyIn > 0) breathReadyIn--;
    }
    for (const u of units) {
      if (u.seat === seat && u.health > 0) {
        u.ap = seat === 'titan' ? levers.titanActions : levers.allyActions;
      }
    }
    refreshLastSeen(seat);
  }

  startTurnFor('titan');

  const match: Match = {
    get active(): Seat | null {
      return result ? null : (SEAT_ORDER[activeIdx] ?? null);
    },
    get result(): MatchResult | null {
      return result;
    },
    view(seat: Seat): SeatView {
      refreshLastSeen(seat);
      const tileList = Array.from(tiles.values()).map((t) => ({
        q: t.q,
        r: t.r,
        terrain: t.terrain,
        visible: isVisibleTo(seat, t),
      }));
      const siteList = sites.map((s) => ({
        id: s.id,
        kind: s.kind,
        at: { ...s.at },
        name: s.name,
        state: s.state,
        stateKnown: isVisibleTo(seat, s.at) || s.state === 'destroyed',
      }));
      const visibleUnits: SeenUnit[] = units
        .filter((u) => {
          if (u.health <= 0) return false;
          if (u.seat === seat) return true;
          if (u.stance === 'tunnel') return false;
          return isVisibleTo(seat, u.at);
        })
        .map((u) => ({
          id: u.id,
          seat: u.seat,
          kind: u.kind,
          at: { ...u.at },
          health: u.health,
          stance: u.stance,
        }));
      const visibleIds = new Set(visibleUnits.map((u) => u.id));
      const frozenStamps: LastSeen[] = [];
      for (const [uid, ls] of lastSeenBySeat[seat].entries()) {
        if (!visibleIds.has(uid)) frozenStamps.push(ls);
      }

      const actionsLeft: Record<UnitId, number> = {};
      for (const u of units) {
        if (u.seat === seat && u.health > 0) actionsLeft[u.id] = u.ap;
      }

      const destroyedDistricts = sites.filter((s) => s.kind === 'district' && s.state === 'destroyed').length;
      const ownMap: Record<Seat, SeatView['own']> = {
        titan: {
          pathTitle: 'Level the Capital',
          intro: 'Crush 14 of the 20 capital districts before the round limit.',
          steps: [
            {
              text: 'Level 14 capital districts',
              progress: destroyedDistricts,
              need: 14,
              done: destroyedDistricts >= 14,
              targets: sites.filter((s) => s.kind === 'district' && s.state === 'intact').map((s) => s.id),
              active: true,
              condition: { type: 'destroy', sites: { kind: 'district' }, count: 14 },
            },
          ],
          actionsLeft,
          breathReadyIn,
        },
        humans: {
          pathTitle: 'Resonance Project',
          intro: 'Mark a squad, engage at range 2, and return it to base.',
          steps: [
            {
              text: 'Bank 3 research samples',
              progress: 1,
              need: levers.samplesNeeded,
              done: false,
              targets: ['base-1'],
              active: true,
              condition: { type: 'sample', method: 'standoff', count: levers.samplesNeeded },
            },
          ],
          actionsLeft,
          markedUnit,
          samples: { banked: 1, need: levers.samplesNeeded },
          barragesLeft,
          bonuses: { scout: 1, target: 0 },
        },
        flyer: {
          pathTitle: 'Awaken at the Shrines',
          intro: 'Visit the eastern shrines to unlock your full strength.',
          steps: [
            {
              text: 'Awaken at 2 shrines',
              progress: sites.filter((s) => s.kind === 'shrine' && s.state === 'used').length,
              need: 2,
              done: false,
              targets: ['shrine-1', 'shrine-2'],
              active: true,
              condition: { type: 'interact', sites: { kind: 'shrine' }, count: 2, cost: 2 },
            },
          ],
          actionsLeft,
        },
        burrower: {
          pathTitle: 'Subterranean Surge',
          intro: 'Channel energy at the ridge shrines and ambush the Titan.',
          steps: [
            {
              text: 'Awaken at 2 shrines',
              progress: sites.filter((s) => s.kind === 'shrine' && s.state === 'used').length,
              need: 2,
              done: false,
              targets: ['shrine-2', 'shrine-1'],
              active: true,
              condition: { type: 'interact', sites: { kind: 'shrine' }, count: 2, cost: 2 },
            },
          ],
          actionsLeft,
        },
      };

      return {
        seat,
        round,
        active: match.active,
        title: 'Salt Meridian (Preview)',
        intro: 'A towering silhouette breaks the western horizon. Every faction moves in silence.',
        tiles: tileList,
        sites: siteList,
        units: visibleUnits,
        lastSeen: frozenStamps,
        barrages: activeBarrages,
        launcher: null,
        sightings: [...sightings[seat]],
        own: ownMap[seat],
        publicLevers: { roundLimit: levers.roundLimit, titanActions: levers.titanActions },
        result,
      };
    },
    legalMoves(seat: Seat): Move[] {
      if (result || match.active !== seat) return [];
      const moves: Move[] = [{ type: 'endTurn' }];
      const ownUnits = units.filter((u) => u.seat === seat && u.health > 0);

      for (const u of ownUnits) {
        if (u.ap > 0) {
          for (const d of DIRECTIONS) {
            const to: Hex = { q: u.at.q + d.q, r: u.at.r + d.r };
            const tile = tiles.get(key(to));
            if (!tile) continue;
            const cost = MOVE_COST[u.kind][tile.terrain];
            if (cost === null) continue;
            const barrageTax = activeBarrages.some(
              (b) =>
                (hexEquals(b.from, u.at) && hexEquals(b.to, to)) ||
                (hexEquals(b.from, to) && hexEquals(b.to, u.at)),
            )
              ? RULES.barrageToll
              : 0;
            if (cost + barrageTax <= u.ap) {
              moves.push({ type: 'move', unit: u.id, path: [to] });
            }
          }
        }
        if (u.ap >= RULES.swatCost) {
          for (const target of units) {
            if (target.seat === seat || target.health <= 0) continue;
            if (distance(u.at, target.at) <= (u.kind === 'aircraft' ? 2 : 1)) {
              moves.push({ type: 'attack', unit: u.id, target: target.id });
            }
          }
        }
        const hereSite = siteAt(u.at);
        if (hereSite && hereSite.state === 'intact' && hereSite.kind === 'shrine' && u.ap >= 2 && seat !== 'titan') {
          moves.push({ type: 'interact', unit: u.id, site: hereSite.id });
        }
        if (u.kind === 'titan' && u.ap >= RULES.breath.cost && breathReadyIn === 0) {
          for (const d of DIRECTIONS) {
            const t1: Hex = { q: u.at.q + d.q, r: u.at.r + d.r };
            const t2: Hex = { q: u.at.q + d.q * 2, r: u.at.r + d.r * 2 };
            if (tiles.has(key(t1)) && tiles.has(key(t2))) {
              moves.push({ type: 'breath', unit: u.id, tiles: [t1, t2] });
            }
          }
        }
        if (seat === 'humans' && u.kind !== 'carrier' && markedUnit === null) {
          moves.push({ type: 'mark', unit: u.id });
        }
      }

      if (seat === 'humans' && barragesLeft > 0 && activeBarrages.length === 0) {
        const titan = units.find((u) => u.seat === 'titan' && u.health > 0);
        if (titan) {
          for (const d of DIRECTIONS) {
            const adj: Hex = { q: titan.at.q + d.q, r: titan.at.r + d.r };
            if (tiles.has(key(adj))) {
              moves.push({ type: 'barrage', from: { ...titan.at }, to: adj });
            }
          }
        }
      }

      return moves;
    },
    apply(seat: Seat, move: Move): void {
      if (result || match.active !== seat) {
        throw new Error(`Not ${seat}'s turn.`);
      }
      if (move.type === 'endTurn') {
        activeIdx = (activeIdx + 1) % SEAT_ORDER.length;
        if (activeIdx === 0) round++;
        checkVictory();
        if (!result) startTurnFor(SEAT_ORDER[activeIdx]!);
        return;
      }
      if (move.type === 'mark') {
        markedUnit = move.unit;
        return;
      }
      if (move.type === 'barrage') {
        if (barragesLeft <= 0) throw new Error('No barrages left.');
        barragesLeft--;
        activeBarrages.push({ from: move.from, to: move.to });
        for (const s of SEAT_ORDER) {
          sightings[s].push({ round, text: 'Artillery barrage laid along a sector edge.', at: move.to });
        }
        return;
      }
      if (move.type === 'useBonus') {
        return;
      }
      const u = units.find((x) => x.id === move.unit && x.seat === seat);
      if (!u) throw new Error('Unit not found.');
      if (move.type === 'move') {
        const dest = move.path[move.path.length - 1];
        if (!dest) throw new Error('Empty path.');
        const tile = tiles.get(key(dest));
        if (!tile) throw new Error('Out of bounds.');
        const cost = MOVE_COST[u.kind][tile.terrain];
        if (cost === null || cost > u.ap) throw new Error('Illegal move cost.');
        u.ap -= cost;
        u.at = { ...dest };
        if (u.kind === 'titan') {
          const s = siteAt(dest);
          if (s && s.kind === 'district' && s.state === 'intact') {
            s.state = 'destroyed';
            for (const other of SEAT_ORDER) {
              sightings[other].push({ round, text: `${s.name} levelled.`, at: { ...dest } });
            }
          }
        }
        checkVictory();
        return;
      }
      if (move.type === 'attack') {
        const target = units.find((x) => x.id === move.target && x.health > 0);
        if (!target) throw new Error('Target not found.');
        u.ap = Math.max(0, u.ap - RULES.swatCost);
        target.health -= u.kind === 'titan' ? levers.titanAttack : 1;
        if (target.health <= 0) {
          for (const other of SEAT_ORDER) {
            if (isVisibleTo(other, target.at)) {
              sightings[other].push({ round, text: `${target.kind} destroyed.`, at: { ...target.at } });
            }
          }
        }
        checkVictory();
        return;
      }
      if (move.type === 'interact') {
        const s = sites.find((x) => x.id === move.site);
        if (!s || s.state !== 'intact') throw new Error('Site unavailable.');
        u.ap = Math.max(0, u.ap - 2);
        s.state = 'used';
        return;
      }
      if (move.type === 'breath') {
        u.ap = Math.max(0, u.ap - RULES.breath.cost);
        breathReadyIn = levers.breathCooldown;
        for (const h of move.tiles) {
          const s = siteAt(h);
          if (s && s.kind === 'district' && s.state === 'intact') {
            s.state = 'destroyed';
            for (const other of SEAT_ORDER) {
              sightings[other].push({ round, text: `${s.name} incinerated by thermal beam.`, at: { ...h } });
            }
          }
          for (const t of units) {
            if (t.seat !== seat && hexEquals(t.at, h)) t.health = 0;
          }
        }
        checkVictory();
        return;
      }
    },
    save(): string {
      return JSON.stringify({ round, activeIdx, units, sites, result });
    },
  };

  return match;
}
