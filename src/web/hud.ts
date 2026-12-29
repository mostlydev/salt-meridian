import type { SeenUnit, SeatView } from '../engine/api.ts';
import type { HotSeatSnapshot } from './hotseat.ts';

const titles = {
  aircraft: 'Wing',
  tank: 'Armour',
  ship: 'Fleet',
  carrier: 'Carrier',
  titan: 'Titan',
  flyer: 'Flyer',
  burrower: 'Burrower',
};
const icons = {
  aircraft: 'M11 2h2l1 7 8 5v2l-8-2-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-8 2v-2l8-5Z',
  tank: 'M3 6h4v15H3zM17 6h4v15h-4zM8 8h3V1h2v7h3v11H8z',
  ship: 'M2 12l10-3 10 3-4 7H6zM7 9V6h4V2h2v4h4v3l-5-2zM4 21h16v1H4z',
  carrier: 'M3 4h12l5 5v10H3zM5 6v11h2V6zM9 6v11h2V6zM17 2h4v4h-2l-2-2z',
  titan: 'M12 1l4 7 6-3-3 11-7 7-7-7L2 5l6 3z',
  flyer: 'M1 3l11 7L23 3l-4 10-5 1-2 7-2-7-5-1z',
  burrower: 'M1 10l5 3 2-8 4 6 4-6 2 8 5-3-3 9H4Z',
};

