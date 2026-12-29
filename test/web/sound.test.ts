import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Combat, Sighting } from '../../src/engine/api.ts';
import {
  collectNewCombats,
  SoundEngine,
  type AudioContextLike,
  type AudioParamLike,
  type StorageLike,
} from '../../src/web/sound.ts';

function fakeParam(initial = 0): AudioParamLike {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v: number) {
      this.value = v;
    },
    linearRampToValueAtTime(v: number) {
      this.value = v;
    },
    exponentialRampToValueAtTime(v: number) {
      this.value = v;
    },
  };
}

interface FakeAudioStats {
  oscillators: number;
  oscStartTimes: number[];
  noiseStarts: number;
  resumes: number;
  gains: AudioParamLike[];
  ctx: AudioContextLike;
}

function makeFakeAudio(): FakeAudioStats {
  const stats: FakeAudioStats = {
    oscillators: 0,
    oscStartTimes: [],
    noiseStarts: 0,
    resumes: 0,
    gains: [],
    ctx: null as unknown as AudioContextLike,
  };
  let state: 'suspended' | 'running' | 'closed' = 'suspended';
  stats.ctx = {
    get currentTime() {
      return 10;
    },
    get sampleRate() {
      return 44100;
    },
    get state() {
      return state;
    },
    resume() {
      stats.resumes++;
      state = 'running';
    },
    destination: { connect() {} },
    createGain() {
      const g = fakeParam(1);
      stats.gains.push(g);
      return { gain: g, connect() {} };
    },
    createOscillator() {
      stats.oscillators++;
      return {
        type: 'sine',
        frequency: fakeParam(440),
        connect() {},
        start(when = 0) {
          stats.oscStartTimes.push(when);
        },
        stop() {},
      };
    },
    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: fakeParam(1000),
        Q: fakeParam(1),
        connect() {},
      };
    },
    createBuffer(_ch, len) {
      const arr = new Float32Array(len);
      return { getChannelData: () => arr };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        start() {
          stats.noiseStarts++;
        },
        stop() {},
      };
    },
  };
  return stats;
}

