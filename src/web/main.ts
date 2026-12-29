import lastWatchScenario from '../../scenarios/last-watch.json' with { type: 'json' };
import drownedLineScenario from '../../scenarios/drowned-line.json' with { type: 'json' };
import eleventhBellScenario from '../../scenarios/eleventh-bell.json' with { type: 'json' };
import firstScenario from '../../scenarios/first.json' with { type: 'json' };
import formationsScenario from '../../scenarios/formations.json' with { type: 'json' };
import { chooseMove } from '../bots/index.ts';
import { orderButton, orderInfo } from './orders.ts';
import { icon } from './icons.ts';
import { abilities } from '../engine/abilities.ts';
import type { Move, SeatView } from '../engine/api.ts';
import { createMatch } from '../engine/index.ts';
import { FLYER_LANDED_COST, MOVE_COST, RULES } from '../scenario/catalogue.ts';
import { checkScenario } from '../scenario/check.ts';
import type { Hex, Scenario } from '../scenario/types.ts';
import { hexDistance, hexEquals, hexKey } from './hex.ts';
import {
  HotSeatController,
  SEAT_ACCENTS,
  SEAT_LABELS,
  SEATS,
  type SeatConfig,
} from './hotseat.ts';
import { renderHud, unitLabel } from './hud.ts';
import { renderCombat } from './combat.ts';
import { IMPACT } from './effects.ts';
import { collectNewCombats, SoundEngine } from './sound.ts';
import {
  isTypingElement,
  mapKeyToIntent,
  RevealKeyGuard,
  stepHexCursor,
  targetHexesForMode,
} from './keyboard.ts';
import { drawMinimap, minimapClickToWorld } from './minimap.ts';
import { renderGoals } from './objectives.ts';
import { reachable } from './route.ts';
import { WarRoomScene3D } from './scene3d.ts';

let activeScenario: Scenario = formationsScenario as unknown as Scenario;

function randomSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] ?? Date.now() >>> 0;
}

function startRealMatch(seedOverride?: number) {
  const seed = seedOverride ?? randomSeed();
  return createMatch(activeScenario, { seed });
}

const viewportEl = document.getElementById('viewport')!;
const minimapEl = document.getElementById('minimap') as HTMLCanvasElement;
const titleEl = document.getElementById('scenario-title')!;
const roundPillEl = document.getElementById('round-pill')!;
const seatPillEl = document.getElementById('seat-pill')!;
const pathTitleEl = document.getElementById('path-title')!;
const pathIntroEl = document.getElementById('path-intro')!;
const intelStatusEl = document.getElementById('intel-status')!;
const stepsListEl = document.getElementById('steps-list')!;
const actionBarEl = document.getElementById('action-bar')!;
const sightingsListEl = document.getElementById('sightings-list')!;
const inspectorBodyEl = document.getElementById('inspector-body')!;
const endTurnBtnEl = document.getElementById('btn-end-turn') as HTMLButtonElement;
const endTurnBannerEl = document.getElementById('end-turn-banner')!;
const controlsHintEl = document.getElementById('controls-hint')!;
const ordersHelp = document.getElementById('orders-help')!;
const muteBtnEl = document.getElementById('btn-mute') as HTMLButtonElement;
const musicBtnEl = document.getElementById('btn-music') as HTMLButtonElement;
const sound = new SoundEngine();
const seenSightings = new Map<string, number>();

function syncAudioButtons(): void {
  const muted = sound.isMuted();
  const musicOn = sound.isMusicEnabled() && !muted;
  muteBtnEl.setAttribute('aria-pressed', String(muted));
  muteBtnEl.textContent = muted ? 'Muted [U]' : 'Sound [U]';
  musicBtnEl.setAttribute('aria-pressed', String(!musicOn));
  musicBtnEl.textContent = musicOn ? 'Music [N]' : 'Music off [N]';
  musicBtnEl.disabled = muted;
}

function playMoveCue(move: Move, view: SeatView | null): void {
  if (move.type === 'move') {
    const unit = view?.units.find((u) => u.id === move.unit);
    const heavy = unit?.kind === 'titan' || unit?.kind === 'flyer' || unit?.kind === 'burrower';
    sound.playUi(heavy ? 'move-heavy' : 'move-light');
  } else if (move.type === 'transfer') {
    sound.playUi('transfer');
  } else if (move.type === 'interact') {
    sound.playUi('reveal');
  } else if (move.type === 'merge') {
    sound.playUi('merge');
  } else if (move.type === 'endTurn') {
    sound.playUi('endTurn');
  }
}

function applyMoveWithAudio(move: Move): void {
  const before = controller.snapshot();
  playMoveCue(move, before.view);
  controller.applyHumanMove(move);
}
function clearOrderHints() {
  controlsHintEl.textContent = '';
  ordersHelp.replaceChildren();
}

