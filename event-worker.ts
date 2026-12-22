import {loadEvents, simulate, type Command, type Events, type Reply} from "./event-frame.ts";
import {chunkSize} from "./file-image.ts";
import {scatterLuts} from "./layout-transfer.ts";

let engine: Events;

function send(data: Reply, transfer: Transferable[] = []) {
  self.postMessage(data,{transfer});
}

async function initialize({width,height,base,entries}: NonNullable<Command["init"]>) {
  const Factory=await loadEvents(true,base);
  const size=width*height;
  if (entries) {
    if (Factory.fromSparse) return Factory.fromSparse(width,height,entries);
    const luts=new BigUint64Array(size);
    scatterLuts(new Uint8Array(luts.buffer),entries);
    return new Factory(width,height,luts);
  }

  // Stream directly into the Rust allocation. Older modules that only
  // implement the constructor still need a complete JS array.
  const input=Factory.beginLuts?.(width,height);
  const flat=input ? undefined : new BigUint64Array(size);
  const bytes=size*8;
  let chunk=new Uint8Array(Math.min(chunkSize,bytes));
  try {
    for (let offset=0;offset<bytes;offset+=chunk.length) {
      chunk=await new Promise<Uint8Array<ArrayBuffer>>(resolve=>{
        self.onmessage=event=>resolve(event.data);
        send({offset,chunk},[chunk.buffer]);
      });
      // Only the prefix of the last reused buffer contains fresh LUTs.
      const length=Math.min(chunk.length,bytes-offset)/8;
      const cells=new BigUint64Array(chunk.buffer,chunk.byteOffset,length);
      if (input) input.append(cells);
      else flat!.set(cells,offset/8);
    }
  } catch(error) {
    input?.free();
    throw error;
  } finally {
    self.onmessage=run;
  }
  return input ? input.finish() : new Factory(width,height,flat!);
}

async function run({data}:MessageEvent<Command>) {
  try {
    if (data.init) engine=await initialize(data.init);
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
