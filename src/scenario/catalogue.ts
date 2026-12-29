import type { LeverId, Levers, Terrain, UnitKind } from './types.ts';

export interface LeverSpec {
  min: number; max: number; step: number; start: number;
  /** Which side a higher value is expected to help. Bots confirm it. */
  raises: 'titan' | 'alliance' | 'unclear';
  about: string;
}

/** Starting values are guesses to be tuned, except where DESIGN.md explains them. */
export const LEVERS: Record<LeverId, LeverSpec> = {
  roundLimit:      { min: 8,  max: 24, step: 1, start: 16, raises: 'titan',    about: 'Rounds before the alliance wins by time' },
  titanActions:    { min: 3,  max: 10, step: 1, start: 6,  raises: 'titan',    about: 'Titan action points a round; unused points are lost' },
  allyActions:     { min: 2,  max: 10, step: 1, start: 6,  raises: 'alliance', about: 'Action points for each allied kaiju' },
  titanHealth:     { min: 12, max: 60, step: 2, start: 30, raises: 'titan',    about: 'Damage the Titan can take' },
  allyHealth:      { min: 6,  max: 30, step: 1, start: 12, raises: 'alliance', about: 'Damage an allied kaiju can take' },
  titanAttack:     { min: 2,  max: 10, step: 1, start: 5,  raises: 'titan',    about: 'Titan damage to a kaiju per attack' },
  allyAttack:      { min: 1,  max: 6,  step: 1, start: 2,  raises: 'alliance', about: 'Allied kaiju damage per attack' },
  upgradeAttack:   { min: 0,  max: 6,  step: 1, start: 2,  raises: 'alliance', about: 'Extra attack from a finished kaiju path' },
  upgradeHealth:   { min: 0,  max: 15, step: 1, start: 6,  raises: 'alliance', about: 'Extra health from a finished kaiju path' },
  weaponDamage:    { min: 4,  max: 24, step: 1, start: 14, raises: 'alliance', about: 'Damage from the weapon. Must stay below titanHealth: it wounds, never kills from full' },
  launcherHealth:  { min: 1,  max: 6,  step: 1, start: 3,  raises: 'alliance', about: 'Titan action points needed to wreck the launcher' },
  samplesNeeded:   { min: 2,  max: 5,  step: 1, start: 3,  raises: 'titan',    about: 'Samples needed for the weapon' },
  barrages:        { min: 0,  max: 6,  step: 1, start: 4,  raises: 'alliance', about: 'One-edge, one-round barrages per match' },
  titanSight:      { min: 2,  max: 8,  step: 1, start: 4,  raises: 'titan',    about: 'How many tiles the Titan can see' },
  allySight:       { min: 2,  max: 8,  step: 1, start: 4,  raises: 'alliance', about: 'How many tiles an allied kaiju can see' },
  squadsPerRound:  { min: 0,  max: 3,  step: 1, start: 1,  raises: 'alliance', about: 'Replacement squads a round from surviving bases' },
  squadCap:        { min: 3,  max: 10, step: 1, start: 6,  raises: 'alliance', about: 'Most human squads in play' },
  breathCooldown:  { min: 2,  max: 5,  step: 1, start: 3,  raises: 'alliance', about: 'Rounds between breath attacks' },
  sampleBonusUses: { min: 0,  max: 2,  step: 1, start: 1,  raises: 'alliance', about: 'Bonus uses per banked sample, the same with or without a weapon' },
};

export function startingLevers(): Levers {
  return Object.fromEntries(Object.entries(LEVERS).map(([id, s]) => [id, s.start])) as Levers;
}

/** Action points to enter a tile. null means the unit cannot enter. */
export const MOVE_COST: Record<UnitKind, Record<Terrain, number | null>> = {
  titan:    { plains: 1, city: 2, mountain: 2,    sea: 0.5 },
  flyer:    { plains: 1, city: 1, mountain: 1,    sea: 1 },
  burrower: { plains: 1, city: 2, mountain: null, sea: null },
  tank:     { plains: 1, city: 1, mountain: null, sea: null },
  aircraft: { plains: 1, city: 1, mountain: 1,    sea: 1 },
  ship:     { plains: null, city: null, mountain: null, sea: 1 },
  carrier:  { plains: null, city: null, mountain: null, sea: 1 },
};
export const FLYER_LANDED_COST = 3;

/** Fixed rules, not levers, so every scenario plays by the same basics. */
export const RULES = {
  /** Satellites: humans see every unit on the map except a tunnelling Burrower. Nobody else does. */
  humansSeeAll: true,
  sampleRange: { close: 1, standoff: 2 },
  swatCost: 1,
  barrageToll: 1,
  barragesPerRound: 1,
  barrageClearCost: 1,
  breath: { cost: 4, districts: 2 },
  /** Launcher appears the round after the last sample; it fires a round later, after the Titan's turn. */
  launcherDelay: 1,
} as const;

export const LIMITS = {
  map: { min: 20, max: 44 }, sites: 120, events: 24, eventsPerDeal: 8, effectsPerEvent: 4,
  deals: { min: 3, max: 24 }, stepsPerPath: { min: 2, max: 6 },
} as const;

/** What a scenario must measure to be accepted. Bots only; people still need to playtest. */
export const TARGETS = {
  titanWinOverall: [0.45, 0.55],
  titanWinPerDeal: [0.35, 0.65],
  /** No bot style may beat the average of the others by more than this. */
  maxStyleAdvantage: 0.15,
  /** Share of alliance wins that come only from the clock. */
  maxTimeoutShare: 0.5,
  /** Matches per deal and style pair before a result counts. */
  minMatches: 400,
} as const;
