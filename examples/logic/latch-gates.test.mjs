import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {loadLut} from "@neknaj/ncg2dlut-wat";
import {createCircuit} from "../../circuit.ts";
import {fromLut} from "../../editor.ts";
import {latchGateExamples} from "./latch-gates.ts";
import {portConnections} from "../../ports.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
const api=await loadLut();
const specs={
  "sr-latch-gates":      {ticks:4, signals:["S","R","Q"],      gates:{AND:1, OR:1, NOT:1}},
  "gated-sr-latch-gates":{ticks:7, signals:["S","R","EN","Q"], gates:{AND:3, OR:1, NOT:1}},
  "d-latch-gates":       {ticks:5, signals:["D","EN","Q"],     gates:{AND:2, OR:1, NOT:1}},
};

function checkGates({id,design}) {
  const counts={};
  for (const lut of design.luts) {
    const rules=fromLut(lut,api).filter(r=>r.gate!=="LOW");
    if (rules.every(r=>r.gate==="BUF")) continue;
    assert.equal(rules.length,1,id+" gate outputs");
    const [{gate,mask}]=rules;
    assert.equal([1,2,4,8].filter(bit=>mask&bit).length,gate==="NOT" ? 1 : 2,id+" "+gate);
    counts[gate]=(counts[gate]??0)+1;
  }
  assert.deepEqual(counts,specs[id].gates,id);
}

function checkLatch(circuit,{id,signals,pins}) {
  const {ticks}=specs[id];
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
  assert.deepEqual(signals,specs[id].signals);
  const inputs=signals.slice(0,-1), q=Number(pins.at(-1).slice(2));
  assert(pins.slice(0,-1).every(pin=>pin.startsWith("iL")) && pins.at(-1).startsWith("oR"),id);
  function step(word) {
    inputs.forEach((name,i)=>circuit.setInput("left",Number(pins[i].slice(2)),!!word[name]));
    circuit.step();
    return Number(circuit.getOutput("right",q));
  }
  const write=bit=>({S:bit, R:1-bit, D:bit, EN:1});
  // With EN low, continue changing every data input during the hold.
  const hold=t=>inputs.includes("EN") ? {S:t&1, R:t>>1&1, D:t&1, EN:0} : {S:0,R:0};
  const state=()=>Array.from({length:circuit.width*circuit.height},(_,i)=>
    circuit.getState(i%circuit.width+1, Math.floor(i/circuit.width)+1));

  // Only the inverter turns on at startup. Check internal stability too.
  assert.equal(step({}),0);
  const initial=state();
  assert.equal(initial.filter(Boolean).length,1);
  for (let i=0; i<16; i++) {
    assert.equal(step({}),0,id+" startup");
    assert.deepEqual(state(),initial,id);
  }

  for (const previous of [0,1]) for (let bits=0; bits<2**inputs.length; bits++) {
    const word=Object.fromEntries(inputs.map((name,i)=>[name,bits>>i&1]));
    const expected=word.EN===0 ? previous : word.D ?? (word.S || (word.R ? 0 : previous));
    // Check both stored values, every input word and every release phase.
    // Four ticks suffice even when the output pin has a longer latency.
    for (let width=4; width<=7; width++) {
      for (let t=1; t<=ticks+4; t++) {
        const value=step(write(previous));
        if (t>=ticks) assert.equal(value,previous,id+" preload");
      }
      for (let t=1; t<=ticks+16; t++) {
        const value=step(t<=width ? word : hold(t));
        assert.equal(value,t<ticks ? previous : expected,
          id+" previous "+previous+" inputs "+bits+" width "+width+" tick "+t);
      }
    }
  }

  // A shorter pulse leaves old bits circulating. Confirm the minimum
  // write width and verify that a full reset write clears every phase.
  for (let width=1; width<4; width++) {
    circuit.reset();
    for (let t=1; t<=ticks+8; t++) {
      const value=step(t<=width ? write(1) : hold(t));
      assert.equal(value,Number(t>=ticks && (t-ticks)%4<width),id+" partial write");
    }
    for (let t=1; t<=ticks+12; t++) {
      const value=step(t<=4 ? write(0) : hold(t));
      if (t>=ticks) assert.equal(value,0,id+" recovery");
    }
  }
}

const fixtures=latchGateExamples();
assert.deepEqual(fixtures.map(f=>f.id).sort(),Object.keys(specs).sort());
for (const fixture of fixtures) {
  const {id,design:{width,height,luts}}=fixture;
  assert.equal(fixture.io,"");
  assert.deepEqual(fixture.samples,[]);
  assert.equal(luts.length,width*height,id);
  checkGates(fixture);
  for (const engine of [undefined,EventCircuit]) {
    const circuit=await createCircuit(width,height,engine);
    try {
      luts.forEach((lut,i)=>circuit.setLut(i%width+1,Math.floor(i/width)+1,lut));
      checkLatch(circuit,fixture);
      assert.equal(circuit.eventMode,!!engine,id);
    } finally { circuit.dispose(); }
  }
}
