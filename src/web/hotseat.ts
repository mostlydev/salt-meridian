import type { Match, MatchResult, Move, SeatView, Sighting } from '../engine/api.ts';
import type { Hex, Seat, SiteId, UnitId } from '../scenario/types.ts';
import { hexKey } from './hex.ts';

export type SeatControl = 'human' | 'bot';
export type SeatConfig = Record<Seat, SeatControl>;

export type HotSeatPhase = 'setup' | 'curtain' | 'turn' | 'gameover';

export type ActionMode =
  | 'move'
  | 'attack'
  | 'attackSite'
  | 'interact'
  | 'pickUp'
  | 'drop'
  | 'breath'
  | 'barrage'
  | 'merge'
  | 'transfer'
  | 'mark'
  | 'scout'
  | 'target'
  | 'stance';

export type BotPolicy = (view: SeatView, legal: readonly Move[]) => Move;

export interface CollapseEvent {
  siteId: SiteId;
  at: Hex;
  startedAt: number;
}

export interface HotSeatSnapshot {
  phase: HotSeatPhase;
  round: number;
  /** Which seat is up next (during curtain) or acting now (during turn). */
  pendingSeat: Seat | null;
  /**
   * STRICT PRIVACY INVARIANT:
   * Always null during 'setup' and 'curtain'. Never leaks a seat's view or
   * sightings before that seat explicitly clicks "Reveal Turn".
   */
  view: SeatView | null;
  legalMoves: readonly Move[];
  /** Sightings observed by the active seat since its previous turn. */
  recentSightings: readonly Sighting[];
  selectedUnitId: UnitId | null;
  actionMode: ActionMode;
  result: MatchResult | null;
  /** Sites that transitioned to 'destroyed' on the most recent update. */
  newCollapses: readonly CollapseEvent[];
  seatConfig: SeatConfig;
}

export const SEATS: readonly Seat[] = ['titan', 'humans', 'flyer', 'burrower'];

export const SEAT_LABELS: Record<Seat, string> = {
  titan: 'Titan',
  humans: 'Humans',
  flyer: 'Flyer',
  burrower: 'Burrower',
};

export const SEAT_ACCENTS: Record<Seat, string> = {
  titan: '#38bdf8',
  humans: '#f43f5e',
  flyer: '#fbbf24',
  burrower: '#a3e635',
};

/** Simple deterministic fallback bot if no external bot policy is plugged in. */
export function defaultBotPolicy(view: SeatView, legal: readonly Move[]): Move {
  const priority: Move['type'][] = [
    'attack',
    'attackSite',
    'interact',
    'pickUp',
    'drop',
    'breath',
    'move',
    'barrage',
    'useBonus',
    'endTurn',
  ];
  if (!view.own.markedUnit) {
    const markMove = legal.find((m) => m.type === 'mark');
    if (markMove) return markMove;
  }
  for (const kind of priority) {
    const found = legal.find((m) => m.type === kind);
    if (found) return found;
  }
  return { type: 'endTurn' };
}

export class HotSeatController {
  private match: Match | null = null;
  private seatConfig: SeatConfig = {
    titan: 'human',
    humans: 'bot',
    flyer: 'bot',
    burrower: 'bot',
  };
  private botPolicy: BotPolicy;
  private phase: HotSeatPhase = 'setup';
  private view: SeatView | null = null;
  private legalMoves: Move[] = [];
  private recentSightings: Sighting[] = [];
  private selectedUnitId: UnitId | null = null;
  private actionMode: ActionMode = 'move';
  private sightingCursor: Record<Seat, number> = {
    titan: 0,
    humans: 0,
    flyer: 0,
    burrower: 0,
  };
  private knownSiteStates = new Map<SiteId, 'intact' | 'used' | 'destroyed'>();
  private lastRound = 1;
  private newCollapses: CollapseEvent[] = [];

  constructor(botPolicy: BotPolicy = defaultBotPolicy) {
    this.botPolicy = botPolicy;
  }

  startMatch(match: Match, seatConfig: SeatConfig): HotSeatSnapshot {
    this.match = match;
    this.seatConfig = { ...seatConfig };
    this.sightingCursor = { titan: 0, humans: 0, flyer: 0, burrower: 0 };
    this.knownSiteStates.clear();
    this.newCollapses = [];
    this.view = null;
    this.legalMoves = [];
    this.recentSightings = [];
    this.selectedUnitId = null;
    this.actionMode = 'move';
    this.lastRound = 1;

    this.advanceBotsUntilHumanOrEnd();
    return this.snapshot();
  }

