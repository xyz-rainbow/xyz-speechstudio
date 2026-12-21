/** Quiet, optional local UI cues. Never changes system volume. */
export type InterfaceSound = "connected" | "hangup" | "success" | "error";
const KEY = "speechstudio.interfaceSounds.enabled";
let context: AudioContext | null = null;
let connectingTimer: ReturnType<typeof setInterval> | undefined;
let generation = 0;
let memoryEnabled = true;

export function interfaceSoundsEnabled(): boolean {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === null ? memoryEnabled : saved !== "false";
  } catch { return memoryEnabled; }
}

export function setInterfaceSoundsEnabled(enabled: boolean): void {
  memoryEnabled = enabled;
  try { localStorage.setItem(KEY, String(enabled)); } catch { /* Memory-only setting unavailable. */ }
  if (!enabled) stopConnectingSound();
}

function tone(frequencies: number[], duration = 0.14): void {
  if (!interfaceSoundsEnabled()) return;
  try {
    context ??= new AudioContext();
    const audio = context;
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    const now = audio.currentTime;
    frequencies.forEach((frequency, index) => {
      const start = now + index * duration;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.045, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(start);
      oscillator.stop(start + duration + 0.01);
    });
  } catch { /* Audio cues must never interrupt the app. */ }
}

export function stopConnectingSound(): void {
  generation++;
  clearInterval(connectingTimer);
  connectingTimer = undefined;
}

export function startConnectingSound(): void {
  stopConnectingSound();
  if (!interfaceSoundsEnabled()) return;
  const current = generation;
  tone([440, 494], 0.13);
  connectingTimer = setInterval(() => {
    if (current === generation) tone([440, 494], 0.13);
  }, 3000);
}

export function playInterfaceSound(sound: InterfaceSound): void {
  if (sound === "connected") { stopConnectingSound(); tone([523, 659], 0.1); }
  else if (sound === "hangup") { stopConnectingSound(); tone([392, 294], 0.13); }
  else if (sound === "success") tone([659, 784], 0.08);
  else tone([330, 262], 0.12);
}
