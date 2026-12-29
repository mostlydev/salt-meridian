import type {
  Condition,
  Hex,
  Levers,
  Scenario,
  Seat,
  Site,
  Terrain,
  UnitId,
  UnitKind,
  SiteId,
} from '../scenario/types.ts';

export type Move =
  | { type: 'move'; unit: UnitId; path: Hex[] }
  /** Unarmed ferry flight to an intact airfield or carrier. */
  | { type: 'transfer'; unit: UnitId; to: Hex }
  /** On a human unit, the Titan's attack is a swat. */
  | { type: 'attack'; unit: UnitId; target: UnitId }
  | { type: 'attackSite'; unit: UnitId; site: SiteId }
  | { type: 'interact'; unit: UnitId; site: SiteId }
  | { type: 'pickUp' | 'drop'; unit: UnitId; site: SiteId }
  | { type: 'breath'; unit: UnitId; tiles: Hex[] }
  | { type: 'barrage'; from: Hex; to: Hex; unit?: UnitId }
  /** Fold unit into target. The receiving formation ends its turn. */
  | { type: 'merge'; unit: UnitId; target: UnitId }
  /** Secret. Views for other seats must not show that it happened. */
  | { type: 'mark'; unit: UnitId }
  | { type: 'useBonus'; bonus: 'scout' | 'target'; at: Hex }
  | { type: 'stance'; unit: UnitId; stance: 'air' | 'landed' | 'surface' | 'tunnel' }
  | { type: 'endTurn' };

export interface SeenUnit {
  id: UnitId;
  seat: Seat;
  kind: UnitKind;
  at: Hex;
  health?: number;
  maxHealth?: number;
  /** Suppression level. Actual sight loss is capped at one hex of sight remaining. */
  suppression?: number;
  sightLost?: number;
  /** Remaining fifths of a human formation. */
  strength?: number;
  /** Private flight orders. All strikes require the same return trip. */
  sortie?: 'ready' | 'returning' | 'refuel';
  stance?: 'air' | 'landed' | 'surface' | 'tunnel';
  stranded?: boolean;
  /** Private. Ground units can still move after firing. */
  fired?: boolean;
  /** Human command only. The carrier this wing will move with. */
  aboard?: UnitId;
  carrying?: boolean;
}
/** Frozen where it was last observed. Never moves until seen again. */
export interface LastSeen {
  kind: UnitKind;
  seat: Seat;
  at: Hex;
  round: number;
  /** Set only after two observed positions. The only basis for a heading arrow. */
  previous?: Hex;
}

/** One action, filtered at impact time for a single observer. */
export interface Combat {
  kind: 'attack' | 'breath' | 'attackSite' | 'barrage' | 'target' | 'weapon';
  from?: Hex;
  attacker?: UnitKind;
  tiles: Hex[];
  hits: Array<{ at: Hex; kind: UnitKind | 'site' | 'launcher'; damage: number; remaining: number }>;
  /** Pressure added and sight lost on this strike, never a research marker. */
  pressure?: number;
  sightLost?: number;
}

/** What a seat saw happen, in order. Used for the hot-seat replay and by bots. */
export interface Sighting {
  round: number;
  text: string;
  at?: Hex;
  unit?: SeenUnit;
  combat?: Combat;
}

/**
 * Everything one seat is allowed to know. The browser, bots and model players
 * get this and nothing else.
 */
export interface SeatView {
  formations?: boolean;
  seat: Seat;
  round: number;
  active: Seat | null;
  title: string;
  intro: string;
  /** Terrain is public. A changed site shows its state, never who changed it or when. */
  tiles: Array<Hex & { terrain: Terrain; visible: boolean }>;
  sites: Array<Site & { state: 'intact' | 'used' | 'destroyed'; stateKnown: boolean }>;
  units: SeenUnit[];
  lastSeen: LastSeen[];
  /** Public. Each blocks one edge and ends with the round. */
  barrages: Array<{ from: Hex; to: Hex }>;
  /** Public once deployed. */
  launcher: { at: Hex; health: number; firesAfterRound: number } | null;
  sightings: Sighting[];
  own: {
    pathTitle: string;
    intro: string;
    steps: Array<{
      text: string;
      progress: number;
      need: number;
      done: boolean;
      targets: SiteId[];
      active: boolean;
      condition: Condition;
    }>;
    actionsLeft: Record<UnitId, number>;
    /** Human command only. Aircraft in transit are absent from the tactical map. */
    transfers?: Array<{ unit: SeenUnit; to: Hex; readyRound: number }>;
    returningUnit?: UnitId | null;
    markedUnit?: UnitId | null;
    samples?: { banked: number; need: number | null };
    barragesLeft?: number;
    /** Distinct rounds of contact. The clue is private to human command. */
    recon?: { rounds: number; clue?: string };
    suppression?: number;
    /** HP dealt by a normal attack against a kaiju, including upgrades. */
    attackDamage?: number;
    fire?: { pressure: number; strikes: number };
    breathReadyIn?: number;
    bonuses?: { scout: number; target: number };
  };
  publicLevers: Partial<Levers>;
  result: MatchResult | null;
}

export interface MatchResult {
  winner: 'titan' | 'alliance';
  /**
   * 'time' can come before the last round, once the Titan could no longer make it.
   * 'impossible' means too few of its targets are left.
   */
  how: 'path' | 'kill' | 'time' | 'impossible';
  round: number;
}

export interface Match {
  view(seat: Seat): SeatView;
  /** Empty when it is not this seat's turn. Must not reveal hidden obstacles or units. */
  legalMoves(seat: Seat): Move[];
  /** Throws on an illegal move and leaves the match unchanged. */
  apply(seat: Seat, move: Move): void;
  readonly active: Seat | null;
  readonly result: MatchResult | null;
  /** Full secret state plus history, for saves and debugging. Never send it to a player. */
  save(): string;
}

/** The same scenario, deal, seed and moves always give the same match. */
export type CreateMatch = (scenario: Scenario, options: { deal?: string; seed: number }) => Match;

/** Direction vectors in axial coordinates. */
export const DIRECTIONS: readonly Hex[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];
export function distance(a: Hex, b: Hex) {
  const q = a.q - b.q,
    r = a.r - b.r;
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
}
