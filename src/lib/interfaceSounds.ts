/** Quiet, optional local UI cues. Never changes system volume. */
export type InterfaceSound = "connected" | "hangup" | "success" | "error";
const KEY = "speechstudio.interfaceSounds.enabled";
let context: AudioContext | null = null;
let connectingTimer: ReturnType<typeof setInterval> | undefined;
let generation = 0;
const connectingCues = new Set<() => void>();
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

function tone(frequencies: number[], duration = 0.14, connecting = false): void {
  if (!interfaceSoundsEnabled()) return;
  try {
    context ??= new AudioContext();
    const audio = context;
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    const now = audio.currentTime;
    frequencies.forEach((frequency, index) => {
      const start = now + index * (connecting ? 0.125 : duration);
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(connecting ? (index ? 0.016 : 0.022) : 0.045,
        start + (connecting ? 0.026 : 0.015));
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      const dispose = () => {
        connectingCues.delete(cancel);
        oscillator.disconnect();
        gain.disconnect();
      };
      const cancel = () => {
        detach();
        try { oscillator.stop(); } catch { /* oscillator already ended */ }
      };
      let attached = true;
      function detach() {
        if (!attached) return;
        attached = false;
        dispose();
      }
      oscillator.onended = detach;
      if (connecting) connectingCues.add(cancel);
      oscillator.start(start);
      oscillator.stop(start + duration + 0.01);
    });
  } catch { /* Audio cues must never interrupt the app. */ }
}

export function stopConnectingSound(): void {
  generation++;
  clearInterval(connectingTimer);
  connectingTimer = undefined;
  for (const cancel of connectingCues) cancel();
}

export function startConnectingSound(): void {
  if (connectingTimer !== undefined || !interfaceSoundsEnabled()) return;
  const current = generation;
  tone([392, 523.25], 0.18, true);
  connectingTimer = setInterval(() => {
    if (current === generation) tone([392, 523.25], 0.18, true);
  }, 4800);
}

export function playInterfaceSound(sound: InterfaceSound): void {
  if (sound === "connected") { stopConnectingSound(); tone([523, 659], 0.1); }
  else if (sound === "hangup") { stopConnectingSound(); tone([392, 294], 0.13); }
  else if (sound === "success") tone([659, 784], 0.08);
  else tone([330, 262], 0.12);
}