function makeStorage(seed: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('SoundEngine', () => {
  it('is a safe no-op when Web Audio is unavailable', () => {
    const engine = new SoundEngine({
      createContext: () => null,
      storage: null,
    });
    engine.unlock();
    engine.playUi('select');
    engine.playCombat(
      {
        kind: 'breath',
        tiles: [{ q: 1, r: 1 }],
        hits: [],
      },
      0.22,
    );
    engine.toggleMute();
    engine.toggleMusic();
    engine.dispose();
    assert.equal(engine.isMuted(), true);
    assert.equal(engine.isMusicEnabled(), false);
  });

  it('persists mute and music settings in storage and silences playback when muted', () => {
    const storage = makeStorage();
    const audio = makeFakeAudio();
    const engine = new SoundEngine({
      createContext: () => audio.ctx,
      storage,
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
      isHidden: () => false,
    });

    assert.equal(engine.isMuted(), false);
    assert.equal(engine.isMusicEnabled(), true);

    engine.toggleMute();
    assert.equal(engine.isMuted(), true);
    assert.equal(storage.getItem('kaiju-sound-muted'), '1');

    engine.playUi('select');
    assert.equal(audio.oscillators, 0);

    engine.toggleMute();
    assert.equal(engine.isMuted(), false);
    engine.playUi('select');
    assert.ok(audio.oscillators > 0);

    engine.toggleMute();
    assert.equal(audio.gains[0]?.value, 0, 'master gain must ramp to exact 0 on mute');
    assert.equal(audio.gains[2]?.value, 0, 'music gain must ramp to exact 0 on mute');
    engine.toggleMute();

    engine.toggleMusic();
    assert.equal(engine.isMusicEnabled(), false);
    assert.equal(storage.getItem('kaiju-music-muted'), '1');
    assert.equal(audio.gains[2]?.value, 0, 'music gain must ramp to exact 0 when music off');

    const reloaded = new SoundEngine({
      createContext: () => audio.ctx,
      storage,
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
    });
    assert.equal(reloaded.isMuted(), false);
    assert.equal(reloaded.isMusicEnabled(), false);
    engine.dispose();
    reloaded.dispose();
  });

  it('starts ambient Japanese music loop on unlock and stops it on mute or dispose', () => {
    const audio = makeFakeAudio();
    let activeTimers = 0;
    let tickFn: (() => void) | null = null;
    const engine = new SoundEngine({
      createContext: () => audio.ctx,
      storage: makeStorage(),
      setIntervalFn: (fn) => {
        activeTimers++;
        tickFn = fn;
        return 42 as unknown as ReturnType<typeof setInterval>;
      },
      clearIntervalFn: () => {
        activeTimers--;
      },
      isHidden: () => false,
    });

    engine.unlock();
    assert.equal(audio.resumes, 1);
    assert.equal(activeTimers, 1);
    assert.ok(audio.oscillators > 0);

    const beforeTick = audio.oscillators;
    tickFn?.();
    assert.ok(audio.oscillators > beforeTick);

    engine.setMusicEnabled(false);
    assert.equal(activeTimers, 0);

    engine.setMusicEnabled(true);
    assert.equal(activeTimers, 1);

    engine.dispose();
    assert.equal(activeTimers, 0);
  });

  it('times impact sounds to impactDelay and layers kane chime when sightLost > 0', () => {
    const audio = makeFakeAudio();
    const engine = new SoundEngine({
      createContext: () => audio.ctx,
      storage: makeStorage({ 'kaiju-music-muted': '1' }),
      setIntervalFn: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearIntervalFn: () => {},
    });
    engine.unlock();

    const baseAttack: Combat = {
      kind: 'attack',
      attacker: 'aircraft',
      tiles: [{ q: 4, r: 4 }],
      hits: [{ at: { q: 4, r: 4 }, kind: 'titan', damage: 0, remaining: 30 }],
      pressure: 1,
    };
    const startLen = audio.oscStartTimes.length;
    engine.playCombat(baseAttack, 0.22);
    const scheduled = audio.oscStartTimes.slice(startLen);
    assert.ok(scheduled.length >= 3);
    assert.ok(
      scheduled.some((when) => Math.abs(when - 10.225) < 0.01),
      'expected impact sound aligned to currentTime + 0.005 + 0.22',
    );

    const withSightDrop: Combat = { ...baseAttack, sightLost: 1 };
    const beforeDrop = audio.oscillators;
    engine.playCombat(withSightDrop, 0.22);
    assert.ok(audio.oscillators - beforeDrop > scheduled.length);

    for (const kind of ['breath', 'weapon', 'barrage', 'target', 'attackSite'] as const) {
      const prev = audio.oscillators;
      engine.playCombat(
        {
          kind,
          tiles: [{ q: 2, r: 2 }],
          hits: [{ at: { q: 2, r: 2 }, kind: 'site', damage: 1, remaining: 0 }],
        },
        0.22,
      );
      assert.ok(audio.oscillators > prev, `expected audio for ${kind}`);
    }
    engine.dispose();
  });

  it('collectNewCombats only returns combat events appended after prevCount', () => {
    const c1: Combat = { kind: 'attack', tiles: [{ q: 0, r: 0 }], hits: [] };
    const c2: Combat = { kind: 'breath', tiles: [{ q: 1, r: 0 }], hits: [] };
    const sightings: Sighting[] = [
      { round: 1, text: 'Contact', combat: c1 },
      { round: 1, text: 'Moved' },
      { round: 2, text: 'Surge', combat: c2 },
    ];
    assert.deepEqual(collectNewCombats(0, sightings), [c1, c2]);
    assert.deepEqual(collectNewCombats(1, sightings), [c2]);
    assert.deepEqual(collectNewCombats(3, sightings), []);
  });
});