const curtainEl = document.getElementById('curtain')!;
const curtainSeatEl = document.getElementById('curtain-seat')!;
const curtainRoundEl = document.getElementById('curtain-round')!;
const setupModalEl = document.getElementById('setup-modal')!;
const helpModalEl = document.getElementById('help-modal')!;
const scenarioPresetEl = document.getElementById('scenario-preset') as HTMLSelectElement;
const scenarioFileEl = document.getElementById('scenario-file') as HTMLInputElement;
const scenarioStatusEl = document.getElementById('scenario-status')!;
const startBtnEl = document.getElementById('btn-start') as HTMLButtonElement;
const seatTogglesEl = document.getElementById('seat-toggles')!;
const gameoverModalEl = document.getElementById('gameover-modal')!;
const gameoverTitleEl = document.getElementById('gameover-title')!;
const gameoverDetailEl = document.getElementById('gameover-detail')!;

const controller = new HotSeatController((view, legal) =>
  chooseMove(view, [...legal], 'mixed', Math.random),
);
const seatConfig: SeatConfig = {
  titan: 'human',
  humans: 'human',
  flyer: 'bot',
  burrower: 'bot',
};

const revealGuard = new RevealKeyGuard();
let cursorHex: Hex | null = null;
let targetCycleIndex = -1;
let pendingEndTurnConfirm = false;
let helpOpen = false;
let lastPhase: string = 'setup';

const scene3d = new WarRoomScene3D(viewportEl, {
  onHexClick: (hex) => {
    cursorHex = hex;
    handleHexClick(hex);
  },
  onHexHover: (hex) => {
    if (hex) cursorHex = hex;
    updateInspector(hex);
  },
  unitName: (u) => {
    const v = controller.snapshot().view;
    return v ? unitLabel(u, v) : u.kind;
  },
  // Map icons receive pointer events separately from the underlying board.
  onChoice: (choice) => {
    const snap = controller.snapshot();
    if (snap.phase !== 'turn' || !snap.selectedUnitId) return;
    pendingEndTurnConfirm = false;
    targetCycleIndex = -1;
    cursorHex = choice.at;
    if (choice.walk) walkTo(snap.selectedUnitId, choice.at);
    else if (choice.move) applyMoveWithAudio(choice.move);
    syncUI();
    if (controller.snapshot().phase === 'turn') {
      scene3d.setCursor(choice.at);
      updateInspector(choice.at);
    }
  },
});

function selectById(id: string): void {
  const snap = controller.snapshot();
  if (!snap.view) return;
  const target = snap.view.units.find((u) => u.id === id && u.seat === snap.view!.seat);
  if (!target) return;
  controller.selectUnit(target.id);
  sound.playUi('select');
  cursorHex = target.at;
  targetCycleIndex = -1;
  scene3d.focusHex(target.at, 16);
  scene3d.setCursor(target.at);
  syncUI();
}

function clearSeatDOM(): void {
  cursorHex = null;
  targetCycleIndex = -1;
  pendingEndTurnConfirm = false;
  endTurnBannerEl.classList.add('hidden');
  clearOrderHints();
  pathTitleEl.textContent = '—';
  pathIntroEl.textContent = '—';
  intelStatusEl.textContent = '';
  stepsListEl.replaceChildren();
  sightingsListEl.replaceChildren();
  actionBarEl.replaceChildren();
  inspectorBodyEl.textContent = 'Hover or arrow to any tile to inspect terrain, AP cost, sites, or units.';
  drawMinimap(minimapEl, null, { x: 0, z: 0 });
  const snap = controller.snapshot();
  renderHud(snap, selectById);
  renderCombat(snap);
}

