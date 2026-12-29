/**
 * The scenario contract. A scenario is plain JSON: a language model, the random
 * assembler or a person can write one. It never contains code.
 *
 * Everything outside `deals` is PUBLIC and must read the same whichever deal is
 * drawn. Everything inside `deals` is secret to the seat it belongs to.
 */

export type Seat = 'titan' | 'humans' | 'flyer' | 'burrower';
export type Terrain = 'plains' | 'city' | 'mountain' | 'sea';
export type SiteKind =
  | 'district' | 'town' | 'reactor' | 'shrine' | 'relic' | 'feeding' | 'lair' | 'base' | 'landmark';
export type UnitKind = 'titan' | 'flyer' | 'burrower' | 'tank' | 'aircraft' | 'ship' | 'carrier';

/**
 * Axial coordinates on a flat-top hex grid. The map is a RECTANGLE of
 * width x height tiles, not a range of q and r: r is negative toward the upper
 * right. Convert with fromColRow / toColRow in hex.ts.
 */
export interface Hex { q: number; r: number }

/** Any `string` id below refers to an id declared elsewhere in the same scenario. */
export type SiteId = string;
export type UnitId = string;
export type StepId = string;
export type EventId = string;

export interface Site { id: SiteId; kind: SiteKind; at: Hex; name: string }
export interface UnitStart {
  id: UnitId; seat: Seat; kind: UnitKind; at: Hex; name?: string;
  /** Human formations only: how much of the unit is left, 1-5. Left out means 5. */
  strength?: number;
}

/** Picks sites by id, or by kind. `kind` means every site of that kind. */
export type SiteSet = { ids: SiteId[] } | { kind: SiteKind };

/**
 * The things a path can ask for. The acting seat is always the path's own seat.
 * A step's `count` starts from zero when the step becomes active, so "six wards,
 * then eight more" is 6 and 8. A levelled ward counts once in the whole path.
 */
export type Condition =
  | { type: 'reach'; sites: SiteSet; count: number }
  | { type: 'hold'; site: SiteId; rounds: number }
  /** Titan only: level districts, wreck sites. */
  | { type: 'destroy'; sites: SiteSet; count: number }
  /** Spend `cost` action points at each site: drain, decode, awaken, feed. */
  | { type: 'interact'; sites: SiteSet; count: number; cost: number }
  /** Pick up at `from`, bring to `to`. Dropped if the carrier is badly hurt. */
  | { type: 'carry'; from: SiteId; to: SiteId }
  /** Humans only: bank samples by returning marked units to base. */
  | { type: 'sample'; method: 'close' | 'standoff'; count: number }
  /** Keep at least `count` of these sites intact until the last round. */
  | { type: 'protect'; sites: SiteSet; count: number };

export interface Step {
  id: StepId;
  /** Shown only to the seat that owns the path. */
  privateText: string;
  condition: Condition;
  /** What an attentive opponent or ally could notice. Checked by the inference test. */
  tell: string;
}

export type Plan =
  | { type: 'step'; step: Step }
  | { type: 'sequence'; plans: Plan[] }
  | { type: 'anyOf'; need: number; plans: Plan[] };

/**
 * What finishing a path gives. The Titan's wins the match. An ally's gives the
 * alliance a serious attack that still has to be used.
 */
export type Reward =
  | { type: 'win' }
  | { type: 'weapon'; site: SiteId; damage: LeverRef; range: number }
  | { type: 'upgrade'; attack: LeverRef; health: LeverRef }
  /** No finisher; the path helps by buying time. */
  | { type: 'none' };

export interface Path {
  id: string;
  seat: Seat;
  title: string;
  privateIntro: string;
  plan: Plan;
  reward: Reward;
}

/** One possible set of secrets. Every deal must be playable on the public map. */
export interface Deal {
  id: string;
  weight: number;
  /** Exactly one path id per seat. */
  paths: Record<Seat, string>;
  /** Events that exist only in this deal. Their public text must not name the deal. */
  events: EventId[];
}

export type Trigger =
  | { type: 'round'; round: number }
  | { type: 'stepDone'; step: StepId }
  | { type: 'siteEntered'; site: SiteId; by: Seat | 'anyone' }
  | { type: 'sitesDestroyed'; sites: SiteSet; count: number }
  | { type: 'healthBelow'; seat: 'titan' | 'flyer' | 'burrower'; percent: number }
  | { type: 'eventFired'; event: EventId; delay: number };

export type Effect =
  | { type: 'spawn'; seat: Seat; kind: UnitKind; at: SiteId; count: number }
  | { type: 'reveal'; site: SiteId; to: Seat[] | 'all' }
  | { type: 'terrain'; at: Hex; becomes: Terrain }
  | { type: 'damageSite'; site: SiteId }
  | { type: 'bonus'; seat: Seat; bonus: 'scout' | 'target'; uses: number }
  /** Changes a lever during the match, still within its limits. */
  | { type: 'shift'; lever: LeverId; by: number }
  | { type: 'announce'; to: Seat[] | 'all'; text: string };

/** An event fires at most once, when its trigger is met and `after` have fired. */
export interface StoryEvent {
  id: EventId;
  title: string;
  after: EventId[];
  trigger: Trigger;
  effects: Effect[];
}

/** Numbers the tuner may change. Limits live in the catalogue, not the scenario. */
export type LeverId =
  | 'roundLimit' | 'titanActions' | 'allyActions' | 'titanHealth' | 'allyHealth'
  | 'titanAttack' | 'allyAttack' | 'upgradeAttack' | 'upgradeHealth'
  | 'weaponDamage' | 'launcherHealth' | 'samplesNeeded' | 'barrages'
  | 'titanSight' | 'allySight'
  | 'squadsPerRound' | 'squadCap' | 'breathCooldown' | 'sampleBonusUses';
export type Levers = Record<LeverId, number>;
export type LeverRef = { lever: LeverId };

export interface ArtDirection {
  /** Small set of colours for map and accents, as #rrggbb. */
  palette: { land: string; sea: string; city: string; titan: string; humans: string; sites: string };
  /** Descriptions of original monsters. The checker cannot judge originality; people must. */
  monsters: Record<'titan' | 'flyer' | 'burrower', { name: string; silhouette: string }>;
}

export interface Scenario {
  version: 1;
  /** Human units are divisions with strength that never gets replaced. Left out means the original rules. */
  formations?: boolean;
  id: string;
  title: string;
  /** Public story. Must hint at every path about equally. */
  intro: string;
  map: { width: number; height: number; base: Terrain; tiles: Array<Hex & { terrain: Terrain }>; sites: Site[] };
  units: UnitStart[];
  paths: Path[];
  events: StoryEvent[];
  deals: Deal[];
  levers: Levers;
  art: ArtDirection;
  source: 'handmade' | 'assembled' | 'model';
}
