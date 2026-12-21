import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {loadLut} from "@neknaj/ncg2dlut-wat";
import {createCircuit} from "../../circuit.ts";
import {fromLut} from "../../editor.ts";
import {gateVariants} from "./gate-variants.ts";
import {portConnections} from "../../ports.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
const api=await loadLut();
const specs={
  "not-nand":{ticks:3, gates:1, inverters:1},
  "not-nor": {ticks:3, gates:1, inverters:1},
  "and-nand":{ticks:5, gates:2, inverters:1},
  "and-nor": {ticks:4, gates:3, inverters:2},
  "or-nand": {ticks:4, gates:3, inverters:2},
  "or-nor":  {ticks:5, gates:2, inverters:1},
  "xor-nand":{ticks:6, gates:4, inverters:0},
  "xor-nor": {ticks:9, gates:5, inverters:1},
};

function checkGates({id, design:{width,luts}}) {
  const expected=id.split("-")[1].toUpperCase();
  const gates=[];
  for (const [i,lut] of luts.entries()) {
    const outputs=fromLut(lut,api).filter(rule => rule.gate!=="LOW");
    if (!outputs.length) continue;
    if (outputs[0].gate==="BUF") {
      assert(outputs.every(r => r.gate==="BUF" && r.mask===outputs[0].mask), id+" wire");
      continue;
    }
    assert.equal(outputs.length,1,id);
    const [{gate,mask}]=outputs;
    assert.equal(gate,expected,id);
    assert.equal([1,2,4,8].filter(bit => mask&bit).length,2,id+" gate inputs");
    gates.push({x:i%width+1, y:Math.floor(i/width)+1, mask, seen:new Set()});
  }
  assert.equal(gates.length,specs[id].gates,id);
  return gates;
}

function checkCircuit(circuit, fixture) {
  const {id,pins,signals}=fixture, {ticks,inverters}=specs[id];
  const gates=checkGates(fixture);
  const connected=[];
  for (const side of ["up","right","down","left"]) {
    const n=side==="up" || side==="down" ? circuit.width : circuit.height;
    for (let i=1; i<=n; i++) {
      const {input,output}=portConnections(circuit,side,i);
      const pin=side[0].toUpperCase()+i;
      if (input) connected.push("i"+pin);
      if (output) connected.push("o"+pin);
    }
  }
  assert.deepEqual(connected.sort(),[...pins].sort(),id+" boundary");
  const op=id.split("-")[0], count=op==="not" ? 2 : 4;
  assert.deepEqual(signals, count===2 ? ["A","Y"] : ["A","B","Y"]);
  const inputs=pins.slice(0,-1), output=pins.at(-1);
  assert(inputs.every(pin => pin.startsWith("iL")) && output.startsWith("oR"), id);
  const value=word => {
    const a=word&1, b=word>>1;
    return {not:1-a, and:a&b, or:a|b, xor:a^b}[op];
  };
  // Fill the board, then exercise every ordered pair of inputs without
  // waiting between steps. Both branches of each gate must stay aligned.
  circuit.stepN(ticks);
  const pending=Array(ticks-1).fill(value(0));
  function drive(word) {
    inputs.forEach((pin,i) => circuit.setInput("left",Number(pin.slice(2)),!!(word & (1<<i))));
    pending.push(value(word));
    circuit.step();
    assert.equal(Number(circuit.getOutput("right",Number(output.slice(2)))), pending.shift(), id);
    for (const {x,y,mask,seen} of gates) seen.add(circuit.getInputs(x,y)&mask);
  }
  for (let i=0; i<count; i++) for (let j=0; j<count; j++) {
    drive(i);
    drive(j);
  }
  for (let i=0; i<ticks; i++) drive(0);
  // A tied-input gate sees only 00 and 11, and it must see both.
  const tied=gates.filter(({mask,seen}) => seen.size===2 && seen.has(0) && seen.has(mask));
  assert.equal(tied.length,inverters,id+" tied inputs");
}

const fixtures=gateVariants();
assert.deepEqual(fixtures.map(f=>f.id).sort(),Object.keys(specs).sort());
for (const fixture of fixtures) {
  const {id,design:{width,height,luts}}=fixture;
  assert.equal(fixture.io,"");
  assert.deepEqual(fixture.samples,[]);
  assert.equal(luts.length,width*height,id);
  for (const engine of [undefined,EventCircuit]) {
    const circuit=await createCircuit(width,height,engine);
    try {
      luts.forEach((lut,i) => circuit.setLut(i%width+1,Math.floor(i/width)+1,lut));
      checkCircuit(circuit,fixture);
      assert.equal(circuit.eventMode,!!engine,id);
    } finally { circuit.dispose(); }
  }
}