// Each order replaces the view. Reuse a unit's routes across hover events
// in the same view without retaining a previous player's map.
const inspectorRoutes = new WeakMap<SeatView, { id: string; routes: ReturnType<typeof reachable> }>();
function updateInspector(hex: Hex | null): void {
  const snap = controller.snapshot();
  const v = snap.view;
  inspectorBodyEl.replaceChildren();
  if (!hex || !v || snap.phase !== 'turn') {
    inspectorBodyEl.textContent = 'Hover or arrow to any tile to inspect terrain, AP cost, sites, or units.';
    return;
  }
  const tile = v.tiles.find((t) => hexEquals(t, hex));
  const site = v.sites.find((s) => hexEquals(s.at, hex));
  const unit = v.units.find((u) => hexEquals(u.at, hex));
  const sel = v.units.find((u) => u.id === snap.selectedUnitId);
  const lines: string[] = [];

  if (tile) {
    let costNote = '';
    if (sel) {
      let plan = inspectorRoutes.get(v);
      if (plan?.id !== sel.id) {
        plan = { id: sel.id, routes: reachable(v, snap.legalMoves, sel.id) };
        inspectorRoutes.set(v, plan);
      }
      const reach = plan.routes.get(hexKey(hex));
      if (reach) {
        const apLeft = (v.own.actionsLeft[sel.id] ?? 0) - reach.cost;
        costNote = ` · ${reach.cost} AP · ${apLeft} left`;
      } else if (hexDistance(sel.at, hex) === 1) {
        const baseCost =
          sel.kind === 'flyer' && sel.stance === 'landed'
            ? FLYER_LANDED_COST
            : MOVE_COST[sel.kind][tile.terrain];
        if (baseCost === null) {
          costNote = ' · Impassable';
        } else {
          const hasBarrage = v.barrages.some(
            (b) =>
              (hexEquals(b.from, sel.at) && hexEquals(b.to, hex)) ||
              (hexEquals(b.from, hex) && hexEquals(b.to, sel.at)),
          );
          const total = baseCost + (hasBarrage ? RULES.barrageToll : 0);
          costNote = ` · Cost ${total} AP${hasBarrage ? ' (barrage)' : ''} (insufficient)`;
        }
      }
    }
    lines.push(`${tile.terrain.toUpperCase()} (${hex.q}, ${hex.r})${tile.visible ? '' : ' · FOG'}${costNote}`);
  }
  if (site) {
    const st = site.stateKnown ? site.state : 'unconfirmed';
    lines.push(`Site: ${site.name} [${site.kind}, ${st}]`);
  }
  if (unit) {
    const stat =
      unit.strength !== undefined
        ? unit.kind === 'carrier' || unit.kind === 'ship'
          ? ` Hull ${unit.strength}/5`
          : ` Strength ${unit.strength}/5`
        : unit.health !== undefined
          ? ` HP ${unit.health}`
          : '';
    const ap = v.own.actionsLeft[unit.id] !== undefined ? ` AP ${v.own.actionsLeft[unit.id]}` : '';
    const aboard = v.units.filter((x) => x.aboard === unit.id).length;
    const deck =
      unit.kind === 'carrier' && unit.seat === v.seat
        ? aboard === 0 ? ' · Empty deck' : aboard === 1 ? ' · 1 wing aboard' : ` · ${aboard} wings aboard`
        : unit.aboard
          ? ' · On deck'
          : '';
    const stance = unit.stance ? ` · ${unit.stance}` : '';
    const sortie = unit.sortie ? ` · ${unit.sortie.toUpperCase()}` : '';
    const carrying = unit.carrying ? ' · CARRYING' : '';
    const stranded = unit.stranded ? ' · STRANDED' : '';
    lines.push(`Unit: ${unit.kind.toUpperCase()} (${unit.seat})${stat}${ap}${deck}${stance}${sortie}${carrying}${stranded}`);
  }
  if (lines.length === 0) {
    inspectorBodyEl.textContent = 'Open sector';
    return;
  }
  for (const line of lines) {
    const div = document.createElement('div');
    div.textContent = line;
    inspectorBodyEl.appendChild(div);
  }
}

/** Walk a planned route one step at a time, stopping when something new comes into view. */
function walkTo(unitId: string, hex: Hex): void {
  const start = controller.snapshot();
  const plan = start.view && reachable(start.view, start.legalMoves, unitId).get(hexKey(hex));
  if (!plan) return;
  for (const stepHex of plan.path) {
    const cur = controller.snapshot();
    if (cur.phase !== 'turn' || !cur.view) break;
    const stepMove = cur.legalMoves.find(
      (m) =>
        m.type === 'move' &&
        m.unit === unitId &&
        m.path.length > 0 &&
        hexEquals(m.path[m.path.length - 1]!, stepHex),
    );
    if (!stepMove) break;
    const prevUnits = new Set(cur.view.units.map((u) => u.id));
    const prevSightings = cur.view.sightings.length;
    applyMoveWithAudio(stepMove);
    targetCycleIndex = -1;
    syncUI();
    const after = controller.snapshot();
    if (after.phase !== 'turn' || !after.view) break;
    const sawNewUnit = after.view.units.some((u) => !prevUnits.has(u.id));
    const sawNewEvent = after.view.sightings.length > prevSightings;
    if (sawNewUnit || sawNewEvent) break;
  }
  updateInspector(cursorHex);
}

