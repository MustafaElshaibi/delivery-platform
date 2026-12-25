import { useEffect, useState, useSyncExternalStore } from 'react';

let context: AudioContext | undefined;

/**
 * A short two-tone chime for a new order, made with Web Audio (no sound file to serve). Browsers
 * allow sound only after the user has interacted with the page; staff have, by signing in and
 * opening the board. Fails silently where audio is unavailable.
 */
export function playChime(): void {
  try {
    context ??= new AudioContext();
    const start = context.currentTime;
    for (const [i, frequency] of [880, 1320].entries()) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      const t = start + i * 0.18;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(context.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    }
  } catch {
    // No audio: the title counter and the board still show the order.
  }
}

/** Three rising tones: unlike the new-order chime, this one asks to be answered. */
export function playReminder(): void {
  try {
    if (context?.state !== 'running') return;
    const start = context.currentTime;
    for (const [i, frequency] of [660, 880, 1320].entries()) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = 'square';
      osc.frequency.value = frequency;
      const t = start + i * 0.22;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      osc.connect(gain).connect(context.destination);
      osc.start(t);
      osc.stop(t + 0.21);
    }
  } catch {
    // No audio: the alert stays on the page.
  }
}

/**
 * While [wanted], tries to get audio running and says whether the browser still refuses. Browsers
 * allow sound only after a click or a key press on the page (after a reload there has been none),
 * so the first one anywhere unlocks it. `unknown` for the moment it takes to find out.
 */
export function useAudioUnlock(wanted: boolean): 'unknown' | 'ready' | 'blocked' {
  const [state, setState] = useState<'unknown' | 'ready' | 'blocked'>('unknown');
  useEffect(() => {
    if (!wanted) return;
    let audio: AudioContext;
    try {
      audio = context ??= new AudioContext();
    } catch {
      return; // no audio at all: nothing to explain or unlock
    }
    const read = () => setState(audio.state === 'running' ? 'ready' : 'blocked');
    // A refused resume() neither resolves nor rejects, hence the timer.
    const resume = () => void audio.resume().then(read, read);
    const timer = setTimeout(read, 300);
    audio.addEventListener('statechange', read);
    window.addEventListener('pointerdown', resume, true);
    window.addEventListener('keydown', resume, true);
    resume();
    return () => {
      clearTimeout(timer);
      audio.removeEventListener('statechange', read);
      window.removeEventListener('pointerdown', resume, true);
      window.removeEventListener('keydown', resume, true);
    };
  }, [wanted]);
  return state;
}

const SOUND_KEY = 'dp.merchant.sound';

/** Whether the member wants the chime (a per-browser preference, on by default). */
export function soundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // Storage blocked: the default (on) stays.
  }
  for (const changed of watchers) changed();
}

const watchers = new Set<() => void>();
const watch = (changed: () => void) => {
  watchers.add(changed);
  return () => void watchers.delete(changed);
};

/** The sound preference, shared by the board's checkbox and the waiting-order alert. */
export const useSoundEnabled = (): boolean => useSyncExternalStore(watch, soundEnabled, () => true);
