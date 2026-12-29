import type { Ability, AbilityMode } from '../engine/abilities.ts';
import type { SeatView, SeenUnit } from '../engine/api.ts';
import { icon, type Icon } from './icons.ts';

const orders: Record<AbilityMode, [Icon, string, string, string]> = {
  move: ['move', '1', 'Move', 'Choose a reachable hex.'],
  attack: ['attack', '2', 'Attack', 'Select an enemy within range.'],
  breath: ['surge', '3', 'Surge', 'Spend 4 AP before moving to strike two hexes in a line.'],
  interact: ['use', '4', 'Interact', 'Act at this site immediately.'],
  attackSite: ['wreck', '5', 'Wreck', 'Strike a nearby site or launcher.'],
  pickUp: ['lift', '6', 'Pick up', 'Collect the relic on this hex.'],
  drop: ['drop', '7', 'Deliver', 'Leave the relic at its destination.'],
  barrage: ['block', 'B', 'Barrage', 'Crossing this edge costs the Titan 1 extra AP this round.'],
  merge: ['merge', 'G', 'Merge', 'Combine survivors and end both orders.'],
  transfer: ['transfer', 'T', 'Transfer', 'Fly unarmed this turn and next to another base or carrier.'],
  mark: ['mark', 'M', 'Mark for research', 'Attack at the required range and bring the reading home.'],
  scout: ['scout', 'V', 'Scout', 'Reveal an area around a site.'],
  target: ['target', 'C', 'Target', 'Spend one bonus to take 1 HP from the Titan.'],
  stance: ['stance', 'X', 'Change stance', 'Switch movement type for 1 AP.'],
};

export function orderInfo(ability: Ability, view: SeatView, unit: SeenUnit) {
  const { mode, reason } = ability;
  const [symbol, key, title, description] = orders[mode];
  let name = title;
  if (mode === 'stance' && unit.stance) {
    name = { air: 'Land', landed: 'Take off', surface: 'Tunnel', tunnel: 'Surface' }[unit.stance];
  }
  const uses =
    mode === 'barrage'
      ? view.own.barragesLeft
      : mode === 'scout' || mode === 'target'
        ? view.own.bonuses?.[mode]
        : undefined;
  if (uses !== undefined) name += ' (' + uses + ')';
  let detail = description;
  if (mode === 'attack') {
    const damage = view.own.attackDamage;
    if (unit.seat === 'humans') {
      detail = view.formations
        ? 'No damage. Hit twice. 10 pressure cuts sight, 20 blocks Surge. Close hits count double.'
        : 'No damage. Mark a researcher before attacking to collect a reading.';
    } else if (damage !== undefined) {
      detail =
        unit.kind === 'titan'
          ? 'Deal ' + damage + ' HP to an adjacent kaiju or swat a human unit within 2 hexes.'
          : 'Deal ' + damage + ' HP to the adjacent Titan. Defeat it to win together.';
    }
  }
  return { symbol, key, name, detail: reason ?? detail };
}

/** Keep the button and its on-demand field guide entry in sync. */
export function orderButton(info: ReturnType<typeof orderInfo>, disabled: boolean, active: boolean) {
  const { symbol, key, name, detail } = info;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = active && !disabled ? 'active' : '';
  button.disabled = disabled;
  button.setAttribute('aria-label', name + ' [' + key + ']');
  button.setAttribute('aria-description', detail);
  button.setAttribute('aria-keyshortcuts', key);
  const shortcut = document.createElement('kbd');
  shortcut.textContent = key;
  button.append(icon(symbol), shortcut);
  return button;
}