function handleHexClick(hex: Hex): void {
  const snap = controller.snapshot();
  if (snap.phase !== 'turn' || !snap.view) return;
  pendingEndTurnConfirm = false;

  const ownUnitsHere = snap.view.units.filter(
    (u) => u.seat === snap.view!.seat && hexEquals(u.at, hex),
  );
  const selectedUnit = snap.view.units.find((u) => u.id === snap.selectedUnitId);
  const pickSharedUnit = (): typeof ownUnitsHere[number] | undefined => {
    if (ownUnitsHere.length === 0) return undefined;
    const curIdx = ownUnitsHere.findIndex((u) => u.id === snap.selectedUnitId);
    if (curIdx >= 0) {
      return ownUnitsHere[(curIdx + 1) % ownUnitsHere.length];
    }
    const ready = new Set(controller.readyUnitIds());
    return ownUnitsHere.find((u) => ready.has(u.id)) ?? ownUnitsHere[0];
  };
  const ownUnit = pickSharedUnit();
  const modeMoves = controller.movesForCurrentMode();
  const matched = findMoveForHex(modeMoves, snap.view, hex);

  // Clicking the hex where the selected unit already sits steps through shared
  // friendly units on that hex (e.g. Carrier <-> Wing aboard).
  if (
    snap.actionMode === 'move' &&
    selectedUnit &&
    hexEquals(selectedUnit.at, hex) &&
    ownUnitsHere.length > 1 &&
    ownUnit
  ) {
    controller.selectUnit(ownUnit.id);
    cursorHex = ownUnit.at;
    targetCycleIndex = -1;
    syncUI();
    return;
  }

  // In move mode, clicking/confirming an enemy in range attacks it. This comes before
  // walking, so a unit never steps onto something it could have attacked.
  if (snap.actionMode === 'move' && snap.selectedUnitId) {
    const directAttack = snap.legalMoves.find((m) => {
      if (m.type !== 'attack' || m.unit !== snap.selectedUnitId) return false;
      const target = snap.view!.units.find((u) => u.id === m.target);
      return target !== undefined && hexEquals(target.at, hex);
    });
    if (directAttack) {
      applyMoveWithAudio(directAttack);
      targetCycleIndex = -1;
      syncUI();
      return;
    }
  }

  // Multi-hex route walk in move mode: step one legal move at a time, refreshing
  // the screen after each step, stopping on refusal, new visible unit, or new event.
  if (snap.actionMode === 'move' && snap.selectedUnitId) {
    const unitId = snap.selectedUnitId;
    const plan = reachable(snap.view, snap.legalMoves, unitId).get(hexKey(hex));
    if (plan && plan.path.length > 0) {
      const returningToCarrier =
        selectedUnit?.kind === 'aircraft' && ownUnitsHere.some((u) => u.kind === 'carrier');
      if (ownUnit && ownUnit.id !== unitId && !returningToCarrier) {
        controller.selectUnit(ownUnit.id);
        cursorHex = ownUnit.at;
        targetCycleIndex = -1;
        syncUI();
        return;
      }
      walkTo(unitId, hex);
      return;
    }
  }

  const returningToCarrier =
    snap.actionMode === 'move' &&
    selectedUnit?.kind === 'aircraft' &&
    ownUnitsHere.some((u) => u.kind === 'carrier') &&
    matched?.type === 'move';

  if (ownUnit && snap.actionMode === 'move' && ownUnit.id !== snap.selectedUnitId && !returningToCarrier) {
    controller.selectUnit(ownUnit.id);
    cursorHex = ownUnit.at;
    targetCycleIndex = -1;
    syncUI();
    return;
  }

  if (matched) {
    applyMoveWithAudio(matched);
    targetCycleIndex = -1;
    syncUI();
    return;
  }

  if (ownUnit) {
    controller.selectUnit(ownUnit.id);
    sound.playUi('select');
    cursorHex = ownUnit.at;
    targetCycleIndex = -1;
    syncUI();
  }
}

function findMoveForHex(
  moves: readonly Move[],
  view: NonNullable<ReturnType<HotSeatController['snapshot']>['view']>,
  hex: Hex,
): Move | undefined {
  for (const m of moves) {
    if (m.type === 'move') {
      const dest = m.path[m.path.length - 1];
      if (dest && hexEquals(dest, hex)) return m;
    } else if (m.type === 'attack') {
      const target = view.units.find((u) => u.id === m.target);
      if (target && hexEquals(target.at, hex)) return m;
    } else if (m.type === 'interact' || m.type === 'attackSite' || m.type === 'pickUp' || m.type === 'drop') {
      const site = view.sites.find((s) => s.id === m.site);
      if (site && hexEquals(site.at, hex)) return m;
    } else if (m.type === 'breath') {
      if (m.tiles.some((t) => hexEquals(t, hex))) return m;
    } else if (m.type === 'barrage') {
      if (hexEquals(m.to, hex)) return m;
    } else if (m.type === 'merge') {
      const tgt = view.units.find((x) => x.id === m.target);
      if (tgt && hexEquals(tgt.at, hex)) return m;
    } else if (m.type === 'transfer') {
      if (hexEquals(m.to, hex)) return m;
    } else if (m.type === 'mark') {
      const u = view.units.find((x) => x.id === m.unit);
      if (u && hexEquals(u.at, hex)) return m;
    } else if (m.type === 'useBonus') {
      if (hexEquals(m.at, hex)) return m;
    }
  }
  return undefined;
}

