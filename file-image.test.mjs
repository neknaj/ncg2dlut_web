import assert from "node:assert/strict";
import {Worker, isMainThread, parentPort, workerData} from "node:worker_threads";
import {createCircuit} from "./circuit.ts";
import {chunkSize} from "./file-image.ts";

// Exercise the browser worker module with real structured cloning and
// transfer lists. Only the event delivery API differs in Node.
if (!isMainThread) {
  globalThis.self = {
    postMessage(data,{transfer}) { parentPort.postMessage(data,transfer); },
  };
  await import(workerData);
  parentPort.on("message",data => self.onmessage({data}));
} else {
  const previous = globalThis.Worker;
  const width=2049, height=1025;
  const board=await createCircuit(width,height);
  const copy=await createCircuit(width,height);
  const swapped=await createCircuit(height,width);
  try {
    // Both the LUT table and the occupancy index end in partial chunks.
    for (let i=chunkSize/8; i<width*height; i+=chunkSize/8) {
      for (const p of [i-1,i]) board.setLut(p%width+1,Math.floor(p/width)+1,BigInt(p));
    }
    board.setLut(width,height,0xffffffffffffffffn);
    const source=await board.file();
    const counts={load:0,index:0,save:0};
    let edit=false;
    globalThis.Worker=class extends Worker {
      constructor(url) {
        super(new URL(import.meta.url),{workerData:url.href});
        this.on("message",data=>{
          if (data.chunk) {
            assert(data.chunk.byteLength<=chunkSize);
            counts[data.kind]++;
          }
          if (edit && data.kind==="save" && data.offset===chunkSize) {
            edit=false;
            copy.setLut(1,1,1n);
          }
          this.onmessage({data});
        });
      }
    };

    const corrupt=new Blob([source.slice(0,-1),Uint8Array.of(0)]);
    await assert.rejects(copy.loadFile(corrupt),/CRC mismatch/);
    await assert.rejects(swapped.loadFile(source),/Invalid dimensions/);
    assert.equal(copy.layoutRevision,0);
    assert.equal(counts.load,0);
    await copy.loadFile(source);
    assert.equal(copy.layoutRevision,1);
    assert.deepEqual(copy.occupied,board.occupied);
    const saved=await copy.file();
    assert.equal(saved.type,"application/octet-stream");
    assert(Buffer.from(await source.arrayBuffer()).equals(Buffer.from(await saved.arrayBuffer())));
    assert.deepEqual(counts,{load:9,index:2,save:9});

    edit=true;
    await assert.rejects(copy.file(),/保存中に回路が変更/);
    assert.equal(edit,false);
    const edited=await copy.file();
    const obsolete=await createCircuit(width,height);
    const pending=obsolete.loadFile(source);
    obsolete.dispose();
    await assert.rejects(pending,{name:"AbortError"});
    globalThis.Worker=undefined;
    await board.loadFile(edited);
    assert.equal(board.getLut(1,1),1n);
    assert.equal(board.getLut(width,height),0xffffffffffffffffn);
  } finally {
    if (previous===undefined) delete globalThis.Worker;
    else globalThis.Worker=previous;
    board.dispose();
    copy.dispose();
    swapped.dispose();
  }
}
