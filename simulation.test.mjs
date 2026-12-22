import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Worker, isMainThread, parentPort, workerData} from "node:worker_threads";
import {createCircuit} from "./circuit.ts";
import {loadEvents, simulate} from "./event-frame.ts";
import {chunkSize} from "./file-image.ts";
import {createTools} from "./selection.ts";
import {transformSession} from "./selection-task.ts";

// Run the production worker and Wasm modules. Node supplies the file fetch
// and the message delivery API. ArrayBuffers really change ownership.
if (!isMainThread) {
  globalThis.self={postMessage(data,{transfer}) { parentPort.postMessage(data,transfer); }};
  globalThis.fetch=async url=>new Response(await readFile(url),{headers:{"Content-Type":"application/wasm"}});
  await import(workerData);
  parentPort.on("message",data=>self.onmessage({data}));
} else {
  globalThis.location=new URL("./public/index.html",import.meta.url);
  {
    // Older browsers can reject SIMD while the portable module remains
    // usable. Run the same tick through both large-board artifacts.
    const fetch=globalThis.fetch, paths=[];
    let simd=false;
    globalThis.fetch=async url=>{
      const dir=new URL(url).pathname.split("/").at(-2);
      paths.push(dir);
      if (dir==="rs-simd" && !simd) throw new WebAssembly.CompileError("unsupported SIMD");
      return new Response(await readFile(url),{headers:{"Content-Type":"application/wasm"}});
    };
    try {
      for (simd of [false,true]) {
        const Engine=await loadEvents(true);
        await checkSampled(Engine);
        const grid=new Engine(257,256,new BigUint64Array(257*256).fill(0xffffffffffffffffn));
        grid.stepN(2);
        assert.equal(grid.getState(257,256),15);
        grid.free();
        // A local engine writes into an existing WAT buffer. The full
        // board includes held inputs at both ends of the row.
        const local=await createCircuit(257,256,Engine);
        const wat=await createCircuit(257,256);
        const design=new BigUint64Array(257*256).fill(0x5555555555555555n);
        for (const b of [local,wat]) {
          loadTables(b,design);
          b.setInput("left",256,true);
          b.setInput("right",1,true);
        }
        const heap=local.states.buffer;
        for (const n of [1,2,1]) {
          local.stepN(n);
          wat.stepN(n);
          assert.equal(local.states.buffer,heap);
          assert.deepEqual(local.states,wat.states);
        }
        local.selectWat();
        local.stepN(2);
        wat.stepN(2);
        assert.deepEqual(local.states,wat.states);
        local.dispose();
        wat.dispose();
      }
      assert.deepEqual(paths,["rs-simd","rs-large","rs-simd"]);
    } finally {
      globalThis.fetch=fetch;
    }
  }
  globalThis.Worker=class extends Worker {
    closed=false;
    constructor(url) {
      super(new URL(import.meta.url),{workerData:url.href});
      // Node can deliver an already queued reply during asynchronous
      // termination. The browser discards it when the session closes.
      this.on("message",data=>{if (!this.closed) this.onmessage({data});});
      this.on("error",error=>{if (!this.closed) this.onerror({message:error.message,preventDefault(){}});});
    }
    terminate() {
      this.closed=true;
      return super.terminate();
    }
  };
  const Rust=class { constructor() { throw new Error("Expected a background engine"); } };
  // The transform worker has its own edit memory. A rotation must not
  // mutate the undo image or the clipboard owned by the main thread.
  {
    const tools=await createTools();
    const session=transformSession();
    const width=513, height=301;
    const luts=BigUint64Array.from({length:width*height},(_,i)=>BigInt(i)*0x123456789abcn);
    const design={width,height,luts};
    const rect={x:11,y:17,w:267,h:139};
    const before=luts.slice();
    tools.perform(design,rect,"copy");
    try {
      for (const op of ["rotate90","rotate270","flipX","flipY"]) {
        const result=await session.run({design,rect,op});
        assert.deepEqual(result,tools.perform(design,rect,op));
        assert.deepEqual(luts,before);
        assert.deepEqual(tools.clipboard(),{w:267,h:139});
      }
      const pending=session.run({design,rect,op:"rotate90"});
      session.close();
      assert.equal(await pending,undefined);
      assert.equal(await session.run({design,rect,op:"flipY"}),undefined);
    } finally { session.close(); }
  }
  function loadTables(board,luts) {
    const image=board.captureLayout();
    image.set(new Uint8Array(luts.buffer),64);
    board.loadLayout(image);
  }
  async function checkSampled(Engine) {
    for (const [width,height] of [[1,1],[64,2],[129,17]]) {
      const local=await createCircuit(width,height,Engine);
      const wat=await createCircuit(width,height);
      const points=Uint16Array.of(1,1,width,1,1,height,width,height);
      const luts=BigUint64Array.from({length:width*height},(_,i)=>
        height===2 ? 0x2222222200000000n :
        height===1 ? 0xfedcba9876543210n :
        i%2 ? 0x00000000ffffffffn : 0x00ff00ff00ff00ffn);
      try {
        for (const board of [wat,local]) {
          loadTables(board,luts);
          board.step();
        }
        assert(local.canSample && !wat.canSample);
        const reader=local.outputReader("right",1);
        for (const n of [1,2,64,511,512,513]) {
          for (const board of [wat,local]) board.setInput("left",1,!!(n&1));
          const values=local.stepSamples(n,points);
          for (let k=0;k<n;k++) {
            wat.step();
            for (let j=0;j<points.length;j+=2)
              assert.equal(values[k*4+j/2],wat.getState(points[j],points[j+1]));
          }
          assert.equal(reader(),Number(wat.getOutput("right",1)));
          assert.deepEqual(local.states,wat.states);
        }
        local.selectWat();
        assert(!local.canSample);
        local.step();
        wat.step();
        assert.deepEqual(local.states,wat.states);
      } finally {local.dispose();wat.dispose();}
    }
  }
  for (const dense of [false,true]) {
    const width=1026,height=257;
    const expected=await createCircuit(width,height);
    const actual=await createCircuit(width,height,Rust);
    const luts=new BigUint64Array(width*height);
    for (let j=0;j<height;j+=dense?1:31) {
      for (let i=j*width;i<(j+1)*width;i+=dense?2:64) {
        luts[i]=0x00ff00ff00ff00ffn;
        luts[i+1]=0x00000000ffffffffn;
      }
    }
    for (const i of [3,width-1,width*height-2,width*height-1]) luts[i]=0xfedcba9876543210n;
    const borders=[["up",4],["down",width-1],["left",1],["right",height]];
    const readers=board=>[...borders.map(([s,i])=>board.outputReader(s,i)),
      board.cellReaders(1,1,"down").output, board.cellReaders(width,height,"up").input];
    const a=readers(actual), b=readers(expected);
    let sampled=0;
    function observe() {
      sampled++;
      expected.step();
      assert.deepEqual(a.map(f=>f()),b.map(f=>f()),"observations at tick "+sampled);
    }
    function drive(word) {
      for (const board of [actual,expected])
        borders.forEach(([s,n],i)=>board.setInput(s,n,!!(word & 1<<i)));
    }
    try {
      for (const board of [actual,expected]) loadTables(board,luts);
      assert.equal(await actual.stepFrame(0,1),0);
      await assert.rejects(actual.stepFrame(-1,1),RangeError);
      drive(5);
      const pending=actual.stepFrame(17,1000,observe);
      actual.setInput("down",width-1,true);
      assert.equal(actual.inputReader("down",width-1)(),0);
      const done=await pending;
      assert.equal(done,sampled);
      assert.equal(done,dense ? 1 : 17);
      expected.setInput("down",width-1,true);
      assert.equal(actual.inputReader("down",width-1)(),1);
      assert.deepEqual(actual.states,expected.states);
      assert.equal(actual.changes===undefined,dense);
      for (const value of [1,2,4,8,15,0]) {
        drive(value);
        const before=sampled;
        const count=await actual.stepFrame(13,1000,observe);
        assert.equal(count,sampled-before);
        assert.deepEqual(actual.states,expected.states);
      }
      // Unobserved batches can coalesce intermediate transitions.
      const n=await actual.stepFrame(11,1000);
      expected.stepN(n);
      assert.equal(n,11);
      assert.deepEqual(actual.states,expected.states);
      // Sample selected locations on every intermediate tick, including
      // a board which would otherwise require a snapshot after every step.
      const points=Uint16Array.of(1,1, 2,1, 4,1, width,height, width-1,height, 1,height, width,1, 1,1);
      const held=actual.inputReader("left",1);
      assert.equal(held.probe,undefined);
      assert.deepEqual(actual.cellReaders(2,1,"left").input.probe,{x:1,y:1,mask:2});
      assert.deepEqual(actual.outputReader("down",width).probe,{x:width,y:height,mask:4});
      for (const word of [15,0,3,12]) {
        drive(word);
        let intermediate=0, final=0;
        let earlier;
        const running=actual.stepFrame(16,1000,{points,samples(values) {
          assert.equal(earlier,undefined);
          assert.equal(intermediate,0);
          assert.equal(values.length,15*points.length/2);
          earlier=values;
        },record(values,offset,remaining=0) {
          if (values) assert.equal(values,earlier);
          assert.equal(remaining,15-intermediate);
          expected.step();
          if (values) intermediate++;
          else final++;
          assert.equal(held(),(word>>2)&1);
          for (let i=0;i<points.length;i+=2) {
            const x=points[i], y=points[i+1];
            const value=values ? values[offset+i/2] : actual.getState(x,y);
            assert.equal(value,expected.getState(x,y));
          }
        }});
        actual.setInput("left",1,!(word&4));
        assert.equal(await running,16);
        assert.equal(intermediate,15);
        assert.equal(final,1);
        expected.setInput("left",1,!(word&4));
        assert.deepEqual(actual.states,expected.states);
      }
      // A consumer can process the matrix in one pass. The final tick
      // still comes from the displayed board and is delivered once.
      let chunks=0, finals=0;
      assert.equal(await actual.stepFrame(19,1000,{points,samples(values,count) {
        assert.equal(count,18);
        assert.equal(values.length,count*points.length/2);
        chunks++;
        for (let t=0;t<count;t++) {
          expected.step();
          for (let p=0;p<points.length;p+=2)
            assert.equal(values[(t*points.length+p)/2],expected.getState(points[p],points[p+1]));
        }
        return true;
      },record(values) {
        assert.equal(values,undefined);
        expected.step();
        finals++;
      }}),19);
      assert.equal(chunks,1);
      assert.equal(finals,1);
      assert.deepEqual(actual.states,expected.states);
      // A batch observing only held inputs still delivers quiet ticks.
      let quiet=0;
      assert.equal(await actual.stepFrame(9,1000,{points:new Uint16Array(),record(){quiet++;}}),9);
      expected.stepN(9);
      assert.equal(quiet,9);
      assert.deepEqual(actual.states,expected.states);
      const area={x:1,y:1,w:3,h:2};
      assert.equal(actual.replaceRect(area,actual.captureRect(area)),false);
      assert.equal(actual.eventMode,true,"unchanged selection keeps its event engine");
      const interrupted=actual.stepFrame(8,1000,observe);
      if (dense) {
        const patch=new BigUint64Array([5n,0n,1n,2n,3n,0xffffffffffffffffn]);
        assert.equal(actual.replaceRect(area,patch),true);
        patch.forEach((value,i)=>expected.setLut(i%3+2,Math.floor(i/3)+2,value));
      } else {
        actual.setLut(2,2,0x4444444444444444n);
        expected.setLut(2,2,0x4444444444444444n);
      }
      assert.equal(await interrupted,0);
      assert.equal(actual.eventMode,false);
      assert.equal(await actual.stepFrame(1,1,observe),1);
      assert.deepEqual(actual.states,expected.states,"live edit preserves the last completed frame");
      actual.reset();
      const stale=actual.stepFrame(6,1000,observe);
      actual.reset();
      assert.equal(await stale,0);
      assert.equal(actual.states.some(Boolean),false);
      assert.equal(actual.eventMode,true);
      const canceled=actual.stepFrame(6,1000);
      actual.selectWat();
      assert.equal(await canceled,0);
      assert.equal(actual.eventMode,false);
      actual.reset();
      actual.selectEvents(Rust);
      let observations=0;
      const canceledProbes=actual.stepFrame(16,1000,{points,record(){observations++;}});
      actual.reset();
      assert.equal(await canceledProbes,0);
      assert.equal(observations,0);
    } finally {
      actual.dispose();
      expected.dispose();
    }
  }

  // The final chunk reuses the preceding buffer. Its unused tail must
  // not be appended as extra LUTs, and a chunk can split a row.
  {
    const w=1025,h=513, block=chunkSize/8;
    const luts=new BigUint64Array(w*h);
    for (const base of [0,block,2*block,w*h-2]) {
      if (base) luts[base-1]=0x7777777777777777n;
      luts[base]=0xffffffffffffffffn;
      luts[base+1]=0xaaaaaaaab0000000n;
    }
    const actual=await createCircuit(w,h,Rust), wat=await createCircuit(w,h);
    const Base=globalThis.Worker;
    let chunks=0;
    globalThis.Worker=class extends Base {
      postMessage(data,...args) {
        if (data instanceof Uint8Array) chunks++;
        return super.postMessage(data,...args);
      }
    };
    try {
      for (const b of [actual,wat]) {
        loadTables(b,luts);
        b.reset();
        b.setInput("right",h,true);
      }
      for (const n of [1,1,5]) {
        assert.equal(await actual.stepFrame(n,1000),n);
        wat.stepN(n);
        assert.deepEqual(actual.states,wat.states);
      }
      assert.equal(chunks,Math.ceil(luts.length/block));
      assert.equal(actual.eventMode,true);
    } finally {
      globalThis.Worker=Base;
      actual.dispose();
      wat.dispose();
    }
  }

  // A sparse reset can send just the occupied LUTs to a fresh worker.
  // An empty entry list is a complete layout too.
  {
    const w=2049,h=513;
    const actual=await createCircuit(w,h,Rust);
    const wat=await createCircuit(w,h);
    const Base=globalThis.Worker, sent=[];
    let chunks=0;
    globalThis.Worker=class extends Base {
      postMessage(data,...args) {
        if (data.init) sent.push(data.init.entries?.byteLength);
        if (data instanceof Uint8Array) chunks++;
        return super.postMessage(data,...args);
      }
    };
    try {
      for(const n of [0,3,2]) {
        for(const b of [actual,wat]) {
          if (n===3) {
            b.setLut(1,1,0xffffffffffffffffn);
            b.setLut(2,1,0xfedcba9876543210n);
            b.setLut(w,h,0x8888888888888888n);
          }
          if (n===2) b.setLut(1,1,0n);
          b.reset();
          b.setInput("down",w,true);
        }
        const count=await actual.stepFrame(5,1000);
        assert.equal(count,5);
        wat.stepN(count);
        assert.deepEqual(actual.states,wat.states);
        assert.equal(actual.getLut(w,h),wat.getLut(w,h));
        assert.equal(sent.at(-1),12*n);
      }
      assert.deepEqual(sent,[0,36,24]);
      assert.equal(chunks,0);
      // A live edit removes a HIGH cell from the current sparse index.
      // Reset clears both that output and all four boundary input sides.
      assert.notEqual(actual.getState(w,h),0);
      actual.setLut(w,h,0n);
      for (const side of ["left","right","up","down"]) actual.setInput(side,1,true);
      actual.reset();
      assert.equal(actual.states.some(Boolean),false);
      actual.selectWat();
      // Each WAT swap publishes all interior cells and the same LOW inputs.
      for(let i=0;i<2;i++) {
        assert.equal(await actual.stepFrame(1,0),1);
        assert.equal(actual.states.some(Boolean),false);
      }
      actual.setLut(1,1,0xffffffffffffffffn);
      actual.stepN(2);
      assert.equal(actual.getState(1,1),15);
      actual.reset();
      assert.equal(actual.states.some(Boolean),false);
      actual.setLut(1,1,0n);
      actual.stepN(1);
      assert.equal(actual.states.some(Boolean),false);
    } finally {
      globalThis.Worker=Base;
      actual.dispose();
      wat.dispose();
    }
  }

  // Switch out of the worker after a dense tick. The last complete
  // board, including input edges, must be the starting point for WAT.
  for (const transition of ["manual","error","reset"]) {
    const Worker=globalThis.Worker;
    let blocked=false, errors=0;
    globalThis.Worker=class extends Worker {
      postMessage(data,...args) {
        if (blocked) throw new Error("worker stopped");
        super.postMessage(data,...args);
      }
    };
    const w=258, h=257, luts=new BigUint64Array(w*h);
    for (let i=0;i<luts.length;i+=2) {
      luts[i]=0x00ff00ff00ff00ffn;
      luts[i+1]=0x00000000ffffffffn;
    }
    luts[w-1]=0xfedcba9876543210n;
    const actual=await createCircuit(w,h,Rust,()=>errors++);
    const expected=await createCircuit(w,h);
    try {
      for (const b of [actual,expected]) {
        loadTables(b,luts);
        b.setInput("up",w,true);
      }
      const heap=actual.states.buffer;
      assert.equal(await actual.stepFrame(3,1000),3);
      expected.stepN(3);
      assert.notEqual(actual.states.buffer,heap);
      assert.deepEqual(actual.states,expected.states);
      const retired=actual.states;
      await actual.stepFrame(1,0);
      expected.step();
      const displayed=actual.states;
      const transfer=actual.stepFrame(1,0);
      assert.equal(retired.byteLength,0);
      assert.deepEqual(displayed,expected.states);
      expected.step();
      assert.equal(await transfer,1);
      assert.deepEqual(actual.states,expected.states);
      if (transition==="reset") {
        actual.reset();
        expected.reset();
        actual.selectWat();
      } else if (transition==="manual") actual.selectWat();
      else blocked=true;
      for (const b of [actual,expected]) b.setInput("right",1,true);
      for (let i=0;i<3;i++) {
        expected.step();
        assert.equal(await actual.stepFrame(1,0),1);
        assert.equal(actual.states.buffer,heap);
        assert.deepEqual(actual.states,expected.states);
      }
      assert.equal(errors,transition==="error" ? 1 : 0);
    } finally {
      actual.dispose();
      expected.dispose();
      globalThis.Worker=Worker;
    }
  }

  // A dense frame supplies the overview's row flags. The last row stays
  // LOW despite a held ghost input, and WAT must retire the old flags.
  {
    const w=2050, h=2048;
    const luts=new BigUint64Array(w*h);
    for (let i=0;i<w*(h-1);i+=2) {
      luts[i]=0x00ff00ff00ff00ffn;
      luts[i+1]=0x00000000ffffffffn;
    }
    const large=await createCircuit(w,h,Rust);
    try {
      loadTables(large,luts);
      large.setInput("left",h,true);
      const expected=new Uint8Array(h);
      for (let i=0;i<3;i++) {
        assert.equal(await large.stepFrame(1,0),1);
        expected.fill(1-(i%2),0,h-1);
        assert.deepEqual(large.activeRows,expected);
        assert.equal(large.states[h*(w+2)],2);
      }
      // Observe both phases across a batch, including the final snapshot.
      const points=Uint16Array.of(1,1,w,h-1,w,h);
      let observed=0;
      const done=await large.stepFrame(17,10000,{points,record(values,offset) {
        const signal=(observed++%2)*15;
        const read=i=>values ? values[offset+i] : large.getState(points[2*i],points[2*i+1]);
        assert.equal(read(0),signal);
        assert.equal(read(1),signal);
        assert.equal(read(2),0);
      }});
      assert.equal(done,17);
      assert.equal(observed,done);
      assert.deepEqual(large.activeRows,new Uint8Array(h));
      // An even batch keeps the displayed board. The next odd batch
      // must restore the other phase and its matching row flags.
      const low=large.states;
      assert.equal(await large.stepFrame(1,0),1);
      const high=large.states;
      assert.equal(await large.stepFrame(18,10000),18);
      assert.ok(large.states===high);
      assert.equal(await large.stepFrame(1,0),1);
      assert.ok(large.states===low);
      assert.deepEqual(large.activeRows,new Uint8Array(h));
      assert.equal(await large.stepFrame(1,0),1);
      assert.ok(large.states===high);
      assert.deepEqual(large.activeRows,expected);
      // A held input is part of the snapshot, even for an unwired row.
      large.setInput("left",h,false);
      for (let i=0;i<7;i++) {
        assert.equal(await large.stepFrame(1,0),1);
        assert.equal(large.states[h*(w+2)],0);
        assert.equal(large.getState(1,1),15*(i%2));
      }
      // The first dense frame may replace the initial Wasm array
      // without writing its interior. Reset before and after WAT.
      large.setInput("up",1,true);
      large.reset();
      assert.equal(large.states.some(Boolean),false);
      assert.equal(await large.stepFrame(1,0),1);
      assert.equal(large.getState(1,1),15);
      large.selectWat();
      large.step();
      assert.equal(large.activeRows,undefined);
      large.reset();
      assert.equal(large.activeRows,undefined);
      assert.equal(large.states.some(Boolean),false);
      large.stepN(2);
      assert.equal(large.states.some(Boolean),false);
    } finally { large.dispose(); }
  }

  // Rows on either side of every WAT chunk must use the same old state.
  const w=1031,h=1026;
  const board=await createCircuit(w,h), reference=await createCircuit(w,h);
  const input=new BigUint64Array(w*h);
  for (let i=0;i<input.length;i++) input[i]=i%5 ? 0xfedcba9876543210n : 0x55aa3333f0f00f0fn;
  for (const b of [board,reference]) {
    loadTables(b,input);
    b.setInput("down",w,true);
  }
  for (let t=0;t<8;t++) {
    const pending=board.stepFrame(1,1);
    board.setInput("right",h,!(t%2));
    reference.step();
    reference.setInput("right",h,!(t%2));
    assert.equal(await pending,1);
    assert.deepEqual(board.states,reference.states);
  }
  const obsolete=board.stepFrame(1,1);
  board.reset();
  assert.equal(await obsolete,0);
  assert.equal(board.states.some(Boolean),false);
  board.dispose();
  reference.dispose();

  // Quiet ticks and a final dense update in one batch retain their order.
  const parts=[Uint32Array.of(1),new Uint32Array(),Uint32Array.of(0),undefined];
  const frame=simulate({stepN(){},takeChanges:()=>parts.shift(),snapshot:()=>Uint8Array.of(4)},
    {observe:true,inputs:[],limit:32,budget:1000});
  assert.deepEqual([...frame.ends],[1,1,2,2]);
  assert.deepEqual([...frame.changes],[1,0]);
  assert.deepEqual([...frame.snapshot],[4]);
  // Both adapters must preserve every sample and the caller's ordering.
  // The final tick comes from the board, so it needs no extra probe read.
  for (const count of [1,7,8,34,256]) for (const grouped of [false,true]) {
    let tick=0, calls=0;
    const points=Uint16Array.from({length:count*2},(_,i)=>1+(i*7)%128);
    const read=(x,y,t)=>(x+3*y+t)&15;
    const engine={
      stepN(n){ tick+=n; },
      takeChanges(){ return new Uint32Array(); },
      getState(x,y){ return read(x,y,tick); },
      getStates:grouped ? coords=>{
        calls++;
        return Uint8Array.from({length:count},(_,i)=>read(coords[i*2],coords[i*2+1],tick));
      } : undefined,
    };
    const frame=simulate(engine,{observe:points,inputs:[],limit:9,budget:1000});
    assert.equal(frame.ticks,9);
    assert.equal(calls,grouped && count>=8 ? 8 : 0);
    assert.equal(frame.samples.length,count*8);
    for (let t=1;t<9;t++) for (let i=0;i<count;i++)
      assert.equal(frame.samples[(t-1)*count+i],read(points[i*2],points[i*2+1],t));
  }
  // Deterministic worker clock. Exercise single ticks, sampled blocks,
  // a short final block, and transitions back to one tick when busy.
  for (const probes of [0,1,9,65]) {
    const points=Uint16Array.from({length:2*probes},(_,i)=>i+1);
    const state=(i,t)=>(i*7+t*3)&15;
    let tick=0;
    const blocks=[];
    const engine={
      getState(x){return state((x-1)/2,tick);},
      stepN(n){blocks.push(n);tick+=n;},
      stepSamples(n,sites){
        assert.equal(sites,points);
        const result=Uint8Array.from({length:n*probes},(_,i)=>state(i%probes,tick+1+Math.floor(i/probes)));
        this.stepN(n);
        return result;
      },
      takeChanges(){return new Uint32Array();},
    };
    for (const [limit,budget,clock] of [
      [1,4,()=>0], [9,0,()=>0], [63,4,()=>tick], [69,4,()=>0],
      [12,4,()=>tick<8?0:3+(tick-8)*0.1], [65535,4,()=>0],
    ]) {
      tick=0;
      blocks.length=0;
      const frame=simulate(engine,{inputs:[],observe:points,limit,budget},clock);
      const max=Math.min(limit,2048,Math.floor(65536/Math.max(1,probes)));
      const count=limit===63?4:!budget?1:max;
      assert.equal(frame.ticks,count);
      assert.equal(tick,count);
      assert(blocks.every(n=>n>=1 && n<=64));
      if (limit===12) assert.deepEqual(blocks,[1,1,1,1,4,1,1,1,1]);
      if (limit===69) assert.deepEqual(blocks,[1,1,1,1,4,8,16,32,5]);
      if (limit===65535) assert(blocks.includes(64));
      if (count===1) assert.equal(frame.samples,undefined);
      else {
        assert.equal(frame.samples.length,(count-1)*probes);
        for(let t=1;t<count;t++)for(let i=0;i<probes;i++)
          assert.equal(frame.samples[(t-1)*probes+i],state(i,t));
      }
    }
  }
  let failed=0;
  globalThis.Worker=class { constructor() { throw new Error("blocked"); } };
  const fallback=await createCircuit(5,1,Rust,()=>failed++);
  fallback.setLut(1,1,0x2222222200000000n);
  fallback.setInput("left",1,true);
  let fallbackSamples=0;
  assert.equal(await fallback.stepFrame(4,4,{points:Uint16Array.of(1,1),
    samples(){assert.fail("a one-tick fallback has no preceding samples");},record(values) {
    fallbackSamples++;
    assert.equal(values,undefined);
    assert.equal(fallback.getState(1,1),2);
  }}),1);
  assert.equal(fallbackSamples,1);
  assert.equal(failed,1);
  assert.equal(fallback.eventMode,false);
  assert.equal(fallback.getState(1,1),2);
  fallback.dispose();
}