function cycleUnit(reverse = false): void {
  const snap = controller.snapshot();
  if (!snap.view) return;
  const ready = controller.readyUnitIds();
  const allOwn = snap.view.units.filter((u) => u.seat === snap.view!.seat);
  const pool =
    ready.length > 1 || (ready.length === 1 && ready[0] !== snap.selectedUnitId)
      ? allOwn.filter((u) => ready.includes(u.id))
      : allOwn;
  if (pool.length === 0) return;
  const idx = pool.findIndex((u) => u.id === snap.selectedUnitId);
  const delta = reverse ? -1 : 1;
  const next = pool[(idx + delta + pool.length) % pool.length]!;
  controller.selectUnit(next.id);
  sound.playUi('select');
  cursorHex = next.at;
  targetCycleIndex = -1;
  scene3d.focusHex(next.at, 16);
  scene3d.setCursor(next.at);
  syncUI();
}

function requestEndTurn(skipConfirm = false): void {
  const snap = controller.snapshot();
  if (snap.phase !== 'turn') return;
  if (!skipConfirm && controller.hasPendingOrders() && !pendingEndTurnConfirm) {
    pendingEndTurnConfirm = true;
    endTurnBannerEl.classList.remove('hidden');
    controlsHintEl.textContent = '';
    return;
  }
  pendingEndTurnConfirm = false;
  endTurnBannerEl.classList.add('hidden');
  applyMoveWithAudio({ type: 'endTurn' });
  syncUI();
}

// Interact is legal only at the selected unit's own tile. No cursor target
// or second confirmation is needed, even if the pointer is elsewhere.
function useSite(order: Extract<Move, { type: 'interact' }>) {
  pendingEndTurnConfirm = false;
  endTurnBannerEl.classList.add('hidden');
  applyMoveWithAudio(order);
  controller.setActionMode('move');
  targetCycleIndex = -1;
  syncUI();
  updateInspector(cursorHex);
}

