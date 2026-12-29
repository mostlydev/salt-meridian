import type { Combat, Sighting } from '../engine/api.ts';

/** Minimal Web Audio subset so headless/Node tests can inject a lightweight fake. */
export interface AudioParamLike {
  value: number;
  cancelScheduledValues?(cancelTime: number): void;
  setValueAtTime(value: number, startTime: number): void;
  linearRampToValueAtTime(value: number, endTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
}

export interface AudioNodeLike {
  connect(dest: AudioNodeLike): AudioNodeLike | void;
  disconnect?(): void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  frequency: AudioParamLike;
  Q: AudioParamLike;
}

export interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface AudioContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly state: 'suspended' | 'running' | 'closed';
  readonly destination: AudioNodeLike;
  resume(): Promise<void> | void;
  createGain(): GainNodeLike;
  createOscillator(): OscillatorNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): AudioBufferSourceNodeLike;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type UiSoundCue =
  | 'select'
  | 'move-heavy'
  | 'move-light'
  | 'transfer'
  | 'merge'
  | 'reveal'
  | 'endTurn'
  | 'collapse'
  | 'gameover-titan'
  | 'gameover-alliance';

export interface SoundEngineOptions {
  createContext?: () => AudioContextLike | null;
  storage?: StorageLike | null;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  isHidden?: () => boolean;
}

const MUTE_KEY = 'kaiju-sound-muted';
const MUSIC_KEY = 'kaiju-music-muted';

// Japanese Hirajoshi / In-sen pentatonic frequencies in D (Hz).
const HIRAJOSHI = {
  D2: 73.42,
  A2: 110.0,
  D3: 146.83,
  Eb3: 155.56,
  G3: 196.0,
  A3: 220.0,
  Bb3: 233.08,
  D4: 293.66,
  Eb4: 311.13,
  G4: 392.0,
  A4: 440.0,
  Bb4: 466.16,
  D5: 587.33,
  Eb5: 622.25,
} as const;

const KOTO_PHRASES: ReadonlyArray<readonly number[]> = [
  [HIRAJOSHI.D4, HIRAJOSHI.A3, HIRAJOSHI.Bb3],
  [HIRAJOSHI.G4, HIRAJOSHI.Eb4, HIRAJOSHI.D4],
  [HIRAJOSHI.A4, HIRAJOSHI.G4, HIRAJOSHI.Eb4],
  [HIRAJOSHI.D4, HIRAJOSHI.Eb4, HIRAJOSHI.G4, HIRAJOSHI.A4],
  [HIRAJOSHI.Bb3, HIRAJOSHI.A3, HIRAJOSHI.D3],
  [HIRAJOSHI.D5, HIRAJOSHI.Bb4, HIRAJOSHI.A4],
];

function defaultCreateContext(): AudioContextLike | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Private browsing or disabled storage.
  }
  return null;
}

/**
 * Extract newly appended combat events since `prevCount` so UI re-renders,
 * hovers, and curtain reveals never replay old combat cues.
 */
export function collectNewCombats(prevCount: number, sightings: readonly Sighting[]): Combat[] {
  if (sightings.length <= prevCount) return [];
  const out: Combat[] = [];
  for (let i = Math.max(0, prevCount); i < sightings.length; i++) {
    const c = sightings[i]?.combat;
    if (c) out.push(c);
  }
  return out;
}

/**
 * Restrained, non-blocking Japanese-inspired procedural Web Audio engine.
 * - Zero external audio assets or network requests.
 * - Lazily unlocks on first user gesture.
 * - Safe no-op in headless/Node environments without Web Audio.
 */
export class SoundEngine {
  private ctx: AudioContextLike | null = null;
  private masterGain: GainNodeLike | null = null;
  private fxGain: GainNodeLike | null = null;
  private musicGain: GainNodeLike | null = null;
  private noiseBuffer: AudioBufferLike | null = null;

  private muted: boolean;
  private musicEnabled: boolean;
  private unlocked = false;
  private disposed = false;

  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private musicStep = 0;

