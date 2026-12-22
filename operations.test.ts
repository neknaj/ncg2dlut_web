import { address, createBinary, fragment, maxBytes, unpack } from "./binary.ts";
import { createTools } from "./selection.ts";
import { createCircuit } from "./circuit.ts";
import { fromLut } from "./editor.ts";
import { loadLut, L, U, R, D } from "@neknaj/ncg2dlut-wat";

function check(ok: boolean, label: string) {
  if (!ok) throw new Error(label);
}

async function rejects(action: () => unknown, label: string) {
  try { await action(); } catch { return; }
  throw new Error("Expected rejection: " + label);
}

const format = await createBinary();
const one = format.encode({width: 1, height: 1, luts: [0n]});
check(one.length === 72 && new DataView(one.buffer).getBigUint64(32, true) === 0x9fa885d8c7930971n, "spec CRC");
for (const offset of [0, 9, 10, 14, 16, 24, 32, 40, 44, 63, 64]) {
  const bad = one.slice();
  bad[offset] ^= offset === 9 ? 16 : 1;
  await rejects(() => format.decode(bad), "offset " + offset);
}
await rejects(() => format.decode(one.slice(0, 71)), "short");
await rejects(() => format.decode(new Uint8Array([...one, 0])), "extra byte");
await rejects(() => unpack("#c=r.!"), "alphabet");
const oversized = await fragment(new Uint8Array(maxBytes + 1));
check(oversized === "", "skip oversized URL");
check(address("repo.change.rev", oversized) === "#l=repo.change.rev", "local only");
check(address(null, oversized) === "", "clear stale URL");
const bomb = await new Response(new Blob([new Uint8Array(maxBytes + 1)]).stream()
  .pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
await rejects(() => unpack("#c=z." + btoa(String.fromCharCode(...new Uint8Array(bomb))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")), "expansion limit");
const big = {width: 484, height: 489, luts: Array<bigint>(484 * 489).fill(7n)};
check(format.decode(format.encode(big)).luts.at(-1) === 7n, "large ALU file");

const api = await loadLut();
const wire = api.composeLut({ right: L });
const down = api.composeLut({ down: U });
const grid = { width: 3, height: 3, luts: [wire, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n] };
const tools = await createTools();
const rect = { x: 0, y: 0, w: 2, h: 1 };
const rotated = tools.perform(grid, rect, "rotate90");
check(rotated.luts![0] === down && rotated.result.h === 2, "clockwise");
const inverse = tools.perform({ ...grid, luts: rotated.luts! }, rotated.result, "rotate270");
check(inverse.luts!.join() === grid.luts.join(), "inverse");
const flipped = tools.perform(grid, rect, "flipX");
check(flipped.luts![1] === api.composeLut({ left: R }) && flipped.luts![0] === 0n, "flip X");
const vertical = tools.perform({ ...grid, luts: rotated.luts! }, rotated.result, "flipY");
check(vertical.luts![3] === api.composeLut({ up: D }), "flip Y");
check(tools.perform(grid, rect, "fill").luts![1] === wire, "fill");
const cut = tools.perform(grid, rect, "cut");
check(cut.luts![0] === 0n && grid.luts[0] === wire, "cut");
await rejects(() => tools.perform(grid, { ...rect, x: 2, w: 1 }, "paste"), "bounds");
check(tools.perform(grid, { ...rect, x: 1 }, "paste").luts![1] === wire, "paste");

// Editor coordinates start at zero. Keep undo rows packed even when the
// rectangle has a nonzero origin and the circuit has a different stride.
for (const [w,h] of [[7,6],[2049,513]]) {
  const board = await createCircuit(w,h);
  const area = {x:w-4,y:h-3,w:4,h:3};
  const all = {x:0,y:0,w,h};
  const values = new BigUint64Array([0n,wire,0n,0xffffffffffffffffn,down,0n,0n,wire,0n,0n,wire,down]);
  board.setLut(w-4,h,wire);
  const empty = board.captureRect(area);
  const revision = board.layoutRevision;
  const expected = new Set([(h-1)*w+w-5]);
  check(!board.replaceRect(area,empty) && board.layoutRevision===revision,"unchanged selection");
  const padded=new BigUint64Array(18);
  padded.set(values,3);
  check(board.replaceRect(area,padded.subarray(3,15)),"strided replace");
  padded.fill(0n);
  check(board.layoutRevision===revision+1 && board.editedCell===undefined,"bulk edit invalidates one layout");
  check(empty.every(v=>!v) && board.captureRect(area).join()===values.join(),"independent packed selections");
  values.forEach((value,i)=>{
    const x=area.x+i%area.w, y=area.y+Math.floor(i/area.w), j=y*w+x;
    if (value) expected.add(j);
    check(board.getLut(x+1,y+1)===value && board.occupied[j]===Number(!!value),"strided index");
  });
  if (board.occupiedSites)
    check(board.occupiedSites.size===expected.size && [...board.occupiedSites].every(i=>expected.has(i)),"sparse edit");
  const before=board.captureRect(all);
  check(!board.replaceRect(all,before),"unchanged full rows");
  await rejects(()=>board.replaceRect({...area,x:area.x+1},values),"right overflow");
  await rejects(()=>board.replaceRect({...area,y:area.y+1},values),"bottom overflow");
  await rejects(()=>board.replaceRect(area,values.subarray(1)),"wrong length");
  await rejects(()=>board.captureRect({...area,x:-1}),"negative selection x");
  check(board.captureRect(area).join()===values.join(),"no partial edit");
  board.replaceRect(area,empty);
  check(board.getLut(w-4,h)===wire && board.occupied.reduce((s,v)=>s+v,0)===1,"preserve neighbor on undo");
  check(!board.occupiedSites || board.occupiedSites.size===1,"sparse undo");
  check(board.replaceRect(all,before) && board.captureRect(area).join()===values.join(),"whole-board paste");
  board.dispose();
}

const large = { width: 64, height: 64, luts: Array<bigint>(4096).fill(wire) };
const random = new BigUint64Array(4096);
crypto.getRandomValues(random);
const arbitrary = { ...large, luts: Array.from(random) };
const repeated = {width:128, height:128, luts:Array<bigint>(16384).fill(wire)};
const noisy = new Uint8Array(49152);
crypto.getRandomValues(noisy);
check(await fragment(noisy)==="", "skip oversized incompressible payload");
await rejects(()=>unpack("#c=r."+"A".repeat(44000)), "encoded URL limit");
for (const design of [grid, large, arbitrary, repeated]) {
  const bytes = format.encode(design);
  const hash = await fragment(bytes);
  check(hash.startsWith(design === arbitrary ? "#c=r." : "#c=z."), "encoding mode");
  const result = format.decode(await unpack(hash));
  check(result.width === design.width && result.height === design.height &&
    result.luts.every((lut, i) => lut === design.luts[i]), "URL round trip");
}
check(fromLut(wire, api)[1].gate === "BUF", "recognize wire");