function syncUI(focusSelected = false): void {
  const snap = controller.snapshot();
  renderHud(snap, selectById);
  renderCombat(snap);

  setupModalEl.classList.toggle('hidden', snap.phase !== 'setup');
  curtainEl.classList.toggle('hidden', snap.phase !== 'curtain');
  gameoverModalEl.classList.toggle('hidden', snap.phase !== 'gameover');
  helpModalEl.classList.toggle('hidden', !helpOpen);

  const prevPhase = lastPhase;
  if (snap.phase === 'curtain' && prevPhase !== 'curtain') {
    revealGuard.enterCurtain();
  }
  if (snap.phase === 'gameover' && prevPhase !== 'gameover' && snap.result) {
    sound.playUi(snap.result.winner === 'titan' ? 'gameover-titan' : 'gameover-alliance');
  }
  lastPhase = snap.phase;

  if (snap.phase === 'setup') {
    scene3d.clearBoard();
    clearSeatDOM();
    return;
  }

  if (snap.phase === 'curtain' && snap.pendingSeat) {
    scene3d.clearBoard();
    clearSeatDOM();
    curtainSeatEl.textContent = `Pass to ${SEAT_LABELS[snap.pendingSeat]}`;
    curtainRoundEl.textContent = `Round ${snap.round} · Previous seat's intelligence has been cleared.`;
    return;
  }

  if (snap.phase === 'gameover' && snap.result) {
    gameoverTitleEl.textContent =
      snap.result.winner === 'titan' ? 'Titan Victory' : 'Alliance Victory';
    const why = {
      path: 'The Titan finished its mission.',
      kill: 'The Titan was brought down.',
      time: 'The Titan can no longer finish its mission in time.',
      impossible: 'Too few of the Titan’s targets are left for it to finish its mission.',
    };
    gameoverDetailEl.textContent = `${why[snap.result.how]} Round ${snap.result.round}.`;
  }

  const v = snap.view;
  scene3d.renderView(v, snap.legalMoves, snap.selectedUnitId, snap.actionMode, snap.newCollapses);

  if (!v) return;

  const prevSeen = seenSightings.get(v.seat);
  if (prevPhase !== 'turn' || prevSeen === undefined) {
    seenSightings.set(v.seat, v.sightings.length);
  } else {
    const freshCombats = collectNewCombats(prevSeen, v.sightings);
    seenSightings.set(v.seat, v.sightings.length);
    for (const c of freshCombats) {
      sound.playCombat(c, IMPACT);
    }
    // A collapse adds a field report. Reopening help or selecting another
    // unit can render the same snapshot again without a new report.
    if (snap.newCollapses.length && v.sightings.length > prevSeen) sound.playUi('collapse');
  }

  const sel = v.units.find((u) => u.id === snap.selectedUnitId);
  if (focusSelected && sel) {
    cursorHex = sel.at;
    scene3d.focusHex(sel.at, 16);
    updateInspector(sel.at);
  }
  drawMinimap(minimapEl, v, scene3d.getCameraTarget());

  titleEl.textContent = v.title;
  const maxRounds = v.publicLevers.roundLimit ?? 16;
  roundPillEl.textContent = `ROUND ${v.round} / ${maxRounds}`;
  seatPillEl.textContent = SEAT_LABELS[v.seat].toUpperCase();
  seatPillEl.style.background = SEAT_ACCENTS[v.seat];

  const readyCount = controller.readyUnitIds().length;
  endTurnBtnEl.textContent =
    readyCount > 0 ? `End Turn (${readyCount}) [⇧↵]` : 'End Turn [⇧↵]';

  pathTitleEl.textContent = v.own.pathTitle;
  pathIntroEl.textContent = v.own.intro;

  const intelBits: string[] = [];
  if (v.own.recon) {
    intelBits.push(
      v.own.recon.clue
        ? `RECON CLUE: ${v.own.recon.clue}`
        : `RECON: ${v.own.recon.rounds}/3 ROUNDS`,
    );
  }
  intelStatusEl.textContent = intelBits.join(' · ');

  // The story is worth reading once. After that it waits behind the title.
  pathIntroEl.hidden = v.round > 1;
  pathTitleEl.title = v.own.intro;
  const siteOrder = snap.legalMoves.find((m): m is Extract<Move, {type:'interact'}> =>
    m.type === 'interact' && m.unit === snap.selectedUnitId);
  renderGoals(stepsListEl, v, (at) => {
    cursorHex = at;
    scene3d.setCursor(at);
    scene3d.focusHex(at, 16);
    updateInspector(at);
  }, sel, siteOrder && {site:siteOrder.site, execute: () => useSite(siteOrder)});

  const uid = snap.selectedUnitId;
  actionBarEl.replaceChildren();
  clearOrderHints();
  if (uid && sel) for (const ab of abilities(v, snap.legalMoves, uid)) {
    const info = orderInfo(ab, v, sel);
    const btn = orderButton(info, ab.reason !== null, snap.actionMode === ab.mode);
    const show = () => {
      if (!pendingEndTurnConfirm) controlsHintEl.textContent = info.name + ' · ' + info.detail;
    };
    const hide = () => { controlsHintEl.textContent = ''; };
    btn.onpointerenter = btn.onfocus = show;
    btn.onpointerleave = btn.onblur = hide;
    if (!btn.disabled) btn.onclick = () => {
      if (ab.mode === 'interact' && siteOrder) return useSite(siteOrder);
      if (ab.mode === 'mark' || ab.mode === 'stance') {
        const move = snap.legalMoves.find((m) => m.type === ab.mode && m.unit === uid);
        if (move) applyMoveWithAudio(move);
      } else {
        controller.setActionMode(ab.mode);
        sound.playUi('select');
        targetCycleIndex = -1;
      }
      syncUI();
    };
    actionBarEl.appendChild(btn);
    if (helpOpen) {
      const row = document.createElement('li');
      row.append(icon(info.symbol), info.name + ' [' + info.key + '] · ' + info.detail);
      ordersHelp.append(row);
    }
  }

  sightingsListEl.replaceChildren();
  const reports = snap.recentSightings.length > 0 ? snap.recentSightings : v.sightings.slice(-5);
  // One line for the same report several times in a row, pointing at the latest.
  const feed: Array<(typeof reports)[number] & { times: number }> = [];
  for (const s of reports) {
    const last = feed.at(-1);
    if (last && last.text === s.text && last.round === s.round) feed[feed.length - 1] = { ...s, times: last.times + 1 };
    else feed.push({ ...s, times: 1 });
  }
  if (feed.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No new contacts since your last turn.';
    sightingsListEl.appendChild(li);
  }
  for (const s of feed) {
    const li = document.createElement('li');
    li.textContent = `R${s.round}: ${s.text}${s.times > 1 ? ` (${s.times} times)` : ''}`;
    if (s.at) {
      li.className = 'clickable';
      const targetHex = s.at;
      li.onclick = () => {
        cursorHex = targetHex;
        scene3d.focusHex(targetHex, 15);
        updateInspector(targetHex);
        drawMinimap(minimapEl, v, scene3d.getCameraTarget());
      };
    }
    sightingsListEl.appendChild(li);
  }
}

function renderSetupToggles(): void {
  seatTogglesEl.replaceChildren();
  for (const seat of SEATS) {
    const row = document.createElement('div');
    row.className = 'seat-row';
    const label = document.createElement('span');
    label.textContent = SEAT_LABELS[seat];
    label.style.color = SEAT_ACCENTS[seat];
    const btn = document.createElement('button');
    btn.className = 'btn-ghost';
    btn.textContent = seatConfig[seat] === 'human' ? 'Human' : 'Bot';
    btn.onclick = () => {
      seatConfig[seat] = seatConfig[seat] === 'human' ? 'bot' : 'human';
      renderSetupToggles();
    };
    row.append(label, btn);
    seatTogglesEl.appendChild(row);
  }
}

