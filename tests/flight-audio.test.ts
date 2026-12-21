import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FlightAudio } from '../src/flight-audio.js';
import {
  computeFlightSound,
  DEFAULT_AUDIO_PREFERENCES,
  MAX_MASTER_GAIN,
  parseAudioPreferences,
  volumeToGain,
} from '../src/flight-audio-model.js';

function fakeParam() {
  return {
    value: 0,
    setTargetAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
}

function fakeNode() {
  return {
    gain: fakeParam(),
    frequency: fakeParam(),
    Q: fakeParam(),
    threshold: fakeParam(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

function fakeContext() {
  const context = {
    state: 'suspended',
    currentTime: 0,
    sampleRate: 100,
    destination: {},
    createGain: vi.fn(fakeNode),
    createOscillator: vi.fn(fakeNode),
    createBiquadFilter: vi.fn(fakeNode),
    createDynamicsCompressor: vi.fn(fakeNode),
    createBufferSource: vi.fn(fakeNode),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    })),
    resume: vi.fn(async () => { context.state = 'running'; }),
    suspend: vi.fn(async () => { context.state = 'suspended'; }),
  };
  return context;
}

function setup(stored: string | null = null) {
  const context = fakeContext();
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const storage = { getItem: vi.fn(() => stored), setItem: vi.fn() };
  const page = { hidden: false };
  const audio = new FlightAudio({ createContext, storage, isHidden: () => page.hidden });
  return { audio, context, createContext, storage, page };
}

describe('flight sound mapping', () => {
  it('raises engine pitch, brightness, and loudness with throttle', () => {
    const idle = computeFlightSound(15, 0);
    const full = computeFlightSound(150, 0);
    expect(full.engineFrequency).toBeGreaterThan(idle.engineFrequency);
    expect(full.engineCutoff).toBeGreaterThan(idle.engineCutoff);
    expect(full.engineGain).toBeGreaterThan(idle.engineGain);
  });

  it('responds to the throttle command before the speed changes', () => {
    const steady = computeFlightSound(80, 0).engineFrequency;
    expect(computeFlightSound(80, 1).engineFrequency).toBeGreaterThan(steady);
    expect(computeFlightSound(80, -1).engineFrequency).toBeLessThan(steady);
  });

  it('makes wind follow airspeed only, with the square of speed', () => {
    expect(computeFlightSound(0, 0).windGain).toBe(0);
    expect(computeFlightSound(150, 0).windGain)
      .toBeCloseTo(computeFlightSound(75, 0).windGain * 4);
    expect(computeFlightSound(75, 1).windGain).toBe(computeFlightSound(75, 0).windGain);
  });

  it('stays finite and bounded outside the flight envelope', () => {
    for (const speed of [-10, 10_000, Number.NaN]) {
      for (const level of Object.values(computeFlightSound(speed, 1))) {
        expect(Number.isFinite(level)).toBe(true);
      }
    }
    expect(computeFlightSound(10_000, 1)).toEqual(computeFlightSound(150, 1));
  });
});

describe('audio preferences', () => {
  it('uses defaults for missing or corrupt storage', () => {
    for (const stored of [null, '', '{', 'null', '[]', '{"volume":"loud","muted":1}']) {
      expect(parseAudioPreferences(stored)).toEqual(DEFAULT_AUDIO_PREFERENCES);
    }
  });

  it('restores and clamps stored values', () => {
    expect(parseAudioPreferences('{"volume":0.25,"muted":true}'))
      .toEqual({ volume: 0.25, muted: true });
    expect(parseAudioPreferences('{"volume":7}').volume).toBe(1);
  });

  it('is silent when muted regardless of volume', () => {
    expect(volumeToGain({ volume: 1, muted: true })).toBe(0);
    expect(volumeToGain({ volume: 1, muted: false })).toBe(MAX_MASTER_GAIN);
    expect(volumeToGain({ volume: 0.5, muted: false })).toBeCloseTo(MAX_MASTER_GAIN / 4);
  });
});

describe('flight audio lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('creates no audio context until a gesture', () => {
    const { audio, context, createContext } = setup();
    audio.update(80, 0, 0);
    audio.crash();
    audio.handleVisibilityChange();
    expect(createContext).not.toHaveBeenCalled();

    audio.handleGesture();
    audio.handleGesture();
    expect(createContext).toHaveBeenCalledOnce();
    expect(context.resume).toHaveBeenCalled();
  });

  it('suspends while the tab is hidden and resumes when it returns', () => {
    const { audio, context, page } = setup();
    audio.handleGesture();
    page.hidden = true;
    audio.handleVisibilityChange();
    expect(context.state).toBe('suspended');
    page.hidden = false;
    audio.handleVisibilityChange();
    expect(context.state).toBe('running');
  });

  it('fades out, suspends, and stays silent while muted', () => {
    const { audio, context, page } = setup();
    audio.handleGesture();
    audio.setPreferences({ muted: true });
    expect(context.state).toBe('running');
    vi.runAllTimers();
    expect(context.state).toBe('suspended');

    audio.handleGesture();
    page.hidden = true;
    audio.handleVisibilityChange();
    page.hidden = false;
    audio.handleVisibilityChange();
    expect(context.state).toBe('suspended');

    audio.setPreferences({ muted: false });
    expect(context.state).toBe('running');
  });

  it('keeps playing when unmuted before the mute fade finishes', () => {
    const { audio, context } = setup();
    audio.handleGesture();
    audio.setPreferences({ muted: true });
    audio.setPreferences({ muted: false });
    vi.runAllTimers();
    expect(context.state).toBe('running');
  });

  it('does not create audio when it was left muted last visit', () => {
    const { audio, createContext } = setup('{"volume":0.3,"muted":true}');
    audio.handleGesture();
    expect(createContext).not.toHaveBeenCalled();
    expect(audio.getPreferences()).toEqual({ volume: 0.3, muted: true });
  });

  it('remembers volume and mute', () => {
    const { audio, storage } = setup();
    audio.setPreferences({ volume: 0.8 });
    audio.setPreferences({ muted: true });
    expect(storage.setItem).toHaveBeenLastCalledWith(
      'overture-flight:audio',
      '{"volume":0.8,"muted":true}'
    );
  });

  it('survives browsers without usable audio or storage', () => {
    const createContext = vi.fn(() => { throw new Error('no audio device'); });
    const blocked = () => { throw new Error('blocked'); };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const audio = new FlightAudio({
      createContext,
      storage: { getItem: blocked, setItem: blocked },
      isHidden: () => false,
    });
    audio.handleGesture();
    audio.handleGesture();
    audio.setPreferences({ volume: 0.1 });
    audio.crash();
    expect(createContext).toHaveBeenCalledOnce();
    expect(audio.getPreferences().volume).toBe(0.1);
    warn.mockRestore();
  });
});
