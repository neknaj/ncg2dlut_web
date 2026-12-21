import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import init, { EventCircuit } from "@neknaj/ncg2dlut-rs";
import { createCircuit } from "./circuit.ts";

const wasm = new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm"));
await init({ module_or_path: await readFile(wasm) });
const dense = await createCircuit(5, 1);
const event = await createCircuit(5, 1, EventCircuit);
try {
  for (const board of [dense, event]) {
    for (let x = 1; x <= 5; x++) board.setLut(x, 1, 0x2222222200000000n);
  }
  for (let t = 0; t < 25; t++) {
    for (const board of [dense, event]) {
      if (t === 7) board.setLut(4, 1, 0x0000000022222222n);
      if (t === 14) board.reset();
      board.setInput("left", 1, t % 3 === 0);
      board.step();
    }
    assert.equal(event.eventMode, t < 7 || t >= 14);
    // Read the same cell across tick boundaries before taking any snapshots.
    for (let direction = 0; direction < 4; direction++) {
      assert.equal(event.getState(1, 1), dense.getState(1, 1));
    }
    if (t % 5 === 0) assert.deepEqual(event.states, dense.states);
    assert.equal(event.getOutput("right", 1), dense.getOutput("right", 1));
    event.getState(1, 1);
  }
} finally {
  event.dispose();
  dense.dispose();
}

const switching = await createCircuit(1, 1, EventCircuit);
switching.setLut(1, 1, 0x2222222200000000n);
switching.setInput("left", 1, true);
switching.step();
switching.selectWat();
assert.equal(switching.getState(1, 1), 2);
assert.equal(switching.selectEvents(EventCircuit), false);
assert.equal(switching.eventMode, false);
switching.reset();
assert.equal(switching.eventMode, true);
switching.selectWat();
switching.setInput("left", 1, true);
assert.equal(switching.selectEvents(EventCircuit), true);
switching.step();
assert.equal(switching.getOutput("right", 1), true);
switching.dispose();

let failures = 0;
class Failing { constructor() { throw new Error("initialization failed"); } }
const fallback = await createCircuit(1, 1, Failing, () => failures++);
fallback.setLut(1, 1, 0x1111111111111111n);
fallback.stepN(2);
assert.equal(failures, 1);
assert.equal(fallback.eventMode, false);
assert.equal(fallback.getState(1, 1), 1);
fallback.dispose();

// An autonomous oscillator with a held input exercises propagation, lazy
// reads, reset, live LUT edits and an odd number of WAT buffer swaps.
const full = await createCircuit(5, 2);
const fast = await createCircuit(5, 2, EventCircuit);
try {
  const pins = ["left","up","right","down"].flatMap(side =>
    Array.from({length:side==="left" || side==="right" ? 2 : 5}, (_,i) =>
      ({side,index:i+1,read:fast.outputReader(side,i+1)})));
  function checkPins() {
    for (const pin of pins)
      assert.equal(pin.read(),Number(full.getOutput(pin.side,pin.index)));
  }
  for (const grid of [full, fast]) {
    grid.setLut(1, 1, 0x00ff00ff00ff00ffn);
    grid.setLut(2, 1, 0xffffffff00000000n);
    for (let x=1; x<=5; x++) grid.setLut(x, 2, 0x2222222200000000n);
  }
  for (const count of [0,1,4,7,63,64,65,511,65535,3,2,13]) {
    for (const grid of [full,fast]) {
      if (count===3) grid.setLut(3,2,0x0000000022222222n);
      if (count===13) grid.reset();
      grid.setInput("left",2,!!(count&1));
    }
    checkPins();
    for (let t=0;t<count;t++) full.step();
    fast.stepN(count);
    checkPins();
    assert.equal(fast.getState(1,1),full.getState(1,1));
    assert.equal(fast.getOutput("right",2),full.getOutput("right",2));
    assert.deepEqual(fast.states,full.states);
    checkPins();
  }
} finally {
  fast.dispose();
  full.dispose();
}