// Global keyboard handler (100% keyboard-only playability)
window.addEventListener('keyup', (e) => {
  revealGuard.onKeyUp(e.key);
});

window.addEventListener('blur', () => {
  revealGuard.reset();
});

window.addEventListener('pointerdown', () => {
  sound.unlock();
}, { passive: true });

window.addEventListener('keydown', (e) => {
  if (isTypingElement(e.target)) return;
  sound.unlock();
  const snap = controller.snapshot();
  const intent = mapKeyToIntent(e, snap.phase);
  const canRevealNow = intent?.type === 'reveal' ? revealGuard.canReveal(e) : false;
  revealGuard.onKeyDown(e.key);
  if (!intent) return;

  if (intent.type === 'toggleMute') {
    e.preventDefault();
    sound.toggleMute();
    syncAudioButtons();
    return;
  }

  if (intent.type === 'toggleMusic') {
    e.preventDefault();
    sound.toggleMusic();
    syncAudioButtons();
    return;
  }

  if (intent.type === 'toggleHelp') {
    e.preventDefault();
    helpOpen = !helpOpen;
    syncUI();
    return;
  }

  if (intent.type === 'escape') {
    e.preventDefault();
    if (helpOpen) {
      helpOpen = false;
    } else if (pendingEndTurnConfirm) {
      pendingEndTurnConfirm = false;
      endTurnBannerEl.classList.add('hidden');
    } else if (snap.phase === 'turn') {
      controller.setActionMode('move');
      targetCycleIndex = -1;
    }
    syncUI();
    return;
  }

  if (helpOpen) return;

  if (intent.type === 'reveal') {
    e.preventDefault();
    if (!canRevealNow) return;
    controller.revealTurn();
    sound.playUi('reveal');
    syncUI(true);
    return;
  }

  if (snap.phase !== 'turn' || !snap.view) return;
  e.preventDefault();

  switch (intent.type) {
    case 'endTurn':
      requestEndTurn(false);
      return;
    case 'nextUnit':
      cycleUnit(intent.reverse);
      return;
    case 'focusUnit': {
      const sel = snap.view.units.find((u) => u.id === snap.selectedUnitId);
      if (sel) {
        cursorHex = sel.at;
        scene3d.focusHex(sel.at, 16);
        scene3d.setCursor(sel.at);
        updateInspector(sel.at);
      }
      return;
    }
    case 'fitMap':
      scene3d.fitToView(snap.view);
      return;
    case 'pan':
      scene3d.pan(intent.right, intent.forward);
      return;
    case 'orbit':
      scene3d.orbit(intent.radians);
      return;
    case 'zoom':
      scene3d.zoom(intent.factor);
      return;
    case 'setMode':
      if (intent.mode === 'interact') {
        if (e.repeat) return;
        const order = snap.legalMoves.find(m => m.type === 'interact' && m.unit === snap.selectedUnitId);
        if (order?.type === 'interact') useSite(order);
        return;
      }
      // Keyboard and mouse must agree about disabled orders. In particular,
      // pressing T away from an airfield should not strand the cursor in transfer mode.
      if (intent.mode !== 'move' && (!snap.selectedUnitId ||
        !abilities(snap.view, snap.legalMoves, snap.selectedUnitId).some(
          (a) => a.mode === intent.mode && a.reason === null,
        ))) return;
      controller.setActionMode(intent.mode);
      targetCycleIndex = -1;
      syncUI();
      return;
    case 'instantMark': {
      const uid = snap.selectedUnitId;
      const m = snap.legalMoves.find((x) => x.type === 'mark' && uid !== null && x.unit === uid);
      if (m) {
        controller.applyHumanMove(m);
        syncUI();
      }
      return;
    }
    case 'instantStance': {
      const uid = snap.selectedUnitId;
      const m = snap.legalMoves.find((x) => x.type === 'stance' && (!uid || x.unit === uid));
      if (m) {
        controller.applyHumanMove(m);
        syncUI();
      }
      return;
    }
    case 'stepCursor': {
      const sel = snap.view.units.find((u) => u.id === snap.selectedUnitId);
      const start = scene3d.getCursor() ?? cursorHex ?? sel?.at ?? snap.view.tiles[0];
      if (!start) return;
      const validKeys = new Set(snap.view.tiles.map((t) => hexKey(t)));
      cursorHex = stepHexCursor(start, intent.dir, validKeys);
      scene3d.setCursor(cursorHex);
      return;
    }
    case 'cycleTarget': {
      const targets = targetHexesForMode(snap.legalMoves, snap.view, snap.actionMode, snap.selectedUnitId);
      if (targets.length === 0) return;
      targetCycleIndex = (targetCycleIndex + intent.delta + targets.length) % targets.length;
      cursorHex = targets[targetCycleIndex]!;
      scene3d.setCursor(cursorHex);
      return;
    }
    case 'confirm': {
      const activeCursor = scene3d.getCursor() ?? cursorHex;
      if (activeCursor) {
        handleHexClick(activeCursor);
      }
      return;
    }
  }
});

