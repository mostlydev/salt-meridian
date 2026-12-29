import type { Combat } from './api.ts';

// Always describe the filtered result. The underlying action can involve units
// beyond this observer's sight, including in the second hex of a surge.
export function describeCombat(event: Combat, formations: boolean) {
  const names = {
    attack: 'Strike',
    breath: 'Surge',
    attackSite: 'Wreck',
    barrage: 'Barrage',
    target: 'Targeting strike',
    weapon: 'Weapon strike',
  };
  if (event.kind === 'barrage') return 'Barrage · crossing costs +1 AP this round';
  const parts = [names[event.kind]];
  for (const hit of event.hits) {
    const name = hit.kind[0]!.toUpperCase() + hit.kind.slice(1);
    if (hit.remaining === 0) parts.push(name + ' destroyed');
    else if (!hit.damage) parts.push('No damage');
    else {
      const measure =
        formations && ['tank', 'aircraft', 'ship', 'carrier'].includes(hit.kind)
          ? hit.kind === 'ship' || hit.kind === 'carrier'
            ? 'hull'
            : 'strength'
          : 'HP';
      parts.push(name + ' −' + hit.damage + ' ' + measure);
    }
  }
  if (event.pressure) parts.push('+' + event.pressure + ' pressure');
  if (event.sightLost) parts.push('sight −' + event.sightLost);
  return parts.join(' · ');
}
