import {loadEvents, simulate, type Command, type Events, type Reply} from "./event-frame.ts";
import {chunkSize} from "./file-image.ts";
import {scatterLuts, type SparseLayout} from "./layout-transfer.ts";

let engine: Events;

function send(data: Reply, transfer: Transferable[] = []) {
  self.postMessage(data,{transfer});
}

// Copy LUTs once, using a single transferable scratch buffer. The Wasm
// memory containing the editable circuit remains on the main thread.
async function receive(size:number, entries?:SparseLayout) {
  const luts = new BigUint64Array(size);
  const bytes = new Uint8Array(luts.buffer);
  if (entries) {
    scatterLuts(bytes,entries);
    return luts;
  }
  let chunk = new Uint8Array(Math.min(chunkSize,bytes.length));
  for (let offset=0;offset<bytes.length;offset+=chunk.length) {
    chunk = await new Promise<Uint8Array<ArrayBuffer>>(resolve=>{
      self.onmessage = event=>resolve(event.data);
      send({offset,chunk},[chunk.buffer]);
    });
    bytes.set(chunk.subarray(0,bytes.length-offset),offset);
  }
  self.onmessage = run;
  return luts;
}

async function run({data}:MessageEvent<Command>) {
  try {
    if (data.init) {
      const {width,height,base} = data.init;
      const Factory = await loadEvents(true,base);
      engine = new Factory(width,height,await receive(width*height,data.init.entries));
    }
    const frame=simulate(engine,data);
    const transfer: Transferable[]=[frame.changes.buffer];
    if (frame.ends) transfer.push(frame.ends.buffer);
    if (frame.snapshot) transfer.push(frame.snapshot.buffer);
    if (frame.activeRows) transfer.push(frame.activeRows.buffer);
    if (frame.samples) transfer.push(frame.samples.buffer);
    send(frame,transfer);
  } catch (error) {
    send({error:error instanceof Error ? error.message : String(error)});
  }
}
self.onmessage=run;
self.onmessageerror=()=>send({error:"実行データの転送に失敗しました。"});
