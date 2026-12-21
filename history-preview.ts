import { yieldTask } from "./background.ts";
import { U, R, D, L, LOW, type loadLut } from "@neknaj/ncg2dlut-wat";

const [wire, gate] = new Uint32Array(Uint8Array.of(118,198,255,255, 242,173,87,255).buffer);

// Scanning the two halves of a LUT avoids boxing a BigInt for every cell.
function words(luts: BigUint64Array) {
  return new Uint32Array(luts.buffer, luts.byteOffset, luts.length * 2);
}

export function firstCell(luts: BigUint64Array) {
  const data = words(luts);
  for (let i = 0; i < data.length; i++) if (data[i]) return i >>> 1;
  return 0;
}

type Board = {width: number; height: number; luts: BigUint64Array};
type LutApi = Awaited<ReturnType<typeof loadLut>>;

// Each output is either LOW or one of the four inputs. Index all 625
// combinations by the same two native words used to read the board.
function wirePatterns({composeLut}: LutApi) {
  const choices = [LOW, U, R, D, L];
  const patterns = new Map<number, Set<number>>();
  const lut = new BigUint64Array(1), parts = words(lut);
  for (const up of choices) for (const right of choices)
    for (const down of choices) for (const left of choices) {
      lut[0] = composeLut({up,right,down,left});
      let matches = patterns.get(parts[0]);
      if (!matches) patterns.set(parts[0], matches = new Set());
      matches.add(parts[1]);
    }
  return patterns;
}
let wires: ReturnType<typeof wirePatterns> | undefined;

// Paint a fresh, transparent frame. Keep isolated cells visible at subpixel
// zoom and give gates priority when they share a pixel with wiring.
export async function historyPixels({width, height, luts}: Board, frame: Pick<ImageData, "width" | "height" | "data">,
    pitch: number, api: LutApi, signal?: AbortSignal) {
  const {width:w, height:h, data} = frame;
  const pixels = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const input = words(luts);
  const gap = Number(pitch >= 3);
  const left = Uint32Array.from({length:width+1}, (_, x) => Math.floor(x*w/width));
  const reduced = w <= width && h <= height;
  const wiring = wires ??= wirePatterns(api);
  let since = performance.now();
  for (let y = 0, i = 0; y < height; y++) {
    if (performance.now()-since >= 4) {
      await yieldTask();
      since = performance.now();
    }
    if (signal?.aborted) return;
    const top = Math.floor(y*h/height);
    const bottom = Math.max(top+1, Math.floor((y+1)*h/height)-gap);
    for (let x = 0; x < width; x++, i++) {
      const lo = input[2*i], hi = input[2*i+1];
      if (!(lo | hi)) continue;
      const start = left[x], p = top*w+start;
      if (reduced && pixels[p] === gate) continue;
      const color = wiring.get(lo)?.has(hi) ? wire : gate;
      if (reduced) { pixels[p] = color; continue; }
      const end = left[x+1]-gap;
      for (let v = top; v < bottom; v++) for (let u = start; u < end; u++) {
        pixels[v*w+u] = color;
      }
    }
  }
}