  /**
   * Reveal the pending human seat's turn. Only here is `match.view(seat)`
   * fetched and exposed to the UI.
   */
  revealTurn(nowMs = Date.now()): HotSeatSnapshot {
    if (!this.match || this.phase !== 'curtain') return this.snapshot();
    const seat = this.match.active;
    if (!seat) {
      this.enterGameOver();
      return this.snapshot();
    }
    const v = this.match.view(seat);
    const legal = this.match.legalMoves(seat);
    const prevCount = this.sightingCursor[seat];
    this.recentSightings = v.sightings.slice(prevCount);
    this.sightingCursor[seat] = v.sightings.length;
    this.lastRound = v.round;

    this.newCollapses = this.detectCollapses(v, nowMs);
    this.view = v;
    this.legalMoves = legal;
    this.phase = 'turn';
    this.autoSelectUnit(v, legal);
    return this.snapshot();
  }

  selectUnit(unitId: UnitId | null): HotSeatSnapshot {
    if (this.phase !== 'turn') return this.snapshot();
    this.selectedUnitId = unitId;
    this.actionMode = 'move';
    return this.snapshot();
  }

  setActionMode(mode: ActionMode): HotSeatSnapshot {
    if (this.phase !== 'turn') return this.snapshot();
    this.actionMode = mode;
    return this.snapshot();
  }

  /** Apply a legal move for the active human seat. */
  applyHumanMove(move: Move, nowMs = Date.now()): HotSeatSnapshot {
    if (!this.match || this.phase !== 'turn' || !this.view) {
      throw new Error('Cannot apply move outside an active human turn.');
    }
    const seat = this.view.seat;
    this.match.apply(seat, move);

    if (this.match.result) {
      // Refresh final view for end-of-game board inspection.
      const finalView = this.match.view(seat);
      this.newCollapses = this.detectCollapses(finalView, nowMs);
      this.view = finalView;
      this.legalMoves = [];
      this.phase = 'gameover';
      return this.snapshot();
    }

    if (this.match.active !== seat) {
      // Turn ended: immediately wipe private view so next player never sees it!
      this.view = null;
      this.legalMoves = [];
      this.recentSightings = [];
      this.selectedUnitId = null;
      this.actionMode = 'move';
      this.newCollapses = [];
      this.advanceBotsUntilHumanOrEnd();
      return this.snapshot();
    }

    // Still the same seat's turn: refresh view and legal moves.
    const nextView = this.match.view(seat);
    const nextLegal = this.match.legalMoves(seat);
    this.newCollapses = this.detectCollapses(nextView, nowMs);
    this.view = nextView;
    this.legalMoves = nextLegal;
    this.lastRound = nextView.round;
    // Update sighting cursor for anything generated mid-turn.
    if (nextView.sightings.length > this.sightingCursor[seat]) {
      const added = nextView.sightings.slice(this.sightingCursor[seat]);
      this.recentSightings = [...this.recentSightings, ...added];
      this.sightingCursor[seat] = nextView.sightings.length;
    }
    // Keep selected unit if it still exists and has actions; otherwise re-pick.
    const stillAlive =
      this.selectedUnitId !== null &&
      nextView.units.some((u) => u.id === this.selectedUnitId && u.seat === seat);
    if (!stillAlive) {
      this.autoSelectUnit(nextView, nextLegal);
    }
    return this.snapshot();
  }

  /** Owned units that currently have at least one legal non-endTurn action. */
  readyUnitIds(): UnitId[] {
    if (!this.view) return [];
    const seat = this.view.seat;
    const ready = new Set<UnitId>();
    for (const m of this.legalMoves) {
      if (m.type === 'endTurn') continue;
      if ('unit' in m && m.unit) {
        ready.add(m.unit);
      }
    }
    return this.view.units
      .filter((u) => u.seat === seat && (ready.has(u.id) || (this.view!.own.actionsLeft[u.id] ?? 0) > 0))
      .map((u) => u.id);
  }

  /** True if the active seat still has useful non-endTurn actions left. */
  hasPendingOrders(): boolean {
    return this.legalMoves.some(
      (m) => m.type !== 'endTurn' && m.type !== 'stance',
    );
  }

  /** Helper: legal move destinations for the currently selected unit in `move` mode. */
  moveTargetsForSelected(): Map<string, Extract<Move, { type: 'move' }>> {
    const out = new Map<string, Extract<Move, { type: 'move' }>>();
    if (!this.selectedUnitId) return out;
    for (const m of this.legalMoves) {
      if (m.type === 'move' && m.unit === this.selectedUnitId && m.path.length > 0) {
        const dest = m.path[m.path.length - 1];
        if (dest) out.set(hexKey(dest), m);
      }
    }
    return out;
  }

