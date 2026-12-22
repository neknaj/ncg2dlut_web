import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createCircuit} from "../circuit.ts";
import {logicFixtures,logicGroups} from "../examples/logic/index.ts";
import init,{Analysis} from "./pkg/analysis.js";
import {activePins,columns,snapshot} from "./board.ts";

await init({module_or_path:await readFile(new URL("./pkg/analysis_bg.wasm",import.meta.url))});

function boundary(w,h) {
  const pins=[], add=(side,index)=>pins.push({side,index});
  for (let i=1;i<=w;i++) add("up",i);
  for (let i=1;i<=h;i++) {add("left",i);add("right",i);}
  for (let i=1;i<=w;i++) add("down",i);
  return pins;
}

const sequential=new Set(logicGroups.find(g=>g.ids.includes("oscillator")).ids);
const adders=new Map([
  ["full-adder",1],["full-adder-gates",6],["full-adder-nand",14],["full-adder-nor",14],
  ["full-adder-aon",16],["ripple-adder",4],
]);
let tables=0,loops=0,rows=0;
for (const {id,design:{width,height,luts}} of logicFixtures()) {
  const c=await createCircuit(width,height);
  c.replaceRect({x:0,y:0,w:width,h:height},BigUint64Array.from(luts));
  const ports=boundary(width,height);
  const pins=activePins(c,ports);
  const layout=await snapshot(c,ports,pins,new AbortController().signal);
  const g=new Analysis(width,height,layout.indices,layout.luts,layout.inputs,layout.outputs);
  try {
    assert.equal(g.affects_output(),sequential.has(id),id+" feedback");
    if (sequential.has(id)) {
      assert.notEqual(g.feedback(),undefined,id);
      assert.equal(g.delays().length,0,id);
      assert.equal(g.lut(),undefined,id);
      loops++;
      continue;
    }
    assert.equal(g.feedback(),undefined,id+" cycle");
    const delays=g.delays(), ticks=Math.max(...delays);
    assert.ok(ticks>=1 && ticks<=width*height*4,id);
    if (adders.has(id)) assert.equal(ticks,adders.get(id),id);
    assert.equal(delays.length,pins.outputs.length);
    const n=pins.inputs.length;
    const onePerSide=list=>new Set(list.map(i=>i%4)).size===list.length;
    const lut=g.lut();
    assert.equal(lut!==undefined,onePerSide([...layout.inputs])&&onePerSide([...layout.outputs]),id);
    if (width*height===1) assert.equal(lut,luts[0],id);
    for (let start=0;start<2**n;start+=16) {
      const bits=start.toString(2).padStart(n,"0");
      const inputs=columns(n,bits.slice(0,Math.max(0,n-4)));
      const outputs=g.evaluate(inputs);
      for (let k=0;k<Math.min(16,2**n);k++) {
        for (const [i,pin] of pins.inputs.entries()) {
          const {side,index}=ports[pin];
          const high=(start+k)>>(n-1-i)&1;
          assert.equal(inputs[i]>>k&1,high,id+" input order");
          c.setInput(side,index,!!high);
        }
        // Keep the preceding row's signals in flight. Every output must
        // agree from its own path bound through the last output + 1 tick.
        for (let t=1;t<=ticks+1;t++) {
          c.step();
          for (const [i,pin] of pins.outputs.entries()) if (t>=delays[i]) {
            const {side,index}=ports[pin];
            assert.equal(+c.getOutput(side,index),outputs[i]>>k&1,
              id+" row "+(start+k)+" "+side+index+" at tick "+t);
            if (lut!==undefined) {
              const input=layout.inputs.reduce((v,p,j)=>v|((inputs[j]>>k&1)<<(p%4)),0);
              assert.equal(Number(lut>>BigInt(4*input+layout.outputs[i]%4)&1n),outputs[i]>>k&1,id);
            }
          }
        }
        rows++;
      }
    }
    tables++;
  } finally {g.free(); c.dispose();}
}
assert.equal(loops,sequential.size);
assert.ok(tables>=25 && rows>=512);
console.log("Circuit analysis vs WAT:",tables,"tables,",rows,"rows,",loops,"feedback circuits");
