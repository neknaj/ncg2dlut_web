import type {Design} from "./binary.ts";

// Each loop stores a short periodic signal. A scan line, a pattern of
// several lines and vertical sync can all have different periods.
type Lane = {bits: number[]; gate?: "blank" | "xor"};
const up = 1, right = 2, down = 4, left = 8;

function lut(fn: (pins: number) => number) {
  let value = 0n;
  for (let i = 0; i < 16; i++) value |= BigInt(fn(i)) << BigInt(4*i);
  return value;
}

// Send the successive differences along a folded, bidirectional path.
// The first cell closes the loop independently of the external output,
// so a gate can blank or invert the signal without disturbing its phase.
function loops(lanes: Lane[], control?: number[]) {
  const signals = control ? [{bits:control}, ...lanes] : lanes;
  const sizes = signals.map(({bits}) => {
    if (bits.length < 2 || bits.length % 2) throw new Error("Invalid signal period");
    return bits.length / 2 + 1;
  });
  let width = 2, height = 0, score = Infinity;
  const units = sizes.reduce((total,n) => total + n, 0);
  for (let w = 2; w <= 2 * Math.sqrt(units); w++) {
    const h = sizes.reduce((sum, n) => sum + Math.ceil(n / w), 0);
    const cost = w*h + 0.35*(w-h)**2;
    if (cost < score) { width = w; height = h; score = cost; }
  }
  const design: Design = {width, height, luts:Array(width * height).fill(0n)};
  const pins: number[] = [];
  let y = 0;
  for (const [i, {bits, gate}] of signals.entries()) {
    const reverse = !!control && !i;
    const rows = Math.ceil(sizes[i] / width);
    const first = reverse ? y + rows - 1 : y;
    if (!reverse) pins.push(first + 1);
    y += rows;
    const path = Array.from({length:sizes[i]}, (_, k) => {
      const row = Math.floor(k / width);
      const x = row % 2 ? width - 1 - k%width : k%width;
      return (first + (reverse ? -row : row)) * width + x;
    });
    const side = (delta:number) => delta === -width ? up : delta === width ? down : delta === -1 ? left : right;
    const flip = (t:number) => bits[t] ^ (bits[t-1] ?? 0);
    const last = bits[bits.length - 1];
    for (const [k, point] of path.entries()) {
      const back = k ? side(path[k-1] - point) : reverse ? down : left;
      const turn = k === path.length-1;
      const forward = turn ? back : side(path[k+1] - point);
      design.luts[point] = lut(input => {
        const bit = Number(!!(input & forward)) ^ flip(k);
        if (turn) return bit * back;
        if (k) {
          const other = Number(!!(input & back)) ^ flip(bits.length-k);
          return bit * back + other * forward;
        }
        const enabled = !(input & up) || !gate;
        const out = enabled ? bit : gate === "xor" ? bit ^ 1 : 0;
        return out * back + (bit ^ last) * forward;
      });
    }
  }
  return {design, pins};
}

function cyclic(count: number, f: (i:number) => number) {
  return Array.from({length:count}, (_,i) => f(i));
}

function movie(name:string, device:string, labels:string[], options:string, data:ReturnType<typeof loops>,
    frame:number, fps:number) {
  const {design, pins} = data;
  const ports = labels.map((label,i) => label.toLowerCase().replace(/^([rgb])0$/, "$1") + "-L" + pins[i]);
  return {
    name, design, pins:pins.map(n=>"oL"+n), signals:labels, samples:[] as number[],
    io:[device, ...ports, options, "hz-"+frame*fps].filter(Boolean).join("."),
    frame, note:fps+" fps　"+frame+" tick/フレーム",
  };
}

export function stripAnimation() {
  const colors = [0xff0024,0xff8000,0xffe600,0x12dc30,0x00fff2,0x1270ff,0x811aff,0xff20ba];
  const bits:number[] = [];
  for (const rgb of colors) for (const shift of [8,16,0]) {
    for (let b=7;b>=0;b--) bits.push(1,rgb>>(shift+b)&1,0);
  }
  // Mask every ninth LED word for reset. The eight-color stream keeps
  // running, so the next frame begins one LED farther along the strip.
  const frame = bits.length + 72;
  const reset = cyclic(frame, i => Number((i+1)%frame >= bits.length));
  return movie("NeoPixel　流れる 8 色", "ws2812b", ["DIN"], "n-8.hi-2.low-32",
    loops([{bits, gate:"blank"}], reset), frame, 8);
}