  /** Helper: all legal moves matching the current unit and action mode. */
  movesForCurrentMode(): Move[] {
    const uid = this.selectedUnitId;
    return this.legalMoves.filter((m) => {
      switch (this.actionMode) {
        case 'move':
          return m.type === 'move' && (!uid || m.unit === uid);
        case 'attack':
          return m.type === 'attack' && (!uid || m.unit === uid);
        case 'attackSite':
          return m.type === 'attackSite' && (!uid || m.unit === uid);
        case 'interact':
          return m.type === 'interact' && (!uid || m.unit === uid);
        case 'pickUp':
          return m.type === 'pickUp' && (!uid || m.unit === uid);
        case 'drop':
          return m.type === 'drop' && (!uid || m.unit === uid);
        case 'breath':
          return m.type === 'breath' && (!uid || m.unit === uid);
        case 'barrage':
          return m.type === 'barrage' && (!m.unit || !uid || m.unit === uid);
        case 'merge':
          return m.type === 'merge' && (!uid || m.unit === uid);
        case 'transfer':
          return m.type === 'transfer' && (!uid || m.unit === uid);
        case 'mark':
          return m.type === 'mark';
        case 'scout':
          return m.type === 'useBonus' && m.bonus === 'scout';
        case 'target':
          return m.type === 'useBonus' && m.bonus === 'target';
        case 'stance':
          return m.type === 'stance' && (!uid || m.unit === uid);
      }
    });
  }

  snapshot(): HotSeatSnapshot {
    const pendingSeat =
      this.match && !this.match.result ? this.match.active : null;
    const round = this.view ? this.view.round : this.lastRound;
    return {
      phase: this.phase,
      round,
      pendingSeat,
      view: this.phase === 'turn' || this.phase === 'gameover' ? this.view : null,
      legalMoves: this.phase === 'turn' ? this.legalMoves : [],
      recentSightings: this.phase === 'turn' ? this.recentSightings : [],
      selectedUnitId: this.phase === 'turn' ? this.selectedUnitId : null,
      actionMode: this.actionMode,
      result: this.match ? this.match.result : null,
      newCollapses: this.newCollapses,
      seatConfig: { ...this.seatConfig },
    };
  }

  private advanceBotsUntilHumanOrEnd(): void {
    if (!this.match) return;
    let safety = 0;
    while (!this.match.result && this.match.active !== null && safety < 512) {
      const seat = this.match.active;
      if (this.seatConfig[seat] === 'human') {
        // Peek only the public round number without retaining the view.
        this.lastRound = this.match.view(seat).round;
        this.phase = 'curtain';
        return;
      }
      const botView = this.match.view(seat);
      this.lastRound = botView.round;
      const legal = this.match.legalMoves(seat);
      const chosen = this.botPolicy(botView, legal);
      this.match.apply(seat, chosen);
      safety++;
    }
    this.enterGameOver();
  }

  private enterGameOver(): void {
    this.phase = 'gameover';
    this.legalMoves = [];
    this.selectedUnitId = null;
    if (this.match && !this.view) {
      // Show Titan view at game over if no human view was active.
      this.view = this.match.view('titan');
      this.lastRound = this.view.round;
    }
  }

  private autoSelectUnit(v: SeatView, legal: readonly Move[]): void {
    const ownUnits = v.units.filter((u) => u.seat === v.seat);
    const activeIds = new Set<UnitId>();
    for (const m of legal) {
      if (m.type !== 'endTurn' && 'unit' in m && m.unit) activeIds.add(m.unit);
    }
    const withMove = ownUnits.find((u) => activeIds.has(u.id) && (v.own.actionsLeft[u.id] ?? 0) > 0);
    if (withMove) {
      this.selectedUnitId = withMove.id;
      this.actionMode = 'move';
      return;
    }
    const withAny = ownUnits.find((u) => activeIds.has(u.id) || (v.own.actionsLeft[u.id] ?? 0) > 0);
    if (withAny) {
      this.selectedUnitId = withAny.id;
      this.actionMode = 'move';
      return;
    }
    this.selectedUnitId = ownUnits[0]?.id ?? null;
    this.actionMode = 'move';
  }

  private detectCollapses(v: SeatView, nowMs: number): CollapseEvent[] {
    const collapses: CollapseEvent[] = [];
    for (const s of v.sites) {
      if (!s.stateKnown) continue;
      const prev = this.knownSiteStates.get(s.id);
      if (prev && prev !== 'destroyed' && s.state === 'destroyed') {
        collapses.push({ siteId: s.id, at: s.at, startedAt: nowMs });
      }
      this.knownSiteStates.set(s.id, s.state);
    }
    return collapses;
  }
}