  private readonly createContext: () => AudioContextLike | null;
  private readonly storage: StorageLike | null;
  private readonly setIntervalFn: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  private readonly clearIntervalFn: (id: ReturnType<typeof setInterval>) => void;
  private readonly isHidden: () => boolean;

  constructor(options: SoundEngineOptions = {}) {
    this.createContext = options.createContext ?? defaultCreateContext;
    this.storage = options.storage !== undefined ? options.storage : defaultStorage();
    this.setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = options.clearIntervalFn ?? ((id) => clearInterval(id));
    this.isHidden =
      options.isHidden ??
      (() => typeof document !== 'undefined' && Boolean(document.hidden));

    this.muted = this.readBool(MUTE_KEY, false);
    this.musicEnabled = !this.readBool(MUSIC_KEY, false);
  }

  private readBool(key: string, fallback: boolean): boolean {
    try {
      const raw = this.storage?.getItem(key);
      if (raw === '1' || raw === 'true') return true;
      if (raw === '0' || raw === 'false') return false;
    } catch {
      // Ignore storage access errors.
    }
    return fallback;
  }

  private writeBool(key: string, value: boolean): void {
    try {
      this.storage?.setItem(key, value ? '1' : '0');
    } catch {
      // Ignore storage access errors.
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.writeBool(MUTE_KEY, muted);
    this.syncGains();
    if (!muted && this.unlocked && this.musicEnabled) {
      this.ensureMusicLoop();
    } else if (muted) {
      this.stopMusicLoop();
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    this.writeBool(MUSIC_KEY, !enabled);
    this.syncGains();
    if (enabled && !this.muted && this.unlocked) {
      this.ensureMusicLoop();
    } else if (!enabled) {
      this.stopMusicLoop();
    }
  }

  toggleMusic(): boolean {
    this.setMusicEnabled(!this.musicEnabled);
    return this.musicEnabled;
  }

  /** Call on first pointerdown or keydown so browsers allow Web Audio playback. */
  unlock(): void {
    if (this.disposed) return;
    this.unlocked = true;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      try {
        void ctx.resume();
      } catch {
        // Ignore browser autoplay rejection.
      }
    }
    this.syncGains();
    if (!this.muted && this.musicEnabled) {
      this.ensureMusicLoop();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopMusicLoop();
  }

  private ensureContext(): AudioContextLike | null {
    if (this.disposed) return null;
    if (this.ctx) return this.ctx;
    const ctx = this.createContext();
    if (!ctx) return null;

    const master = ctx.createGain();
    const fx = ctx.createGain();
    const music = ctx.createGain();

    fx.connect(master);
    music.connect(master);
    master.connect(ctx.destination);

    this.ctx = ctx;
    this.masterGain = master;
    this.fxGain = fx;
    this.musicGain = music;
    this.noiseBuffer = this.buildNoiseBuffer(ctx);
    this.syncGains(true);
    return ctx;
  }

  private syncGains(immediate = false): void {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !this.fxGain || !this.musicGain) return;
    const now = ctx.currentTime;
    const masterTarget = this.muted ? 0 : 0.72;
    const musicTarget = this.muted || !this.musicEnabled ? 0 : 0.36;
    this.masterGain.gain.cancelScheduledValues?.(now);
    this.musicGain.gain.cancelScheduledValues?.(now);
    if (immediate) {
      this.masterGain.gain.setValueAtTime(masterTarget, now);
      this.fxGain.gain.setValueAtTime(0.85, now);
      this.musicGain.gain.setValueAtTime(musicTarget, now);
    } else {
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(masterTarget, now + 0.14);
      this.musicGain.gain.setValueAtTime(this.musicGain.gain.value, now);
      this.musicGain.gain.linearRampToValueAtTime(musicTarget, now + 0.24);
    }
  }

  private buildNoiseBuffer(ctx: AudioContextLike): AudioBufferLike {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.6));
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    // Deterministic PRNG so tests and audio timbre stay clean and predictable.
    let s = 0x9e3779b9;
    for (let i = 0; i < data.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      data[i] = (s / 0xffffffff) * 2 - 1;
    }
    return buf;
  }

  private ensureMusicLoop(): void {
    if (this.musicTimer !== null || this.disposed) return;
    this.tickAmbientMusic();
    this.musicTimer = this.setIntervalFn(() => this.tickAmbientMusic(), 3200);
  }

  private stopMusicLoop(): void {
    if (this.musicTimer !== null) {
      this.clearIntervalFn(this.musicTimer);
      this.musicTimer = null;
    }
  }

  /** Schedule one gentle bar of Japanese ambient koto + shakuhachi drone + distant taiko. */
  private tickAmbientMusic(): void {
    if (this.disposed || this.muted || !this.musicEnabled || this.isHidden()) return;
    const ctx = this.ctx;
    const dest = this.musicGain;
    if (!ctx || !dest || ctx.state === 'closed') return;

    const t = ctx.currentTime + 0.06;
    const step = this.musicStep++;

    // Sparse koto phrase in Hirajoshi scale.
    const phrase = KOTO_PHRASES[step % KOTO_PHRASES.length]!;
    for (let i = 0; i < phrase.length; i++) {
      const freq = phrase[i]!;
      const offset = i * 0.58 + (i % 2 === 1 ? 0.08 : 0);
      this.playKoto(ctx, dest, freq, t + offset, 0.11, 1.35);
    }

    // Soft shakuhachi drone every 2nd bar.
    if (step % 2 === 0) {
      const droneFreq = step % 4 === 0 ? HIRAJOSHI.D3 : HIRAJOSHI.A2;
      this.playShakuhachi(ctx, dest, droneFreq, t + 0.15, 2.8, 0.075);
    }

    // Distant low taiko pulse every 3rd bar.
    if (step % 3 === 0) {
      this.playTaiko(ctx, dest, t + 0.05, 84, 46, 0.36, 0.11);
    }
  }

  /** Play a subtle UI or state-transition cue. */
  playUi(cue: UiSoundCue): void {
    if (this.disposed || this.muted) return;
    const ctx = this.ensureContext();
    const dest = this.fxGain;
    if (!ctx || !dest) return;
    if (ctx.state === 'suspended') {
      try {
        void ctx.resume();
      } catch {
        return;
      }
    }

    const t = ctx.currentTime + 0.005;
    switch (cue) {
      case 'select':
        this.playHyoshigi(ctx, dest, t, 0.11, 1.0);
        break;
      case 'move-heavy':
        this.playTaiko(ctx, dest, t, 96, 44, 0.24, 0.22);
        break;
      case 'move-light':
        this.playShimeDaiko(ctx, dest, t, 260, 145, 0.08, 0.12);
        break;
      case 'transfer':
        this.playKoto(ctx, dest, HIRAJOSHI.D4, t, 0.18, 0.65);
        this.playKoto(ctx, dest, HIRAJOSHI.A4, t + 0.11, 0.16, 0.75);
        break;
      case 'merge':
        this.playKoto(ctx, dest, HIRAJOSHI.D4, t, 0.16, 0.75);
        this.playKoto(ctx, dest, HIRAJOSHI.A4, t + 0.02, 0.14, 0.75);
        break;
      case 'reveal':
        this.playKoto(ctx, dest, HIRAJOSHI.D4, t, 0.15, 0.75);
        this.playKoto(ctx, dest, HIRAJOSHI.G4, t + 0.09, 0.14, 0.75);
        this.playKoto(ctx, dest, HIRAJOSHI.A4, t + 0.19, 0.15, 0.9);
        break;
      case 'endTurn':
        this.playHyoshigi(ctx, dest, t, 0.15, 0.92);
        this.playHyoshigi(ctx, dest, t + 0.09, 0.13, 1.08);
        break;
      case 'collapse':
        this.playTaiko(ctx, dest, t, 92, 36, 0.42, 0.34);
        this.playNoiseBurst(ctx, dest, t + 0.03, 0.36, 260, 0.9, 0.16);
        break;
      case 'gameover-titan':
        this.playTaiko(ctx, dest, t, 105, 38, 0.55, 0.42);
        this.playKane(ctx, dest, HIRAJOSHI.D3, t + 0.06, 1.9, 0.16);
        this.playShakuhachi(ctx, dest, HIRAJOSHI.Eb3, t + 0.2, 1.6, 0.12);
        break;
      case 'gameover-alliance':
        this.playKane(ctx, dest, HIRAJOSHI.A4, t, 1.6, 0.15);
        this.playKoto(ctx, dest, HIRAJOSHI.D4, t + 0.08, 0.2, 1.0);
        this.playKoto(ctx, dest, HIRAJOSHI.A4, t + 0.2, 0.2, 1.1);
        this.playKoto(ctx, dest, HIRAJOSHI.D5, t + 0.34, 0.22, 1.3);
        break;
    }
  }

  /**
   * Play a seat-safe combat cue driven directly by `Sighting.combat`.
   * Launch transients fire immediately; hit/impact sounds land at `impactDelay`
   * seconds (matching `IMPACT` in `effects.ts`).
   */
  playCombat(combat: Combat, impactDelay = 0): void {
    if (this.disposed || this.muted) return;
    const ctx = this.ensureContext();
    const dest = this.fxGain;
    if (!ctx || !dest) return;
    if (ctx.state === 'suspended') {
      try {
        void ctx.resume();
      } catch {
        return;
      }
    }

    const t = ctx.currentTime + 0.005;
    const hitAt = t + Math.max(0, impactDelay);
    const maxDmg = combat.hits.reduce((m, h) => Math.max(m, h.damage), 0);
    const anyDestroyed = combat.hits.some((h) => h.remaining === 0);

    switch (combat.kind) {
      case 'breath': {
        this.playShakuhachi(ctx, dest, HIRAJOSHI.Eb4, t, 0.72, 0.18);
        this.playTaiko(ctx, dest, hitAt, 128, 42, 0.48, 0.4);
        this.playNoiseBurst(ctx, dest, hitAt, 0.45, 720, 1.2, 0.14);
        break;
      }
      case 'weapon': {
        this.playShakuhachi(ctx, dest, HIRAJOSHI.A4, t, 0.8, 0.16);
        this.playTaiko(ctx, dest, hitAt, 138, 36, 0.56, 0.44);
        this.playKane(ctx, dest, HIRAJOSHI.D4, hitAt + 0.02, 1.35, 0.18);
        break;
      }
      case 'barrage': {
        this.playShimeDaiko(ctx, dest, t, 290, 140, 0.1, 0.2);
        this.playShimeDaiko(ctx, dest, t + 0.08, 250, 125, 0.12, 0.18);
        this.playTaiko(ctx, dest, hitAt, 110, 52, 0.24, 0.22);
        break;
      }
      case 'target': {
        this.playKoto(ctx, dest, HIRAJOSHI.A4, t, 0.2, 0.6);
        this.playKoto(ctx, dest, HIRAJOSHI.D5, hitAt, 0.22, 0.75);
        break;
      }
      case 'attackSite': {
        this.playTaiko(ctx, dest, hitAt, 116, 40, 0.36, 0.36);
        if (anyDestroyed) {
          this.playNoiseBurst(ctx, dest, hitAt + 0.05, 0.34, 300, 0.8, 0.18);
        }
        break;
      }
      case 'attack': {
        const isKaiju =
          combat.attacker === 'titan' ||
          combat.attacker === 'flyer' ||
          combat.attacker === 'burrower';
        if (isKaiju || maxDmg >= 4) {
          const heavy = combat.attacker === 'titan' || maxDmg >= 4;
          // Subtle breath/lunge lead-in, then heavy taiko blow on impact.
          this.playNoiseBurst(ctx, dest, t, Math.min(0.16, Math.max(0.06, impactDelay)), 480, 1.4, 0.08);
          this.playTaiko(
            ctx,
            dest,
            hitAt,
            heavy ? 124 : 148,
            heavy ? 40 : 58,
            heavy ? 0.36 : 0.26,
            heavy ? 0.38 : 0.28,
          );
          if (anyDestroyed) {
            this.playNoiseBurst(ctx, dest, hitAt + 0.04, 0.26, 420, 1.0, 0.14);
          }
        } else {
          // Human harassment or division fire: crisp shime-daiko volley on launch,
          // landing on target at `hitAt`.
          this.playShimeDaiko(ctx, dest, t, 320, 165, 0.075, 0.17);
          this.playShimeDaiko(ctx, dest, t + 0.065, 295, 150, 0.08, 0.14);
          const zeroDamageTitanHit = combat.hits.some(
            (h) => h.kind === 'titan' && h.damage === 0,
          );
          if (zeroDamageTitanHit) {
            // Muted carapace thud at impact to communicate zero-HP bounce + pressure.
            this.playTaiko(ctx, dest, hitAt, 88, 54, 0.16, 0.16);
          } else {
            this.playShimeDaiko(ctx, dest, hitAt, 220, 110, 0.1, 0.18);
          }
        }
        break;
      }
    }

    // Distinct bronze kane tension cue right after impact when Titan sight drops.
    if ((combat.sightLost ?? 0) > 0) {
      this.playKane(ctx, dest, HIRAJOSHI.Eb5, hitAt + 0.06, 0.95, 0.14);
      this.playKane(ctx, dest, HIRAJOSHI.D5, hitAt + 0.18, 1.05, 0.11);
    }
  }

  // --- Synthesized Japanese percussion & tonal primitives ---

  private playHyoshigi(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    t: number,
    volume: number,
    pitchScale: number,
  ): void {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(1420 * pitchScale, t);
    osc2.frequency.setValueAtTime(2180 * pitchScale, t);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.048);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(dest);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.055);
    osc2.stop(t + 0.055);
  }

  private playTaiko(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    t: number,
    startHz: number,
    endHz: number,
    duration: number,
    volume: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(startHz, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, endHz), t + duration * 0.72);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + duration + 0.02);

    this.playNoiseBurst(ctx, dest, t, 0.045, 320, 1.1, volume * 0.28);
  }

  private playShimeDaiko(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    t: number,
    startHz: number,
    endHz: number,
    duration: number,
    volume: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(startHz, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, endHz), t + duration * 0.8);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + duration + 0.015);

    this.playNoiseBurst(ctx, dest, t, 0.032, 1350, 1.4, volume * 0.35);
  }

  private playKoto(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freq: number,
    t: number,
    volume: number,
    duration: number,
  ): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(3400, freq * 6.5), t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(260, freq * 1.4), t + duration * 0.55);
    filter.Q.setValueAtTime(1.8, t);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  private playShakuhachi(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freq: number,
    t: number,
    duration: number,
    volume: number,
  ): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 0.96, t);
    osc.frequency.exponentialRampToValueAtTime(freq, t + Math.min(0.22, duration * 0.25));

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq * 2.6, t);
    filter.Q.setValueAtTime(0.9, t);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + Math.min(0.45, duration * 0.3));
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + duration + 0.03);

    this.playNoiseBurst(ctx, dest, t + 0.03, Math.min(0.55, duration * 0.6), freq * 2.2, 4.5, volume * 0.26);
  }

  private playKane(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    freq: number,
    t: number,
    duration: number,
    volume: number,
  ): void {
    const ratios = [1, 2.01, 2.76];
    for (let i = 0; i < ratios.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * ratios[i]!, t);

      const amp = volume / (i === 0 ? 1 : i * 2.1);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(amp, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + duration / (1 + i * 0.35));

      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + duration + 0.02);
    }
  }

  private playNoiseBurst(
    ctx: AudioContextLike,
    dest: AudioNodeLike,
    t: number,
    duration: number,
    centerHz: number,
    q: number,
    volume: number,
  ): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    src.buffer = this.noiseBuffer;
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(centerHz, t);
    filter.Q.setValueAtTime(q, t);

    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t);
    src.stop(t + duration + 0.015);
  }
}
