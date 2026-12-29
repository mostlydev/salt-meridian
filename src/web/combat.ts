import type { HotSeatSnapshot } from './hotseat.ts';
import { icon } from './icons.ts';

function line(className: string, text: string) {
  const row = document.createElement('div');
  row.className = className;
  row.textContent = text;
  return row;
}

function meter(value: number, max: number) {
  const track = line('combat-meter', '');
  const fill = document.createElement('span');
  fill.style.width = Math.min(100, (100 * value) / max) + '%';
  track.append(fill);
  return track;
}

/** This entire panel belongs to one seat. Never use a last-seen contact here. */
export function renderCombat(snap: HotSeatSnapshot) {
  document.getElementById('combat-status')?.remove();
  const v = snap.view;
  if (snap.phase !== 'turn' || !v) return;
  const titan = v.units.find((u) => u.kind === 'titan');
  if (!titan?.maxHealth || titan.health === undefined) return;
  const panel = document.createElement('section');
  panel.id = 'combat-status';
  panel.setAttribute('aria-label', 'Titan status');
  const level = titan.suppression ?? 0;
  const loss = titan.sightLost ?? level;
  const health = line('combat-health', 'Titan');
  const hp = line('combat-hp', titan.health + '/' + titan.maxHealth + ' HP');
  health.append(meter(titan.health, titan.maxHealth), hp);
  panel.append(health);
  const fire = v.own.fire;
  if (fire) {
    const { pressure, strikes } = fire;
    const row = line('combat-pressure', 'Pressure');
    row.append(meter(pressure, 10), meter(Math.max(0, pressure - 10), 10), String(pressure));
    panel.append(row);
    panel.title =
      'At least two strikes this round. Each contributes its strength, doubled up close. At 10 pressure the Titan loses one hex of sight. At 20 it loses two and cannot Surge. Sight never drops below one.';
    if (!loss) {
      const needed = 10 - pressure;
      const hint = !strikes
        ? 'Two strikes can cut sight'
        : needed <= 0
          ? 'One more strike cuts sight'
          : '+' + needed + ' pressure to cut sight';
      panel.append(line('combat-hint', hint));
    }
  }
  if (v.seat === 'titan' && v.publicLevers.titanSight !== undefined) {
    const current = v.publicLevers.titanSight;
    const normal = current + loss;
    const sight = line('combat-sight', '');
    const segments = line('sight-scale', '');
    const blocked = level >= 2;
    const description = loss
      ? 'Sight reduced from ' + normal + ' to ' + current + ' until the next human turn.' +
        (blocked ? ' Surge is blocked this round.' : '')
      : 'Normal sight extends ' + normal + ' hexes.';
    sight.title = description;
    sight.setAttribute('role', 'img');
    sight.setAttribute('aria-label', description);
    sight.append(icon('scout'), segments);
    for (let i = 0; i < normal; i++) {
      const tick = document.createElement('i');
      if (i >= current) tick.className = 'sight-lost';
      segments.append(tick);
    }
    if (blocked) {
      const crossed = line('surge-blocked', '');
      crossed.append(icon('surge'));
      sight.append(crossed);
    }
    panel.append(sight);
  } else if (loss) {
    const status = line('combat-loss', 'Sight −' + loss);
    status.prepend(icon('scout'));
    if (level >= 2) status.append(icon('surge'), 'Surge blocked');
    status.title = 'Suppressed until the next human turn.';
    panel.append(status);
    const sight = (v.publicLevers.titanSight ?? 0) - (v.own.suppression === undefined ? loss : 0);
    const hint =
      fire && level === 1
        ? 'This round · +' + (20 - fire.pressure) + ' to block Surge'
        : 'Suppressed this round · sight ' + sight + (sight === 1 ? ' hex' : ' hexes');
    panel.append(line('combat-hint', hint));
  }
  document.getElementById('intel-drawer')!.prepend(panel);
}
