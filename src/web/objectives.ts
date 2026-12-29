import { siteReason } from '../engine/abilities.ts';
import type { SeatView, SeenUnit } from '../engine/api.ts';
import { RULES } from '../scenario/catalogue.ts';
import { distance } from '../scenario/hex.ts';
import type { Hex, SiteKind } from '../scenario/types.ts';
import { icon, type Icon } from './icons.ts';

type Step = SeatView['own']['steps'][number];

/** An objective in plain words: what to do, where, and how. */
export interface Goal {
  icon: Icon;
  text: string;
  cost: number | null;
  /** Shown when the player points at it. */
  how: string;
  /** Somewhere to look, nearest first, or null when it has no fixed place. */
  at: Hex | null;
}

export const VERB: Partial<Record<SiteKind, string>> = {
  reactor: 'Drain', shrine: 'Wake', feeding: 'Feed at', relic: 'Search', lair: 'Rest at', town: 'Search',
};

const PLURAL: Partial<Record<SiteKind, string>> = {
  district: 'city districts', reactor: 'reactors', shrine: 'shrines', feeding: 'feeding grounds',
  relic: 'relics', town: 'towns', base: 'bases', lair: 'lairs', landmark: 'landmarks',
};

export function goalOf(step: Step, view: SeatView): Goal {
  const c = step.condition;
  // Completed steps drop their remaining target ids. Keep the original
  // place name next to the check mark.
  const ids = step.done && 'sites' in c && 'ids' in c.sites ? c.sites.ids : step.targets;
  const sites = ids.flatMap((id) => view.sites.find((s) => s.id === id) ?? []);
  const own = view.units.filter((u) => u.seat === view.seat);
  const away = (h: Hex) => Math.min(...own.map((u) => distance(u.at, h)));
  const open = sites.filter((s) => s.state === 'intact');
  const [near] = [...(open.length > 0 ? open : sites)].sort((a, b) => away(a.at) - away(b.at));
  const at = near?.at ?? null;
  const name = (id: string) => view.sites.find((s) => s.id === id)?.name ?? 'the marked place';
  const many = (n: number) => {
    const kind = sites[0]?.kind;
    return n === 1 && kind === 'base' ? '1 base' : `${n} ${(kind && PLURAL[kind]) ?? 'places'}`;
  };
  const one = sites.length === 1 ? sites[0]! : null;

  switch (c.type) {
    case 'interact': {
      const verb = VERB[sites[0]?.kind ?? 'relic'] ?? 'Use';
      return {
        icon: 'use', text: `${verb} ${one ? one.name : many(c.count)}`, cost: c.cost, at,
        how: `Stand here with ${c.cost} AP left and press 4.`,
      };
    }
    case 'destroy':
      return {
        icon: 'wreck', text: `Destroy ${one ? one.name : many(c.count)}`, cost: 2, at,
        how: 'Stand on the tile or next to it, then press 5 and choose it. Each one costs 2 AP.',
      };
    case 'reach':
      return { icon: 'move', text: `Go to ${one ? one.name : many(c.count)}`, cost: null, at, how: 'Move onto the tile.' };
    case 'hold':
      return {
        icon: 'guard', text: `Hold ${name(c.site)}`, cost: null, at,
        how: `Stay on the tile for ${c.rounds} rounds.`,
      };
    case 'carry': {
      const carried = own.some((u) => u.carrying);
      const place = view.sites.find((s) => s.id === (carried ? c.to : c.from));
      return {
        icon: carried ? 'drop' : 'lift', cost: null, at: place?.at ?? at,
        text: carried ? `Bring it to ${name(c.to)}` : `Fetch from ${name(c.from)}`,
        how: `Press 6 at ${name(c.from)} to pick it up, then 7 at ${name(c.to)} to set it down.`,
      };
    }
    case 'sample': {
      const range = RULES.sampleRange[c.method];
      return {
        icon: 'mark', cost: null,
        text: view.own.steps.find((s) => s.condition.type === 'sample') === step ? 'Study the Titan' : 'Study it again',
        at: view.units.find((u) => u.kind === 'titan')?.at ?? null,
        how: `Mark ${view.formations ? 'a flight' : 'a squad'} with M. Attack the Titan from ${
          range <= 1 ? 'right beside it' : `exactly ${range} tiles away`}, then bring ${
          view.formations ? 'the flight' : 'the squad'} back to a base.`,
      };
    }
    case 'protect':
      return {
        icon: 'guard', text: `Keep ${one ? one.name : many(c.count)} standing`, cost: null, at,
        how: 'This is checked at the end of the last round.',
      };
  }
}

export function renderGoals(list: HTMLElement, view: SeatView, show: (at: Hex) => void,
  selected?: SeenUnit, order?: { site: string; execute: () => void }
): void {
  const here = selected && view.sites.find(s => distance(selected.at, s.at) === 0);
  const reason = selected && siteReason(view, selected);
  list.replaceChildren(
    ...view.own.steps.map((step) => {
      const goal = goalOf(step, view), li = document.createElement('li'), button = document.createElement('button');
      li.className = 'goal';
      li.dataset['state'] = step.done ? 'done' : step.active ? 'now' : 'later';
      button.type = 'button';
      button.disabled = goal.at === null;
      const text = document.createElement('span');
      text.textContent = goal.text;
      button.append(icon(step.done ? 'done' : goal.icon), text);
      if (!step.done && (step.need > 1 || step.condition.type === 'sample')) {
        const count = document.createElement('b');
        count.textContent = `${step.progress}/${step.need}`;
        button.append(count);
      } else if (!step.done && goal.cost !== null) {
        const cost = document.createElement('b');
        cost.textContent = `${goal.cost} AP`;
        button.append(cost);
      }
      const local = step.condition.type === 'interact' && here && step.targets.includes(here.id);
      const ready = local && step.active && order && order.site === here.id;
      const how = document.createElement('p');
      if (ready) {
        const key = document.createElement('kbd');
        key.textContent = '4';
        button.prepend(key);
        button.querySelector('svg')?.remove();
        button.addEventListener('click', order.execute);
        li.classList.add('ready');
        how.textContent = 'Click to act now or press 4.';
      } else {
        if (goal.at && !step.done) {
          button.addEventListener('click', () => show(goal.at!));
          button.setAttribute('aria-label', goal.text + ' · locate on map');
        } else button.disabled = true;
        if (local && reason) {
          li.classList.add('blocked');
          how.textContent = reason;
        } else how.textContent = goal.how;
      }
      li.append(button, ...(step.done ? [] : [how]));
      return li;
    }),
  );
}
