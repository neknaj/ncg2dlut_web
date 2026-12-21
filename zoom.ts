export const normal = 48;
export const minimum = 0.00048;
export const maximum = normal * 100;
export const detail = 32;

// Keep every decade at a fixed position, even when hidden.
export const trackMin = Math.log10(minimum / normal);
export const trackMax = Math.log10(maximum / normal);
export function visibleTrack(log: number) {
  const low = -1, high = 1; // 10% to 1000%
  const left = Math.max(trackMin, Math.min(low, Math.ceil(log) - 1));
  const right = Math.min(trackMax, Math.max(high, Math.floor(log) + 1));
  return {left, right, showPercent: log >= low && log <= high};
}

export function pitchFromLog(log: number) {
  return Number((normal * 10 ** log).toPrecision(14));
}

// Buttons move half an octave.
export function changePitch(pitch: number, octaves: number, minimum: number) {
  return Math.min(maximum, Math.max(minimum, pitch * 2 ** octaves));
}

export function fitPitch(width: number, height: number, cols: number, rows: number) {
  return Math.min(maximum, .98 * Math.min(width / cols, height / rows));
}

export function scaleText(value: number) {
  return String(Number(value.toPrecision(3)));
}
