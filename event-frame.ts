import type {SparseLayout} from "./layout-transfer.ts";

export interface Events {
  setInput(side: number, index: number, high: boolean): void;
  stepN(count: number): void;
  stepSamples?(count: number, points: Uint16Array): Uint8Array;
  getState(x: number, y: number): number;
  getStates?(points: Uint16Array): Uint8Array;
  snapshot(): Uint8Array;
  paddedSnapshot?(target?:Uint8Array): Uint8Array | undefined;
  activeRows?(): Uint8Array | undefined;
  takeChanges?(): Uint32Array | undefined;
  repeatsAfterTwo?(): boolean;
  free(): void;
}
export type EventFactory = {
  new(w: number,h: number,luts: BigUint64Array): Events;
  fromSparse?(w:number,h:number,entries:SparseLayout): Events;
  beginLuts?(w:number,h:number):{
    append(cells:BigUint64Array):void;
    finish():Events;
    free():void;
  };
};

async function loadEngine(dir:string, base:string): Promise<EventFactory> {
  const url = new URL("./"+dir+"/events.js", base);
  const module = await import(/* @vite-ignore */ url.href);
  await module.default();
  return module.EventCircuit;
}

export function loadEvents(extended = false, base = location.href): Promise<EventFactory> {
  // Both current builds support synchronous sampling. The npm 0.1.0
  // engine remains a fallback for small boards within its coordinate range.
  const current=loadEngine("rs-simd",base).catch(()=>loadEngine("rs-large",base));
  return extended ? current : current.catch(()=>loadEngine("rs",base));
}

export type Command = {
  limit: number;
  budget: number;
  // true replays every cell transition. Paired (x,y) coordinates sample
  // just the analyzer's sources while coalescing the board updates.
  observe: boolean | Uint16Array;
  inputs: [number, number, boolean][];
  // A retired frame, never the board that the UI is still displaying.
  spare?: Uint8Array;
  // The UI still holds both phases of a verified two-tick cycle.
  hasAlternate?: boolean;
  init?: {width: number; height: number; base: string; entries?: SparseLayout};
};

export type Frame = {
  ticks: number;
  changes: Uint32Array;
  // Exclusive end of each observed tick in changes, including quiet ticks.
  ends?: Uint32Array;
  // A dense last tick replaces the board. A padded snapshot includes
  // the input edges and is already in the renderer's memory layout.
  snapshot?: Uint8Array;
  padded?: boolean;
  // The board already alternated at the start of this batch.
  paired?: boolean;
  // Interior row y is LOW when activeRows[y-1] is zero.
  activeRows?: Uint8Array;
  // Tick-major states for the observed cells before the final tick.
  samples?: Uint8Array;
};

export type Reply = Frame | {error: string} | {offset: number; chunk: Uint8Array<ArrayBuffer>};

// Keep the simulator in Wasm. Bound the amount of work replayed on the UI
// thread; a frame may end early but can never end in the middle of a tick.
export function simulate(engine: Events, command: Command, now=()=>performance.now()): Frame {
  for (const [side,index,high] of command.inputs) engine.setInput(side,index,high);
  const points = command.observe instanceof Uint16Array ? command.observe : undefined;
  const stride = points ? points.length / 2 : 0;
  const window = stride ? Math.max(1,Math.floor(65536/stride)) : 2048;
  const max = command.observe ? Math.min(command.limit,2048,window) : command.limit;
  const ends = command.observe === true ? new Uint32Array(max) : undefined;
  // Check before stepping. The batch that discovers a cycle may still
  // include a nonperiodic prefix. A full transition observer needs every
  // intermediate board even when the final board repeats.
  const paired = !ends && engine.repeatsAfterTwo?.();
  let samples: Uint8Array | undefined;
  const parts: Uint32Array[] = [];
  let snapshot: Uint8Array | undefined;
  let padded=false;
  let ticks=0, n=0;
  function collect() {
    const part=engine.takeChanges?.();
    if (!part) {
      // Consume the dirty set even when both endpoints are already known.
      if (paired && (ticks%2===0 || command.hasAlternate)) return;
      snapshot=engine.paddedSnapshot?.(command.spare);
      padded=!!snapshot;
      snapshot ??= engine.snapshot();
    }
    else if (part.length) { parts.push(part); n+=part.length; }
  }
  const start=now();
  let block=1, sampled=0;
  do {
    // A single step leaves its outputs on the board until the next step.
    // A sampled block already includes its last row.
    if (ticks>sampled && points) {
      samples ??= new Uint8Array(stride * max);
      let offset=(ticks-1)*stride;
      // Avoid one Wasm call per cell on wide traces. For just a few
      // probes, individual reads avoid allocating a temporary array.
      if (stride>=8 && engine.getStates) samples.set(engine.getStates(points),offset);
      else for (let i=0;i<points.length;i+=2)
        samples[offset++]=engine.getState(points[i],points[i+1]);
    }
    if (block>1 && points && stride && engine.stepSamples) {
      // The preceding single tick allocated the matrix. The last row
      // in a block may be the final tick and is omitted from the reply.
      samples!.set(engine.stepSamples(block,points),ticks*stride);
      sampled=ticks+block;
    } else engine.stepN(block);
    if (ends) {
      collect();
      ends[ticks]=n;
    }
    ticks+=block;
    if (ticks>=max || n>=65536 || snapshot) break;
    const elapsed=now()-start;
    if (elapsed>=command.budget) break;
    // Keep the first four ticks separate. Dense boards can consume the
    // entire budget in one tick. Only group cheap ticks and limit the
    // predicted interval between time checks to half a millisecond.
    if (!ends && ticks>=4 && (!stride || engine.stepSamples)) {
      const ms=Math.min(0.5,command.budget-elapsed);
      const estimate=elapsed>0 ? Math.floor(ms*ticks/elapsed) : ticks;
      block=Math.min(64,ticks,max-ticks,Math.max(1,estimate));
    }
  } while (true);
  if (!ends) collect();
  const changes=parts.length===1 ? parts[0] : new Uint32Array(n);
  if (parts.length>1) {
    let offset=0;
    for (const part of parts) { changes.set(part,offset); offset+=part.length; }
  }
  // A full snapshot can cover tens of millions of cells. Check for
  // empty rows here, without making the UI scan those cells again.
  const activeRows = padded && snapshot && snapshot.length > 4_194_304
    ? engine.activeRows?.() : undefined;
  return {ticks,changes,ends:ends?.subarray(0,ticks),snapshot,padded,activeRows,paired,
    samples:samples?.subarray(0,(ticks-1)*stride)};
}
