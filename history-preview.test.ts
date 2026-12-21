import { firstCell, historyPixels } from "./history-preview.ts";
import { loadLut, U, R, D, L, LOW } from "@neknaj/ncg2dlut-wat";

function check(ok: boolean, label: string) {
  if (!ok) throw new Error(label);
}

const api = await loadLut();
const wire = api.composeLut({up:U}), gate = (1n << 63n) | wire;
const input = new BigUint64Array(12);
input[0] = 1n;
const luts = input.subarray(8);
check(firstCell(luts) === 0, "empty image ignores the header");
luts[3] = 1n << 63n;
check(firstCell(luts) === 3, "high bits of the last cell");
luts[1] = wire;
check(firstCell(luts) === 1, "low bits of the first occupied cell");

async function preview(width: number, height: number, luts: BigUint64Array, pitch: number, signal?: AbortSignal) {
  const w = Math.ceil(width*pitch*2), h = Math.ceil(height*pitch*2);
  const data = new Uint8ClampedArray(w*h*4);
  await historyPixels({width,height,luts}, {width:w,height:h,data}, pitch, api, signal);
  return (x: number, y: number) => {
    const i = 4*(y*w+x);
    return data.subarray(i,i+4).join();
  };
}

const blue = "118,198,255,255", orange = "242,173,87,255", blank = "0,0,0,0";
luts.set([wire,gate,gate,wire]);
const merged = await preview(4,1,luts,.25);
check(merged(0,0) === orange && merged(1,0) === orange, "gate priority in either cell order");
const actual = await preview(2,2,luts,.5);
check(actual(0,0) === blue && actual(1,0) === orange && actual(1,1) === blue, "distinct 64-bit LUTs");
const enlarged = await preview(2,2,luts,3);
check(enlarged(4,4) === blue && enlarged(5,3) === blank && enlarged(6,4) === orange &&
  enlarged(4,5) === blank && enlarged(4,6) === orange, "one-pixel gaps between cells");

// More than 512 distinct gates precede the complete set of wiring patterns.
const patterns = Array.from({length:513}, (_, i) => BigInt(i*2+1));
const outputs = [LOW, U, R, D, L];
for (const up of outputs) for (const right of outputs)
  for (const down of outputs) for (const left of outputs)
    patterns.push(api.composeLut({up,right,down,left}));
const catalog = await preview(patterns.length,1,BigUint64Array.from(patterns),.5);
for (let i = 0; i < patterns.length; i++)
  check(catalog(i,0) === (i < 513 ? orange : patterns[i] ? blue : blank), "pattern " + i);

const narrow = new BigUint64Array(8192);
narrow[0] = wire;
narrow[8191] = gate;
for (const [w,h] of [[8192,1],[1,8192]]) {
  const map = await preview(w,h,narrow,1/64);
  check(map(0,0) === blue && map(w>>6,h>>6) === blank &&
    map((w-1)>>5,(h-1)>>5) === orange, "isolated cells at either end of a narrow board");
}
const controller = new AbortController();
controller.abort();
const skipped = await preview(2,2,luts,.5,controller.signal);
check(skipped(0,0) === blank, "cancelled selection");
