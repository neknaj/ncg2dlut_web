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
