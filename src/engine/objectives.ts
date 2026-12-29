import type { Path, Plan, Site, SiteSet, Step, UnitStart } from '../scenario/types.ts';
import type { SeatView } from './api.ts';
import { distance } from './api.ts';

export function select(sites: Site[], set: SiteSet) {
  return sites.filter((s) => ('ids' in set ? set.ids.includes(s.id) : s.kind === set.kind));
}
function flatten(p: Plan): Step[] {
  return p.type === 'step' ? [p.step] : p.plans.flatMap(flatten);
}
export class Objectives {
  path: Path;
  steps: Step[];
  credited = new Map<string, Set<string>>();
  held = new Map<string, number>();
  carrying = new Map<string, string>();
  rewarded = false;
  sites: Site[];
  constructor(path: Path, sites: Site[], needed: number) {
    this.path = path;
    this.sites = sites;
    this.steps = flatten(path.plan);
    // The last sample checkpoint absorbs tuning changes to the total.
    const samples = this.steps.map((s) => s.condition).filter((c) => c.type === 'sample');
    if (samples.length && path.reward.type === 'weapon') {
      samples.at(-1)!.count = Math.max(1, needed - samples.slice(0, -1).reduce((n, c) => n + c.count, 0));
    }
    for (const s of this.steps) this.credited.set(s.id, new Set());
  }
  need(s: Step) {
    const c = s.condition;
    return c.type === 'carry' ? 1 : c.type === 'hold' ? c.rounds : c.count;
  }
  progress(s: Step) {
    return this.held.get(s.id) ?? this.credited.get(s.id)!.size;
  }
  done(p: Plan = this.path.plan): boolean {
    if (p.type === 'step') return this.progress(p.step) >= this.need(p.step);
    const required = p.type === 'sequence' ? p.plans.length : p.need;
    return p.plans.filter((child) => this.done(child)).length >= required;
  }
  active(p: Plan = this.path.plan): Step[] {
    if (this.done(p)) return [];
    if (p.type === 'step') return [p.step];
    if (p.type === 'sequence') return this.active(p.plans.find((child) => !this.done(child))!);
    return p.plans.flatMap((child) => this.active(child));
  }
  credit(type: 'reach' | 'interact' | 'destroy' | 'sample', id: string) {
    for (const s of this.active()) {
      const c = s.condition;
      if (c.type === type && (c.type === 'sample' || select(this.sites, c.sites).some((site) => site.id === id)))
        this.credited.get(s.id)!.add(id);
    }
  }
  endRound(units: UnitStart[], intact: (id: string) => boolean, last: boolean) {
    for (const s of this.active()) {
      const c = s.condition;
      if (c.type === 'hold') {
        const site = this.sites.find((x) => x.id === c.site)!;
        const here = intact(c.site) && units.some((u) => distance(u.at, site.at) === 0);
        this.held.set(s.id, here ? this.progress(s) + 1 : 0);
      }
      if (c.type === 'protect' && last)
        for (const site of select(this.sites, c.sites)) if (intact(site.id)) this.credited.get(s.id)!.add(site.id);
    }
  }
  view(): SeatView['own']['steps'] {
    const active = this.active();
    return this.steps.map((s) => {
      const c = s.condition;
      const targets =
        'sites' in c
          ? select(this.sites, c.sites)
              .map((x) => x.id)
              .filter((id) => !this.credited.get(s.id)!.has(id))
          : c.type === 'hold'
            ? [c.site]
            : c.type === 'carry'
              ? [this.carrying.has(s.id) ? c.to : c.from]
              : [];
      return {
        condition: c,
        text: s.privateText,
        progress: this.progress(s),
        need: this.need(s),
        done: this.progress(s) >= this.need(s),
        active: active.includes(s),
        targets,
      };
    });
  }
}
