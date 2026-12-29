/** Diagnostic policy. Keep the existing simulation policies and cutoffs unchanged. */
import type { Move, SeatView } from '../engine/api.ts';
import { distance } from '../scenario/hex.ts';
import { chooseMove } from './index.ts';

export function intercept(v: SeatView, moves: readonly Move[], random: () => number): Move {
  const fallback = () => chooseMove(v, [...moves], 'ignore', random);
  const actor = v.units.find((u) => u.seat === 'titan');
  if (v.seat !== 'titan' || !actor || !v.formations) return fallback();
  // Never pass up a monster duel or a site action. Budget at most the first
  // two actions of a turn for a flight we can actually knock out.
  const ap = v.own.actionsLeft[actor.id] ?? 0;
  const max = v.publicLevers.titanActions ?? ap;
  const budget = Math.min(ap - 3, 2 - (max - ap));
  if (budget <= 0 || moves.some((m) => m.type === 'interact' || m.type === 'pickUp' || m.type === 'drop'))
    return fallback();
  let best: Move | undefined;
  let fewest = Infinity;
  for (const m of moves) {
    if (m.type !== 'attack') continue;
    const u = v.units.find((x) => x.id === m.target);
    if (!u) continue;
    if (u.seat !== 'humans') return m;
    if (u.kind !== 'aircraft' || !u.strength) continue;
    const hits = Math.ceil(u.strength / (distance(actor.at, u.at) <= 1 ? 3 : 2));
    if (hits <= budget && hits < fewest) {
      fewest = hits;
      best = m;
    }
  }
  return best ?? fallback();
}