// Two monitors and the analyzer read the same pins in separate passes.
let reads=0;
class Counting extends EventCircuit {
  getState(x,y) { reads++; return super.getState(x,y); }
}
const shared=await createCircuit(2,1,Counting);
try {
  const a=shared.outputReader("up",1), b=shared.outputReader("up",2);
  shared.setLut(1,1,0x00ff00ff00ff00ffn);
  shared.setLut(2,1,0xffffffff00000000n);
  for (let tick=1;tick<=8;tick++) {
    shared.step();
    const expected=Number([1,2].includes(tick%4));
    for (let pass=0;pass<3;pass++)
      assert.deepEqual([a(),b()],[expected,Number([2,3].includes(tick%4))]);
    assert.equal(reads,2*tick);
  }
  shared.stepN(2);
  assert.deepEqual([a(),b()],[1,1]);
  shared.selectWat();
  shared.step();
  assert.deepEqual([a(),b()],[0,1]);
  shared.reset();
  assert.deepEqual([a(),b()],[0,0]);
} finally {
  shared.dispose();
}

// Each neighbor relays its boundary input toward the center. Its other
// three outputs have opposite polarity to catch a reversed direction.
const probes=await createCircuit(3,3,Counting);
try {
  const sides=["up","right","down","left"];
  const center=sides.map(side=>probes.cellReaders(2,2,side));
  const edges=[[2,1],[3,2],[2,3],[1,2]].map(([x,y],bit)=>{
    const inward=[4,8,1,2][bit];
    let lut=0n;
    for (let row=15;row>=0;row--)
      lut=(lut<<4n) | BigInt(row & (1<<bit) ? inward : 15 ^ inward);
    probes.setLut(x,y,lut);
    return probes.cellReaders(x,y,sides[bit]);
  });
  probes.setLut(2,2,0xfedcba9876543210n);
  const sample=(pins,key)=>pins.reduce((word,pin,i)=>word | (pin[key]() << i),0);
  function drive(word) {
    sides.forEach((side,i)=>probes.setInput(side,2,!!(word & (1<<i))));
    assert.equal(sample(edges,"input"),word);
  }
  let previous=0;
  for (const word of [1,2,4,8,5,10,15]) {
    reads=0;
    drive(word ^ 15);
    drive(word);
    assert.equal(reads,0);
    probes.step();
    assert.equal(center[0].input(),word & 1);
    assert.equal(reads,1);
    assert.equal(sample(center,"input"),word);
    assert.equal(reads,4);
    assert.equal(sample(center,"output"),previous);
    assert.equal(sample(center,"input"),word);
    assert.equal(reads,5);
    previous=word;
  }
  probes.reset();
  assert.equal(sample(edges,"input") | sample(center,"input") | sample(center,"output"),0);
  drive(6);
  probes.stepN(2);
  assert.equal(sample(center,"input"),6);
  assert.equal(sample(center,"output"),6);
  probes.selectWat();
  drive(9);
  probes.step();
  assert.equal(sample(center,"input"),9);
  assert.equal(sample(center,"output"),6);
  probes.step();
  assert.equal(sample(center,"output"),9);
} finally {
  probes.dispose();
}

const calls=[];
class Measured {
  constructor() { calls.push("init"); }
  stepN(count) { calls.push(count); }
  free() {}
}
const measured=await createCircuit(1,1,Measured);
measured.stepN(0);
assert.deepEqual(calls,[]);
for (const invalid of [-1,1.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
  assert.throws(()=>measured.stepN(invalid),RangeError);
measured.stepN(512);
measured.stepN(0x100000000);
assert.deepEqual(calls,["init",512,0xffffffff,1]);
measured.dispose();

// A sparse frame is reusable only until a newer revision replaces it.
const frames=[Uint32Array.of((5<<4)|2),new Uint32Array(),undefined,Uint32Array.of(1)];
class DeltaSource {
  stepN() {}
  takeChanges() { return frames.shift(); }
  snapshot() { return Uint8Array.of(0,0,0,0,0,8); }
  free() {}
}
const mirror=await createCircuit(3,2,DeltaSource);
try {
  mirror.step();
  const first=mirror.changes;
  assert.deepEqual(first,Uint32Array.of(82));
  assert.equal(mirror.states[13],2);
  mirror.step();
  assert.equal(mirror.stateRevision,1);
  assert.equal(mirror.changes,first);
  mirror.step();
  assert.equal(mirror.changes,undefined);
  assert.equal(mirror.stateRevision,2);
  assert.equal(mirror.states[13],8);
  mirror.step();
  assert.deepEqual(mirror.changes,Uint32Array.of(1));
  mirror.selectWat();
  mirror.step();
  assert.equal(mirror.changes,undefined);
  mirror.reset();
  assert.equal(mirror.changes,undefined);
} finally { mirror.dispose(); }
