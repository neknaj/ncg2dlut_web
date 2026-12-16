import { createCircuit, type Circuit } from "./circuit.ts";

const circuit: Circuit = await createCircuit(2, 1);
for (const x of [1, 2]) circuit.setLut(x, 1, 0x2222222200000000n);

const observed: boolean[] = [];
for (let tick = 0; tick <= 3; tick++) {
  observed.push(circuit.getOutput("right", 1));
  circuit.setInput("left", 1, tick === 0);
  circuit.step();
}
if (observed.join() !== "false,false,true,false") {
  throw new Error("Unexpected pulse trace: " + observed.join());
}
