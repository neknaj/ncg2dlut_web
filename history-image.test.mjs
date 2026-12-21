import assert from "node:assert/strict";
import {isMainThread, parentPort, Worker, workerData} from "node:worker_threads";
import {createCircuit} from "./circuit.ts";
import {createBinary, historyBytes, maxBytes} from "./binary.ts";
import {sealHistory, validateHistory} from "./history-image.ts";

if (!isMainThread) {
  globalThis.self = {postMessage(data) { parentPort.postMessage(data); }};
  await import(workerData);
  parentPort.on("message",data => self.onmessage({data}));
} else {
  const codec = await createBinary();
  const width = 1024, height = 1024, last = width*height-1;
  const board = await createCircuit(width,height);
  const restore = await createCircuit(width,height);
  let service, requests = 0;
  globalThis.Worker = class extends Worker {
    constructor(url) {
      super(new URL(import.meta.url), {workerData:url.href});
      service = this;
      this.on("message",data => this.onmessage({data}));
      this.on("error",e => this.onerror({message:e.message,preventDefault(){}}));
    }
    postMessage(data) { requests++; super.postMessage(data); }
  };
  try {
    const lut = 0x80010203040506ffn;
    board.setLut(width,height,lut);
    const first = sealHistory(board.captureLayout(),width,height);
    board.setLut(1,1,1n);
    const second = sealHistory(board.captureLayout(),width,height);
    board.setLut(width,height,0n);
    const a = await first, b = await second;
    assert.equal(a.length,historyBytes);
    assert.equal(requests,2);
    const image = await validateHistory(a);
    assert.equal(image.width,width);
    assert.equal(image.height,height);
    assert.equal(image.luts[last],lut);
    assert.equal(image.luts[0],0n);
    assert.equal((await validateHistory(b)).luts[0],1n);
    restore.loadLayout(b);
    assert.equal(restore.occupied[0],1);
    assert.equal(restore.getLut(width,height),lut);
    assert.throws(() => restore.loadLayout(b.subarray(1)), RangeError);

    const corrupt = b.slice();
    corrupt[64] ^= 1;
    const invalid = validateHistory(corrupt);
    const controller = new AbortController();
    const stale = validateHistory(a,controller.signal);
    controller.abort();
    await assert.rejects(invalid,/CRC mismatch/);
    await assert.rejects(stale,{name:"AbortError"});
    assert.equal(requests,5);
    await assert.rejects(validateHistory(new Uint8Array(historyBytes+1)),RangeError);
    assert.equal(requests,5);
    const small = codec.encode({width:2,height:1,luts:[lut,0n]});
    const unaligned = new Uint8Array(small.length+1);
    unaligned.set(small,1);
    assert.deepEqual([...(await validateHistory(unaligned.subarray(1))).luts],[lut,0n]);
    assert.equal(requests,5);
    assert.equal((await validateHistory(a)).luts[last],lut);
    assert.equal(requests,6);
    // The fallback uses precisely the same on-disk representation.
    globalThis.Worker = undefined;
    assert.deepEqual(await sealHistory(restore.captureLayout(),width,height),b);
    assert.deepEqual(new Uint8Array(await (await restore.file()).arrayBuffer()),b);
    const tooWide = new Uint8Array(maxBytes);
    await assert.rejects(sealHistory(tooWide,16384,1),/8192/);
  } finally {
    board.dispose();
    restore.dispose();
    await service?.terminate();
  }
}
