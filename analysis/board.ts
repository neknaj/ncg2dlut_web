import type {Circuit} from "../circuit.ts";
import {yieldTask} from "../background.ts";
import {connectedSignals,portCell,type Port} from "../ports.ts";

export type Layout = {
  width:number; height:number;
  indices:Uint32Array; luts:BigUint64Array;
  inputs:Uint32Array; outputs:Uint32Array;
};
export type Result = {
  feedback?:number; affectsOutput:boolean; delays:Uint32Array; lut?:bigint;
};
export type Reply = Result | Uint16Array | {error:string};

// A boundary edge is identified by a cell and direction. Keep the signal
// order from the logic analyzer, including two-way and corner pins.
export function activePins(circuit:Circuit, ports:readonly Port[]) {
  const active=connectedSignals(circuit,ports);
  active.sync();
  const inputs:number[]=[], outputs:number[]=[];
  for (const slot of active.slots) (slot%2 ? outputs : inputs).push(slot>>1);
  return {inputs,outputs};
}

const limit=1_048_576;

export async function snapshot(circuit:Circuit,ports:readonly Port[],pins:ReturnType<typeof activePins>,
    signal:AbortSignal):Promise<Layout> {
  const {width,height,occupied,occupiedSites,layoutRevision}=circuit;
  function pin(index:number) {
    const port=ports[index];
    const {x,y,dir}=portCell(circuit,port.side,port.index);
    return ((y-1)*width+x-1)*4+dir;
  }
  const inputs=Uint32Array.from(pins.inputs,pin);
  const outputs=Uint32Array.from(pins.outputs,pin);
  let start=performance.now();
  async function resume() {
    await yieldTask();
    signal.throwIfAborted();
    if (layoutRevision!==circuit.layoutRevision) throw new Error("回路が変更された。もう一度「回路解析」を開くと、変更後の回路を解析できる。");
    start=performance.now();
  }
  let indices:Uint32Array;
  if (occupiedSites) indices=Uint32Array.from(occupiedSites).sort();
  else {
    const found=new Uint32Array(Math.min(occupied.length,limit));
    let count=0;
    for (let i=0;i<occupied.length;i+=65536) {
      const part=occupied.subarray(i,i+65536);
      for (let j=part.indexOf(1);j>=0;j=part.indexOf(1,j+1)) {
        if (count===limit) throw new Error("解析できるのは、空セルを除いて 1,048,576 セルまで。");
        found[count++]=i+j;
      }
      if (performance.now()-start>3) await resume();
    }
    indices=found.subarray(0,count);
  }
  const luts=new BigUint64Array(indices.length);
  for (let i=0;i<indices.length;i++) {
    const pos=indices[i];
    luts[i]=circuit.getLut(pos%width+1,Math.floor(pos/width)+1);
    if ((i&4095)===4095 && performance.now()-start>3) await resume();
  }
  return {width,height,indices,luts,inputs,outputs};
}

// Most significant input first. Vary the last four pins on each page.
export function columns(count:number,prefix:string) {
  const values=new Uint16Array(count);
  const patterns=[0xaaaa,0xcccc,0xf0f0,0xff00];
  for (let i=0;i<count;i++) {
    values[i]=i<prefix.length ? prefix[i]==="1" ? 65535 : 0 : patterns[count-i-1];
  }
  return values;
}
