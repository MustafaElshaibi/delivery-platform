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
}
