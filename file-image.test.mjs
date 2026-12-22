import assert from "node:assert/strict";
import {Worker, isMainThread, parentPort, workerData} from "node:worker_threads";
import {createCircuit} from "./circuit.ts";
import {chunkSize,readImage} from "./file-image.ts";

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
    // A stream chunk can cross both the 64-byte header and a LUT. Check
    // the length even with an intact previous image in the target memory.
    {
      const memory=new WebAssembly.Memory({initial:Math.ceil(source.size/65536)});
      const bytes=new Uint8Array(await source.arrayBuffer());
      const input=(...chunks)=>new ReadableStream({
        start(controller) {
          for (const part of chunks) controller.enqueue(part);
          controller.close();
        }
      });
      const load=async stream=>{
        try { await readImage(memory,{size:source.size,stream:()=>stream},width,height); }
        finally { assert.equal(stream.locked,false); }
      };
      await load(input(bytes.subarray(0,3),bytes.subarray(3,67),bytes.subarray(67)));
      assert.deepEqual(new Uint8Array(memory.buffer,0,source.size),bytes);
      await assert.rejects(load(input(bytes.subarray(0,-1))),/Invalid file size/);
      await assert.rejects(load(input(bytes,Uint8Array.of(0))),/Invalid file size/);
      await assert.rejects(load(new ReadableStream({
        start(controller) { controller.error(new Error("read failed")); }
      })),/read failed/);
    }
    const counts={load:0,index:0,save:0};
    const sent=[], received=[];
    let edit, replace;
    globalThis.Worker=class extends Worker {
      postMessage(job,transfer) {
        if (job.entries) sent.push(job.entries.byteLength);
        return super.postMessage(job,transfer);
      }
      constructor(url) {
        super(new URL(import.meta.url),{workerData:url.href});
        this.on("message",data=>{
          if (data.chunk) {
            assert(data.chunk.byteLength<=chunkSize);
            counts[data.kind]++;
          }
          if (data.entries) {
            received.push(data.entries.byteLength);
            if (replace) {
              replace.setLut(1,1,1n);
              replace=undefined;
            }
          }
          if (edit && ((data.kind==="save" && data.offset===chunkSize) || data.file)) {
            edit.setLut(1,1,1n);
            edit=undefined;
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
    assert.equal(copy.occupiedCount,board.occupiedSites.size);
    assert.deepEqual(copy.occupiedSites,board.occupiedSites);
    assert.equal(copy.occupiedSites.has(width*height-1),true);
    assert.equal(await copy.wouldClip(width-1,height),true);
    const larger=await createCircuit(width+1,height+1);
    await larger.resizeFrom(copy);
    const corner=(height-1)*(width+1)+width-1;
    assert.equal(larger.occupiedSites.size,copy.occupiedSites.size);
    assert.equal(larger.occupiedSites.has(corner),true);
    assert.equal(larger.getLut(width,height),0xffffffffffffffffn);
    assert.equal(larger.occupied[corner],1);
    assert.equal(await larger.wouldClip(width,height),false);
    larger.setLut(width,height,0n);
    assert.equal(larger.occupiedSites.has(corner),false);
    for (let i=0;i<9000;i++) larger.setLut(i%width+1,Math.floor(i/width)+1,3n);
    assert.equal(larger.occupiedSites,undefined);
    assert.equal(await larger.wouldClip(width-1,height),true);
    larger.dispose();
    const saved=await copy.file();
    assert.equal(saved.type,"application/octet-stream");
    assert(Buffer.from(await source.arrayBuffer()).equals(Buffer.from(await saved.arrayBuffer())));
    assert.deepEqual(counts,{load:0,index:0,save:0});
    assert.deepEqual(sent,[board.occupiedSites.size*12]);
    assert.deepEqual(received,sent);

    // Empty layouts, a single high bit in the last cell, and both sides
    // of the sparse transfer limit. Reusing a board must clear stale LUTs.
    {
      const a=await createCircuit(width,height), b=await createCircuit(width,height);
      try {
        for (const n of [0,1,8192]) {
          if (n===1) a.setLut(width,height,0x8000000000000000n);
          if (n===8192) for(let i=1;i<n;i++)
            a.setLut(i%width+1,Math.floor(i/width)+1,0xabcdef1234567890n+BigInt(i));
          const image=await a.file();
          const dest=await createCircuit(width,height);
          try {
            await dest.loadFile(image);
            assert.equal(dest.occupiedCount,n);
            assert.equal(received.at(-1),n*12);
            assert.equal(sent.at(-1),n*12);
            assert.deepEqual(dest.occupiedSites,a.occupiedSites);
            assert.deepEqual(dest.occupied,a.occupied);
            assert.deepEqual(dest.captureLayout().subarray(64),a.captureLayout().subarray(64));
          } finally { dest.dispose(); }
        }
        a.setLut(2,5,1n);
        assert.equal(a.occupiedSites,undefined);
        await b.loadFile(await a.file());
        assert.equal(b.occupiedCount,8193);
        assert.equal(b.occupiedSites,undefined);
        assert.deepEqual(counts,{load:9,index:2,save:9});
        assert.deepEqual(b.occupied,a.occupied);
        edit=b;
        await assert.rejects(b.file(),/保存中に回路が変更/);
        assert.equal(edit,undefined);
        await b.loadFile(source);
        assert.equal(b.getLut(1,1),0n);
        assert.equal(b.getLut(2,5),0n);
        assert.deepEqual(b.occupied,board.occupied);
        assert.deepEqual(b.occupiedSites,board.occupiedSites);
        // A full layout ending in a partial LUT chunk needs no index transfer.
        const oldChunks=counts.index;
        a.loadLayout(new Uint8Array(width*height*8+64).fill(255,64));
        await b.loadFile(await a.file());
        assert.equal(counts.index,oldChunks);
        assert.equal(b.occupiedSites,undefined);
        assert.equal(b.occupiedCount,width*height);
        assert.equal(b.getLut(width,height),0xffffffffffffffffn);
        assert.ok(b.occupied.every(v=>v===1));
        replace=await createCircuit(width,height);
        const interrupted=replace;
        try {
          await assert.rejects(interrupted.loadFile(source),/読み込み中に回路が変更/);
          assert.equal(interrupted.getLut(1,1),1n);
          assert.equal(interrupted.getLut(width,height),0n);
        } finally { interrupted.dispose(); }
      } finally { a.dispose(); b.dispose(); }
    }

    // The exact count can shortcut the initial overview. A later edit
    // must never use the count for a previous layout.
    const full=await createCircuit(512,512), imported=await createCircuit(512,512);
    try {
      const cells=512*512;
      const indexedBefore = counts.index;
      full.loadLayout(new Uint8Array(cells*8+64).fill(1,64));
      assert.equal(full.occupiedCount,cells);
      await imported.loadFile(await full.file());
      assert.equal(imported.occupiedCount,cells);
      assert.equal(counts.index,indexedBefore);
      assert.ok(imported.occupied.every(v=>v===1));
      imported.setLut(1,1,0n);
      assert.equal(imported.occupiedCount,undefined);
      assert.equal(imported.occupied[0],0);
    } finally { full.dispose(); imported.dispose(); }

    edit=copy;
    await assert.rejects(copy.file(),/保存中に回路が変更/);
    assert.equal(edit,undefined);
    const edited=await copy.file();
    const obsolete=await createCircuit(width,height);
    const pending=obsolete.loadFile(source);
    obsolete.dispose();
    await assert.rejects(pending,{name:"AbortError"});
    globalThis.Worker=undefined;
    await board.loadFile(edited);
    assert.equal(board.getLut(1,1),1n);
    assert.equal(board.getLut(width,height),0xffffffffffffffffn);

    const sourceBoard=await createCircuit(17,40);
    sourceBoard.setLut(1,1,0x8000000000000000n);
    sourceBoard.setLut(4,1,1n);
    sourceBoard.setLut(12,25,0x0123456789abcdefn);
    sourceBoard.step();
    // The source is too small for a sparse index. Expanding it should
    // still let the large destination project just these three sites.
    const expanded=await createCircuit(1025,1025);
    await expanded.resizeFrom(sourceBoard);
    assert.deepEqual(expanded.occupiedSites,new Set([0,3,24*1025+11]));
    assert.equal(expanded.getLut(12,25),0x0123456789abcdefn);
    expanded.dispose();
    for (const [w,h,loss] of [[17,40,false],[19,48,false],[12,25,false],
        [11,40,true],[17,24,true],[16,39,false],[1,1,true],[20,10,true]]) {
      assert.equal(await sourceBoard.wouldClip(w,h),loss);
      const resized=await createCircuit(w,h);
      await resized.resizeFrom(sourceBoard);
      assert.equal(resized.states.some(Boolean),false);
      for (let y=1;y<=h;y++) for (let x=1;x<=w;x++) {
        const value=x<=17 && y<=40 ? sourceBoard.getLut(x,y) : 0n;
        assert.equal(resized.getLut(x,y),value);
        assert.equal(resized.occupied[(y-1)*w+x-1],Number(value!==0n));
      }
      await assert.rejects(resized.resizeFrom(sourceBoard),/new circuit/);
      resized.dispose();
    }
    // Force a task boundary between row groups without depending on timing.
    const clock=globalThis.performance;
    let ms=0;
    const abandoned=await createCircuit(19,40);
    const superseded=await createCircuit(17,40);
    try {
      globalThis.performance={now:()=>ms+=4};
      const resizing=abandoned.resizeFrom(sourceBoard);
      sourceBoard.setLut(1,1,2n);
      await assert.rejects(resizing,/サイズ変更/);
      assert.equal(abandoned.layoutRevision,0);
      const replaced=superseded.resizeFrom(sourceBoard);
      superseded.dispose();
      await assert.rejects(replaced,{name:"AbortError"});
      const checking=sourceBoard.wouldClip(16,40);
      sourceBoard.setLut(17,1,1n);
      await assert.rejects(checking,/サイズ変更/);
      assert.equal(await sourceBoard.wouldClip(16,40),true);
    } finally {
      globalThis.performance=clock;
      sourceBoard.dispose();
      superseded.dispose();
      abandoned.dispose();
    }
  } finally {
    if (previous===undefined) delete globalThis.Worker;
    else globalThis.Worker=previous;
    board.dispose();
    copy.dispose();
    swapped.dispose();
  }
}
