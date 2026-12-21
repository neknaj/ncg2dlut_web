import { normal } from "./zoom.ts";
import { inputColor, outputColor } from "./signals.ts";
import type { Circuit } from "./circuit.ts";

// Use the platform's byte order for ImageData, which is always RGBA in memory.
const colors = new Uint32Array(new Uint8Array([
  8,8,8,255, 122,122,122,255, 255,160,32,255,
]).buffer);

export function overviewPixels(circuit: Circuit, pixels: Uint32Array) {
  const {width, height, states, occupied} = circuit;
  let changed = 0;
  for (let y = 0, i = 0, j = width + 3; y < height; y++, j += 2) {
    for (let x = 0; x < width; x++, i++, j++) {
      const pixel = colors[states[j] ? 2 : occupied[i]];
      changed |= pixels[i] ^ pixel;
      pixels[i] = pixel;
    }
  }
  return changed !== 0;
}

// Dim colours are precomposed against #080808 so outputs cover inputs.
function masks(size: number, compact: boolean) {
  const sheet = document.createElement("canvas");
  sheet.width = 4 * size;
  sheet.height = 8 * size;
  const ctx = sheet.getContext("2d")!;
  for (let i = 0; i < 32; i++) {
    if (!compact && !(i & 15)) continue;
    const input = i < 16;
    ctx.save();
    ctx.translate(((i & 3) + .5) * size, ((i >> 2) + .5) * size);
    ctx.scale((size - 2) / 100, (size - 2) / 100);
    const {on, off} = input ? inputColor : outputColor;
    const path = new Path2D(input
      ? "M-50 -50 H50 L37 -37 H-37 Z"
      : "M-18.63 -21.39 L0 -34.5 L18.63 -21.39 L11.73 -14.49 L0 -22.77 L-11.73 -14.49 Z");
    // In the glyph view the output tip sits halfway across the input band (37..50).
    const shift = !input && !compact ? (37 + 50) / 2 - 34.5 : 0;
    for (let d = 0; d < 4; d++) {
      ctx.fillStyle = i & (1 << d) ? on : off;
      ctx.translate(0, -shift);
      ctx.fill(path);
      ctx.translate(0, shift);
      ctx.rotate(Math.PI / 2);
    }
    ctx.restore();
  }
  // Keep the atlas below 10 MiB even with high-DPI zoom.
  const atlas = document.createElement("canvas");
  atlas.width = atlas.height = size * 16;
  const opaque = atlas.getContext("2d", {alpha: false})!;
  opaque.fillStyle = "#080808";
  opaque.fillRect(0, 0, atlas.width, atlas.height);
  for (let i = 0; i < 256; i++) {
    const x = (i & 15) * size, y = (i >> 4) * size;
    for (const mask of [i >> 4, (i & 15) + 16]) {
      opaque.drawImage(sheet, (mask & 3) * size, (mask >> 2) * size, size, size, x, y, size, size);
    }
  }
  return atlas;
}

export function paintDiagram(ctx: CanvasRenderingContext2D, element: HTMLElement,
    u: number, v: number, size: number, value: number, prev: number) {
  const input = value >> 4, out = value & 15;
  // The diagram cuts a gap only where an output arrow is present.
  ctx.fillStyle = "#080808";
  ctx.fillRect(u, v, size, size);
  const band = size / 16;
  for (let d = 0; d < 4; d++) {
    const bit = 1 << d;
    if (prev < 0 || ((value ^ prev) & (bit << 4)))
      element.style.setProperty("--in" + d, input & bit ? inputColor.on : "");
    if (prev < 0 || ((value ^ prev) & bit))
      element.style.setProperty("--out" + d, out & bit ? outputColor.wireOn : "");
    if (input & bit) {
      ctx.fillStyle = inputColor.on;
      if (d % 2) ctx.fillRect(u + (d === 1 ? size - band : 0), v + band, band, 14 * band);
      else ctx.fillRect(u + band, v + (d === 2 ? size - band : 0), 14 * band, band);
    }
    // An edited LUT can still have the previous output until the next tick.
    if (out & bit) {
      ctx.fillStyle = outputColor.wireOn;
      const x = u + (d === 1 ? size - band/3 : 0), y = v + (d === 2 ? size - band/3 : 0);
      const offset = size * .42;
      ctx.fillRect(x + (d % 2 ? 0 : offset), y + (d % 2 ? offset : 0),
        d % 2 ? band/3 : size - 2 * offset, d % 2 ? size - 2 * offset : band/3);
    }
  }
}

export function signalLayer(board: HTMLElement, circuit: Circuit) {
  const canvas = board.appendChild(document.createElement("canvas"));
  const ctx = canvas.getContext("2d", {alpha: false})!;
  let size = 0, compact = false, detailed = false, sheet: HTMLCanvasElement;
  let previous = new Int16Array(0);
  let x0 = 0, y0 = 0, cols = 0, rows = 0;
  function resize(x: number, y: number, width: number, height: number, pitch: number, diagram: boolean) {
    const next = Math.min(96, Math.round(pitch * devicePixelRatio));
    canvas.style.gridArea = [y + 2, x + 2, y + height + 2, x + width + 2].join(" / ");
    const changed = size !== next || compact !== (pitch < normal) || detailed !== diagram;
    if (!changed && x0 === x && y0 === y && cols === width && rows === height) return;
    if (changed) {
      size = next;
      compact = pitch < normal;
      detailed = diagram;
      if (!detailed) sheet = masks(size, compact);
    }
    x0 = x; y0 = y; cols = width; rows = height;
    canvas.width = size * cols;
    canvas.height = size * rows;
    previous = new Int16Array(cols * rows).fill(-1);
  }
  const bits = Array.from({ length: 16 }, (_, i) => i.toString(2).padStart(4, "0"));
  function describe(button: HTMLButtonElement, i: number) {
    const x = i % circuit.width + 1, y = Math.floor(i / circuit.width) + 1;
    button.title = "(" + x + ", " + y + ") in: " + bits[circuit.getInputs(x, y)] +
      " out: " + bits[circuit.getState(x, y)] + "\n" + button.getAttribute("aria-description");
  }
  function paint(cells: Map<number, HTMLButtonElement>) {
    for (const [i, button] of cells) {
      const x = i % circuit.width, y = Math.floor(i / circuit.width);
      const out = circuit.getState(x + 1, y + 1);
      const input = circuit.getInputs(x + 1, y + 1);
      const value = compact && !out && !input && !circuit.occupied[i] ? 256 : input * 16 + out;
      const j = (y - y0) * cols + x - x0;
      const prev = previous[j];
      if (prev === value) continue;
      previous[j] = value;
      const u = (x - x0) * size, v = (y - y0) * size;
      if (detailed) {
        paintDiagram(ctx, button, u, v, size, value, prev);
      } else if (value === 256) {
        ctx.fillStyle = "#080808";
        ctx.fillRect(u, v, size, size);
      } else ctx.drawImage(sheet, out * size, input * size, size, size, u, v, size, size);
      if (button === hover) describe(button, i);
    }
  }
  let hover: HTMLButtonElement | undefined;
  function bind(button: HTMLButtonElement, i: number) {
    button.onpointerenter = () => { hover = button; describe(button, i); };
    button.onpointerleave = () => { hover = undefined; };
  }
  return {resize, paint, describe, bind};
}
