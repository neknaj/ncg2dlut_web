import { packInputs, type Circuit } from "./circuit.ts";
import { inputColor, outputColor } from "./signals.ts";

// Bits 0..3 are outputs, 4..7 inputs. The first slot is the background.
const colors = ["#080808", inputColor.off, inputColor.on, outputColor.off, outputColor.on];
const palette = new Uint32Array(new Uint8Array(colors.flatMap(hex => {
  const rgb = parseInt(hex.slice(1), 16);
  return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255];
})).buffer);

export function segmentSize(pitch: number, ratio: number) {
  const pixels = Math.floor(pitch * ratio);
  return pixels < 4 ? 1 : Math.min(pixels, 48);
}

// Resolve diagonal ties clockwise. At 4x4 this leaves one distinct pixel
// for each inner side and three for each outer side.
function segment(x: number, y: number, size: number) {
  const dx = x + .5 - size / 2, dy = y + .5 - size / 2;
  const vertical = Math.abs(dx) === Math.abs(dy) ? dx * dy > 0 : Math.abs(dx) < Math.abs(dy);
  const side = vertical ? (dy < 0 ? 0 : 2) : (dx > 0 ? 1 : 3);
  const r = Math.max(Math.abs(dx), Math.abs(dy)), t = Math.min(Math.abs(dx), Math.abs(dy));
  const depth = size / 2 - r;
  if (size >= 16 && depth < 1) return -1;
  const outer = Math.max(1, Math.round(size * .13)) + Number(size >= 16);
  if (depth < outer) return side + 4;
  if (size < 8) return r > 0 && depth < 2 ? side : -1;
  const edge = Math.max(outer, Math.round(.155 * size + t * .7));
  return depth >= edge && depth < edge + Math.max(1, Math.round(.1 * size)) && t < size * .2 ? side : -1;
}

// Each input/output pair indexes one of 16 x 16 tiles. Black, empty cells bypass it.
export function segmentAtlas(size: number) {
  const pixels = new Uint32Array(256 * size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const bit = segment(x, y, size);
    for (let i = 0; i < 256; i++) {
      const color = bit < 0 ? 0 : (bit < 4 ? 3 : 1) + ((i >> bit) & 1);
      pixels[((i >> 4) * size + y) * 16 * size + (i & 15) * size + x] = palette[color];
    }
  }
  return pixels;
}

export type Region = {x: number; y: number; cols: number; rows: number; size: number};

export function paintSegments(circuit: Circuit, area: Region, atlas: Uint32Array, pixels: Uint32Array) {
  const {x, y, cols, rows, size} = area;
  // Fetch the event runtime's snapshot once instead of crossing the Wasm
  // boundary for the cell and all four neighbours on every iteration.
  const {occupied, width, states} = circuit;
  const stride = width + 2;
  for (let v = 0; v < rows; v++) for (let u = 0; u < cols; u++) {
    const i = (y + v + 1) * stride + x + u + 1;
    const input = packInputs(states[i - stride], states[i + 1], states[i + stride], states[i - 1]);
    const output = states[i];
    const empty = !input && !output && !occupied[(y + v) * width + x + u];
    let src = (input * 16 * size + output) * size, dst = (v * cols * size + u) * size;
    for (let j = 0; j < size; j++, src += size * 16, dst += size * cols) {
      for (let k = 0; k < size; k++) pixels[dst + k] = empty ? palette[0] : atlas[src + k];
    }
  }
}
