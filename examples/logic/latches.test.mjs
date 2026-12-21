import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {createCircuit} from "../../circuit.ts";
import {latchExamples} from "./latches.ts";
import {singleGates} from "./gates.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
const directions={U:"up",R:"right",D:"down",L:"left"};
const truth={
  not:([a])=>!a, and:([a,b])=>a&&b, or:([a,b])=>a||b, xor:([a,b])=>a!==b,
  nand:([a,b])=>!(a&&b), nor:([a,b])=>!(a||b), xnor:([a,b])=>a===b,
};
const transition={
  "sr-latch":({S,R},q)=>S||(!R&&q),
  "gated-sr-latch":({S,R,EN},q)=>EN ? S||(!R&&q) : q,
  "d-latch":({D,EN},q)=>EN ? D : q,
  "jk-latch":({J,K,EN},q)=>EN ? (q ? !K : J) : q,
  "t-latch":({T,EN},q)=>T&&EN ? !q : q,
};
for (const factory of [undefined,EventCircuit]) {
  for (const {id,design,pins,signals} of [...singleGates(),...latchExamples()]) {
    const circuit=await createCircuit(design.width,design.height,factory);
    try {
      design.luts.forEach((lut,i)=>circuit.setLut(i+1,1,lut));
      const names=signals.slice(0,-1);
      const drive=values=>names.forEach((_,i)=>circuit.setInput(directions[pins[i][1]],1,values[i]));
      const q=()=>circuit.getOutput("right",1);
      if (Object.hasOwn(truth,id)) {
        for (let word=0;word<1<<names.length;word++) {
          const values=names.map((_,i)=>!!(word&(1<<i)));
          drive(values);
          circuit.step();
          assert.equal(q(),truth[id](values),id);
        }
        continue;
      }
      // Write the same value in both phases. Test release and sustained
      // enable independently, including JK and T toggling every two ticks.
      for (const initial of [false,true]) for (let word=0;word<1<<names.length;word++) {
        circuit.reset();
        assert.equal(q(),false);
        if (initial) {
          drive(names.map(name=>name!=="R" && name!=="K"));
          circuit.stepN(2);
        }
        let expected=initial;
        const values=names.map((_,i)=>!!(word&(1<<i)));
        for (let pair=0;pair<5;pair++) {
          const inputs=pair<3 ? values : names.map(()=>false);
          drive(inputs);
          circuit.step();
          assert.equal(q(),expected,id+" first phase");
          expected=transition[id](Object.fromEntries(names.map((name,i)=>[name,inputs[i]])),expected);
          circuit.step();
          assert.equal(q(),expected,id+" second phase");
        }
      }
    } finally { circuit.dispose(); }
  }
}