export function unitLabel(u: SeenUnit, view: SeatView) {
  const peers = view.units.filter((x) => x.seat === u.seat && x.kind === u.kind);
  if (u.kind === 'aircraft' && u.seat === view.seat)
    for (const flight of view.own.transfers ?? []) peers.push(flight.unit);
  const numbers = peers.map((x) => x.id.match(/(\d+)$/)?.[1]);
  const numbered = !numbers.includes(undefined) && new Set(numbers).size === peers.length;
  const index = peers.findIndex((x) => x.id === u.id);
  const suffix = numbered ? Number(numbers[index]) + 1 : index + 1;
  return titles[u.kind] + (peers.length > 1 ? ' ' + suffix : '');
}
function deckText(u: SeenUnit, v: SeatView) {
  if (u.kind !== 'carrier') return '';
  const n = v.units.filter((x) => x.aboard === u.id).length;
  if (n === 0) return 'Empty deck';
  return n === 1 ? '1 wing aboard' : `${n} wings aboard`;
}
function status(u: SeenUnit, v: SeatView) {
  if (u.kind === 'carrier') return deckText(u, v);
  if (u.stranded) return 'Stranded';
  if (u.id === v.own.returningUnit) return 'Reading aboard';
  if (u.sortie === 'refuel') return 'Refuelling';
  if (u.sortie === 'returning') return 'Returning';
  if (u.id === v.own.markedUnit) return 'Research';
  if (u.aboard) return 'On deck';
  if (u.carrying) return 'Relic aboard';
  if (u.stance) return u.stance;
  return '';
}
function strengthText(u: SeenUnit) {
  if (u.strength === undefined) return 'HP ' + (u.health ?? '?');
  if (u.kind === 'carrier' || u.kind === 'ship') return 'Hull ' + u.strength + '/5';
  return 'Strength ' + u.strength + '/5';
}
function hint(s: HotSeatSnapshot, u: SeenUnit, v: SeatView) {
  if (u.stranded) return 'Move a carrier within six hexes to restore range.';
  if (u.sortie === 'refuel') return 'Ready for another sortie next turn.';
  if (!v.own.actionsLeft[u.id]) return 'Orders spent. Tab selects the next ready unit.';
  if (u.sortie === 'returning' || u.id === v.own.returningUnit)
    return 'Head for the nearest airfield or carrier.';
  if (s.actionMode === 'transfer') return 'Pick a distant base or carrier (unarmed 2-turn ferry).';
  if (s.actionMode !== 'move') return 'Cycle targets with [ or ] and press Enter to confirm.';
  if (u.id === v.own.markedUnit) {
    const c = v.own.steps.find((step) => step.active && step.condition.type === 'sample')?.condition;
    return c?.type === 'sample' && c.method === 'standoff'
      ? 'Attack from two hexes away. Bring the reading home.'
      : 'Attack from one hex away. Bring the reading home.';
  }
  const moves = s.legalMoves.filter((m) => 'unit' in m && m.unit === u.id);
  if (u.kind === 'carrier') {
    const n = v.units.filter((x) => x.aboard === u.id).length;
    return n === 0
      ? 'Empty deck. Fly a wing onto this ship or press T at a base to ferry one here.'
      : `${n === 1 ? '1 wing' : n + ' wings'} aboard. Select a wing and move it to launch.`;
  }
  if (moves.some((m) => m.type === 'merge')) return 'Merge adjacent survivors with G to rebuild a division.';
  if (moves.some((m) => m.type === 'barrage')) return 'Hold the line with B or reposition for next turn.';
  if (moves.some((m) => m.type === 'interact')) return 'Use this site with 4 to advance your objective.';
  if (moves.some((m) => m.type === 'attack')) return 'Select a nearby enemy to strike.';
  if (moves.some((m) => m.type === 'mark')) return 'Press M to designate this unit for research.';
  if (moves.some((m) => m.type === 'transfer')) return 'Move out on sortie, or press T to ferry unarmed to another base/carrier.';
  if (u.kind === 'tank' && v.formations) return 'Get into position a turn before the Titan arrives.';
  return 'Pick a highlighted hex to move.';
}
function label(tag: string, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
export function renderHud(snap: HotSeatSnapshot, selectById: (id: string) => void) {
  const roster = document.getElementById('hud-roster')!;
  const card = document.getElementById('unit-info')!;
  const offset = roster.scrollTop;
  roster.replaceChildren();
  card.replaceChildren();
  card.removeAttribute('title');
  document.body.classList.toggle('playing', snap.phase === 'turn');
  if (snap.phase !== 'turn' || !snap.view) return;
  const v = snap.view,
    own = v.units.filter((u) => u.seat === v.seat);
  if (own.length > 1) {
    const head = label('div', 'Forces');
    head.append(label('span', 'AP'));
    if (v.formations && v.seat === 'humans') head.append(label('small', 'No reinforcements'));
    roster.append(head);
  }
  for (const u of own) {
    const ap = v.own.actionsLeft[u.id] ?? 0;
    const current = snap.selectedUnitId === u.id;
    const title = unitLabel(u, v),
      state = status(u, v);
    const strength = strengthText(u);
    if (own.length > 1) {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = [title, strength, state, ap + ' AP'].filter(Boolean).join(' · ');
      button.setAttribute('aria-label', [title, strength, state, ap + ' AP'].filter(Boolean).join(', '));
      button.setAttribute('aria-pressed', String(current));
      button.dataset.spent = String(!ap);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', icons[u.kind]);
      path.setAttribute('fill-rule', 'evenodd');
      svg.append(path);
      const name = label('span', title);
      name.append(label('small', state || strength));
      button.append(svg, name, label('strong', String(ap)));
      button.onclick = () => selectById(u.id);
      roster.append(button);
    }
    if (current) {
      const line = label('div', '');
      line.append(
        label('b', title),
        label('small', [ap + ' AP', strength, state].filter(Boolean).join(' · ')),
      );
      card.title = hint(snap, u, v);
      card.append(line);
    }
  }
  // Show unarmed squadrons currently in ferry transit for human command
  for (const tr of v.own.transfers ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = true;
    button.dataset.spent = 'true';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[tr.unit.kind]);
    path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
    const field = v.sites.find((s) => s.kind === 'base' && s.at.q === tr.to.q && s.at.r === tr.to.r);
    const ship = v.units.find((x) => x.kind === 'carrier' && x.at.q === tr.to.q && x.at.r === tr.to.r);
    const destination = field && field.state !== 'destroyed' ? field.name : ship ? unitLabel(ship, v) : 'Diverting';
    const title = unitLabel(tr.unit, v);
    const name = label('span', title);
    name.append(label('small', `Unarmed · R${tr.readyRound}`), label('small', destination));
    button.title = `${title} · Unarmed ferry flight · ${destination} · Due round ${tr.readyRound}`;
    button.setAttribute('aria-label', button.title);
    button.append(svg, name, label('strong', '—'));
    roster.append(button);
  }
  roster.scrollTop = offset;
  const chosen = roster.querySelector<HTMLElement>('button[aria-pressed="true"]');
  if (chosen) {
    const bottom = chosen.offsetTop + chosen.offsetHeight;
    if (chosen.offsetTop < offset) roster.scrollTop = chosen.offsetTop;
    else if (bottom > offset + roster.clientHeight) roster.scrollTop = bottom - roster.clientHeight;
  }
  if (!card.childElementCount) card.textContent = own.length ? 'Select a unit' : 'No units remain';
}
