import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {loadLut} from "@neknaj/ncg2dlut-wat";
import {adderVariants} from "./adder-variants.ts";
import {createCircuit} from "../../circuit.ts";
import {fromLut} from "../../editor.ts";
import {portConnections} from "../../ports.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
const api=await loadLut();
const specs={
  "half-adder-nand":{ticks:9, gates:{NAND:5}},
  "full-adder-nand":{ticks:14, gates:{NAND:9}},
  "half-adder-nor":{ticks:9, gates:{NOR:5}},
  "full-adder-nor":{ticks:14, gates:{NOR:9}},
  "half-adder-aon":{ticks:8, gates:{AND:2,OR:1,NOT:1}},
  "full-adder-aon":{ticks:16, gates:{AND:4,OR:3,NOT:2}},
};

// Check the gates as the editor displays them. Each inversion in the
// NAND/NOR examples must really use two separate input edges.
function checkGates({id,design}) {
  const counts={};
  for (const lut of design.luts) {
    const outputs=fromLut(lut,api).filter(r=>r.gate!=="LOW");
    if (outputs.every(r=>r.gate==="BUF")) continue;
    assert.equal(outputs.length,1,id+" extra output on gate");
    const [{gate,mask}]=outputs;
    const inputs=[1,2,4,8].filter(bit=>mask&bit);
    assert.equal(inputs.length,gate==="NOT" ? 1 : 2,id+" "+gate);
    counts[gate]=(counts[gate]??0)+1;
  }
  assert.deepEqual(counts,specs[id].gates,id);
}

function checkAdder(circuit,{id,signals,pins}) {
  const connected=[];
  for (const side of ["up","right","down","left"]) {
    const n=side==="up" || side==="down" ? circuit.width : circuit.height;
    for (let i=1;i<=n;i++) {
      const {input,output}=portConnections(circuit,side,i);
      const pin=side[0].toUpperCase()+i;
      if (input) connected.push("i"+pin);
      if (output) connected.push("o"+pin);
    }
  }
  assert.deepEqual(connected.sort(),[...pins].sort(),id+" boundary");
  const half=id.startsWith("half");
  assert.deepEqual(signals,half?["A","B","S","Cout"]:["A","B","Cin","S","Cout"]);
  const inputs=pins.slice(0,-2), outputs=pins.slice(-2);
  assert(inputs.every(pin=>pin.startsWith("iL")) && outputs.every(pin=>pin.startsWith("oR")));
  const [sum,carry]=outputs.map(pin=>Number(pin.slice(2)));
  const {ticks}=specs[id], count=half?4:8;
  // Fill the pipeline, then switch on every tick, including all ordered
  // pairs of input words. Both outputs must belong to the same word.
  circuit.stepN(ticks);
  const expected=Array(ticks-1).fill(0);
  function drive(word) {
    inputs.forEach((pin,i)=>circuit.setInput("left",Number(pin.slice(2)),!!(word & (1<<i))));
    expected.push((word&1)+(word>>1&1)+(word>>2&1));
    circuit.step();
    const value=Number(circuit.getOutput("right",sum))+2*Number(circuit.getOutput("right",carry));
    assert.equal(value,expected.shift(),id+" "+(circuit.eventMode?"events":"WAT"));
  }
  for (let a=0;a<count;a++) for (let b=0;b<count;b++) {
    drive(a);
    drive(b);
  }
  for (let i=0;i<ticks;i++) drive(0);
}

const fixtures=adderVariants();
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
      checkAdder(circuit,fixture);
      assert.equal(circuit.eventMode,!!engine,id);
    } finally { circuit.dispose(); }
  }
}