const tile = 3;
function checker(x:number, y:number) {
  return (Math.floor(x / tile) ^ Math.floor(y / tile)) & 1;
}

function scan(w:number,h:number) {
  const line = (w+2)*2, frame = line*h;
  const lanes:Lane[] = [
    {bits:[1,0]},
    {bits:cyclic(line, i => Number(i>=2))},
    {bits:cyclic(frame, i => Number(i>=2))},
    {bits:cyclic(line, i => Number(i>=4))},
  ];
  return {line, frame, lanes};
}

export function vgaAnimation() {
  const w = 24, h = 17;
  const {line,frame,lanes} = scan(w,h);
  // 17 rows per frame versus a 6-row repeat. This scrolls one row/frame.
  for (const mask of [1,2,4]) {
    lanes.push({bits:cyclic(line*tile*2, i => {
      const x = Math.floor(i%line/2)-2, y = Math.floor(i/line);
      if (x<0 || !checker(x,y)) return 0;
      const color = [6,7,3,7][Math.floor(x/tile)%4];
      return Number(!!(color&mask));
    })});
  }
  return movie("VGA　動く市松模様", "vga", ["PCLK","HS","VS","DE","R","G","B"],
    "", loops(lanes), frame, 10);
}

export function gradient() {
  const w=16, h=15;
  const {line,frame,lanes}=scan(w,h);
  const labels=["PCLK","HS","VS","DE"];
  const widths=[5,6,5];
  for (const [channel,width] of widths.entries()) {
    for(let bit=0;bit<width;bit++) {
      labels.push("RGB"[channel]+bit);
      // A 15-line frame advances by one line against an 8-line period.
      lanes.push({bits:cyclic(line*8, t=>{
        const x=Math.floor(t%line/2)-2, y=Math.floor(t/line);
        if (x<0) return 0;
        const phase=x/w+y/8-channel/3;
        const value=Math.round((0.5+0.5*Math.cos(2*Math.PI*phase))*(2**width-1));
        return value>>bit&1;
      })});
    }
  }
  return movie("VGA　RGB565 グラデーション", "vga", labels,
    "dac-1", loops(lanes), frame, 10);
}

// DVI 1.0 §3.2.2, figure 3-5. Reset the running disparity per active line.
function tmds(bytes: number[]) {
  let balance = 0;
  const ones = (v:number) => v.toString(2).split("1").length-1;
  return bytes.map(byte => {
    const count = ones(byte);
    const invert = count>4 || (count===4 && !(byte&1));
    let qm = byte & 1;
    for (let i=1; i<8; i++) {
      const next = ((qm>>(i-1)) ^ (byte>>i) ^ Number(invert)) & 1;
      qm |= next << i;
    }
    const difference = 2*ones(qm) - 8;
    const flip = balance && difference ? balance*difference>0 : invert;
    const word = (flip ? 512 : 0) | (invert ? 0 : 256) | (flip ? qm^255 : qm);
    balance += 2*ones(word) - 10;
    return word;
  });
}

export function dviAnimation() {
  const w = 16, h = 11, line = (w+2)*10, frame = h*line;
  const lanes:Lane[] = [];
  for (const shift of [0,8,16]) {
    const bits:number[] = [];
    for (let y=0;y<tile*2;y++) {
      const bytes = cyclic(w, x => {
        const color = checker(x,y) ? [0xffab31,0x60ddff,0xf6efba][Math.floor(x/tile)%3] : 0x11213c;
        return color>>shift & 255;
      });
      const blank = shift ? [0x354,0x354] : [0x154,0x2ab];
      for (const word of [...blank,...tmds(bytes)]) {
        for (let b=0;b<10;b++) bits.push(word>>b & 1);
      }
    }
    lanes.push({bits, gate:shift ? undefined : "xor"});
  }
  // Blue CTL2 (0x154) -> CTL0 (0x354) at the first line of each frame.
  // The vertical sync pulse reaches the tap one tick after its source.
  const vertical = cyclic(frame, i => Number(i===8));
  return movie("DVI　動く市松模様", "dvi", ["B","G","R"],
    "", loops(lanes, vertical), frame, 10);
}
