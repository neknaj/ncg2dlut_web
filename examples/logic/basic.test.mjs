import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {U, R, D, L, HIGH, loadLut} from "@neknaj/ncg2dlut-wat";
import {createCircuit} from "../../circuit.ts";
import {logicExamples} from "./basic.ts";
import {portConnections} from "../../ports.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
const {decomposeLut} = await loadLut();

// Wiring may fan out or cross. Each logic cell implements one basic gate.
const gates = new Map();
for (const a of [U,R,D,L]) {
  gates.set(HIGH^a, "NOT");
  for (const b of [U,R,D,L]) if (a !== b) {
    gates.set(a&b, "AND");
    gates.set(a|b, "OR");
    gates.set(a^b, "XOR");
  }
}
const expectedGates = {
  "half-adder-gates":["AND","XOR"],
  "full-adder-gates":["AND","AND","OR","XOR","XOR"],
  "mux-gates":["AND","AND","NOT","OR"],
};
function checkGates({id, design}) {
  const used = [];
  for (const lut of design.luts) {
    const outputs = Object.values(decomposeLut(lut)).filter(Boolean);
    if (outputs.every(table => [U,R,D,L].includes(table))) continue;
    assert.equal(new Set(outputs).size, 1, id+" has multiple functions in a gate cell");
    used.push(gates.get(outputs[0]));
  }
  assert.deepEqual(used.sort(), expectedGates[id], id);
}

// Drive by the visible switch names and read the labeled output pins.
function connect(circuit, {id, pins, signals}) {
  const inputs = {}, outputs = {}, connected = [];
  for (const side of ["up","right","down","left"]) {
    const length = side==="up" || side==="down" ? circuit.width : circuit.height;
    for (let i=1; i<=length; i++) {
      const {input,output} = portConnections(circuit,side,i);
      const pin = side[0].toUpperCase()+i;
      if (input) {
        connected.push("i"+pin);
        inputs[signals[pins.indexOf("i"+pin)]] = bit => circuit.setInput(side,i,!!bit);
      }
      if (output) {
        connected.push("o"+pin);
        outputs[signals[pins.indexOf("o"+pin)]] = () => Number(circuit.getOutput(side,i));
      }
    }
  }
  assert.deepEqual(connected.sort(), [...pins].sort(), id+" boundary");
  assert.equal(signals.length, pins.length, id);
  assert.equal(new Set(signals).size, pins.length, id);
  return {inputs, outputs};
}

function truthTable(circuit, {inputs, outputs}, id, latency) {
  const half = id.startsWith("half"), mux = id.startsWith("mux");
  const count = half ? 4 : 8;
  // Change inputs on every tick. A balanced path preserves even a
  // single-tick pulse and delivers both sum and carry together.
  const pending = Array(latency-1).fill(0);
  for (let i=0; i<count+latency-1; i++) {
    const a=i&1, b=i>>1&1, c=i>>2&1;
    inputs.A(a);
    inputs.B(b);
    if (mux) inputs.Sel(c);
    else if (!half) inputs.Cin(c);
    pending.push(mux ? (c ? b : a) : a+b+(half ? 0 : c));
    circuit.step();
    const result = mux ? outputs.Y() : outputs.S()+2*outputs.Cout();
    assert.equal(result, pending.shift(), id+" tick "+(i+1));
  }
}

function ripple(circuit, {inputs, outputs}) {
  function set(a,b,cin) {
    for (let i=0; i<4; i++) {
      inputs["A"+i](a>>i&1);
      inputs["B"+i](b>>i&1);
    }
    inputs.Cin(cin);
  }
  function result() {
    let value = outputs.Cout()<<4;
    for (let i=0; i<4; i++) value |= outputs["S"+i]()<<i;
    return value;
  }
  for (let a=0; a<16; a++) for (let b=0; b<16; b++) for (const cin of [0,1]) {
    set(a,b,cin);
    circuit.stepN(4);
    assert.equal(result(), a+b+cin, [a,b,cin].join("+"));
  }
  set(15,0,0);
  circuit.stepN(4);
  assert.equal(result(), 15);
  for (const [cin, expected] of [[1,[14,12,8,16]], [0,[17,19,23,15]]]) {
    inputs.Cin(cin);
    for (const value of expected) {
      circuit.step();
      assert.equal(result(), value, "carry propagation");
    }
  }
}

function oscillator(circuit, {inputs, outputs}) {
  for (let phase=0; phase<4; phase++) {
    inputs.RST(0);
    for (let i=0; i<12+phase; i++) {
      circuit.step();
      assert.equal(outputs.Q(), Number(i%4<2), "oscillator tick "+(i+1));
    }
    inputs.RST(1);
    for (let i=0; i<4; i++) {
      circuit.step();
      assert.equal(outputs.Q(), 0, "reset");
    }
  }
}

const latencies = {"half-adder":1, "full-adder":1, mux:1, "half-adder-gates":2, "full-adder-gates":6, "mux-gates":5};
const fixtures = logicExamples();
assert.deepEqual(fixtures.map(f => f.id).sort(), [...Object.keys(latencies),"ripple-adder","oscillator"].sort());
for (const fixture of fixtures) {
  const {id, design:{width,height,luts}} = fixture;
  assert.equal(fixture.io, "");
  assert.deepEqual(fixture.samples, []);
  assert.equal(luts.length, width*height, id);
  if (id.endsWith("-gates")) checkGates(fixture);
  for (const engine of [undefined, EventCircuit]) {
    const circuit = await createCircuit(width,height,engine);
    try {
      luts.forEach((lut,i) => circuit.setLut(i%width+1, Math.floor(i/width)+1, lut));
      const ports = connect(circuit,fixture);
      if (id==="ripple-adder") ripple(circuit,ports);
      else if (id==="oscillator") oscillator(circuit,ports);
      else truthTable(circuit,ports,id,latencies[id]);
      assert.equal(circuit.eventMode, !!engine, id);
    } finally { circuit.dispose(); }
  }
}