document.getElementById('btn-reveal')!.onclick = () => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  sound.unlock();
  controller.revealTurn();
  sound.playUi('reveal');
  syncUI(true);
};

muteBtnEl.onclick = () => {
  sound.unlock();
  sound.toggleMute();
  syncAudioButtons();
};

musicBtnEl.onclick = () => {
  sound.unlock();
  sound.toggleMusic();
  syncAudioButtons();
};

document.getElementById('btn-end-turn')!.onclick = () => {
  requestEndTurn(true);
};

document.getElementById('btn-next-unit')!.onclick = () => {
  cycleUnit(false);
};

document.getElementById('btn-help')!.onclick = () => {
  helpOpen = !helpOpen;
  syncUI();
};

document.getElementById('btn-close-help')!.onclick = () => {
  helpOpen = false;
  syncUI();
};

document.getElementById('btn-focus')!.onclick = () => {
  const snap = controller.snapshot();
  const sel = snap.view?.units.find((u) => u.id === snap.selectedUnitId);
  if (sel) {
    cursorHex = sel.at;
    scene3d.focusHex(sel.at, 16);
    updateInspector(sel.at);
    drawMinimap(minimapEl, snap.view, scene3d.getCameraTarget());
  }
};

document.getElementById('btn-fit')!.onclick = () => {
  const v = scene3d.getLastView();
  if (v) {
    scene3d.fitToView(v);
    drawMinimap(minimapEl, v, scene3d.getCameraTarget());
  }
};

function loadAndValidateScenario(raw: unknown): void {
  const report = checkScenario(raw);
  if (!report.ok) {
    startBtnEl.disabled = true;
    const first = report.problems[0];
    scenarioStatusEl.textContent = first
      ? `Invalid (${first.where}): ${first.message}`
      : 'Scenario failed validation.';
    return;
  }
  activeScenario = raw as Scenario;
  startBtnEl.disabled = false;
  scenarioStatusEl.textContent = `Validated: ${activeScenario.title}`;
}

scenarioPresetEl.addEventListener('change', () => {
  const map: Record<string, unknown> = {
    formations: formationsScenario,
    'last-watch': lastWatchScenario,
    first: firstScenario,
    'drowned-line': drownedLineScenario,
    'eleventh-bell': eleventhBellScenario,
  };
  loadAndValidateScenario(map[scenarioPresetEl.value] ?? formationsScenario);
});

scenarioFileEl.addEventListener('change', async () => {
  const file = scenarioFileEl.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text()) as unknown;
    loadAndValidateScenario(parsed);
  } catch (err) {
    startBtnEl.disabled = true;
    scenarioStatusEl.textContent = `Error: ${err instanceof Error ? err.message : 'Failed to parse JSON'}`;
  }
});

const params = new URLSearchParams(window.location.search);
const seedParam = params.get('seed');
const seedOverride = seedParam !== null && /^\d+$/.test(seedParam) ? Number(seedParam) >>> 0 : undefined;

document.getElementById('btn-start')!.onclick = () => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  sound.unlock();
  seenSightings.clear();
  controller.startMatch(startRealMatch(seedOverride), seatConfig);
  syncUI();
};

document.getElementById('btn-restart')!.onclick = () => {
  sound.unlock();
  seenSightings.clear();
  controller.startMatch(startRealMatch(seedOverride), seatConfig);
  syncUI();
};

minimapEl.style.pointerEvents = 'auto';
minimapEl.style.cursor = 'pointer';
minimapEl.addEventListener('click', (e) => {
  const v = scene3d.getLastView();
  if (!v) return;
  const pt = minimapClickToWorld(minimapEl, v, e.clientX, e.clientY);
  if (pt) scene3d.focusWorldPoint(pt.x, pt.z);
});

setInterval(() => {
  const v = scene3d.getLastView();
  if (v) drawMinimap(minimapEl, v, scene3d.getCameraTarget());
}, 120);

renderSetupToggles();
syncAudioButtons();
if (params.get('preview') === '1') {
  controller.startMatch(startRealMatch(seedOverride), seatConfig);
  controller.revealTurn();
  syncUI(true);
} else {
  syncUI();
}

// One command clears the map edges without changing selection or cancelling a route.
const foldPanels = document.getElementById('btn-panels')!;
foldPanels.onclick = () => {
  if (controller.snapshot().phase !== 'turn' || helpOpen) return;
  const folded = document.body.classList.toggle('panels-folded');
  foldPanels.setAttribute('aria-pressed', String(folded));
  foldPanels.textContent = folded ? 'Show [H]' : 'Fold [H]';
};
window.addEventListener('keydown', e => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTypingElement(e.target)) return;
  if (e.key.toLowerCase() === 'h') foldPanels.click();
});
