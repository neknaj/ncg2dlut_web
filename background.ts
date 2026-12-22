import type {Command,Frame,Reply} from "./event-frame.ts";
import type {SparseLayout} from "./layout-transfer.ts";

// Only one batch can be outstanding. All later input changes belong to
// the next batch. Closing a session also rejects an outstanding LUT copy.
export function eventSession(width:number,height:number,luts:Uint8Array,entries?:SparseLayout) {
  const worker=new Worker(new URL("./event-worker.ts",import.meta.url), {type:"module"});
  let init:Command["init"]={width,height,base:new URL(".",location.href).href,entries};
  let inputs:Command["inputs"]=[];
  let spare: {board:Uint8Array;rows?:Uint8Array} | undefined;
  let paired=false;
  let rejectPending:((reason:Error)=>void) | undefined;
  return {
    recycle(board:Uint8Array,rows?:Uint8Array) { spare={board,rows}; },
    setInput(side:number,index:number,high:boolean) { inputs.push([side,index,high]); },
    run(limit:number,budget:number,observe:Command["observe"]) {
      return new Promise<Frame>((resolve,reject)=>{
        // A previously displayed phase is reusable only while the inputs
        // stay fixed. Otherwise transfer its buffer as ordinary scratch.
        const other=paired && !inputs.length && observe!==true ? spare : undefined;
        const target=other ? undefined : spare?.board;
        rejectPending=reject;
        worker.onerror=e=>{e.preventDefault(); reject(new Error(e.message));};
        worker.onmessageerror=()=>reject(new Error("実行結果の転送に失敗しました。"));
        worker.onmessage=({data}:MessageEvent<Reply>)=>{
          if ("error" in data) return reject(new Error(data.error));
          if ("chunk" in data) {
            try {
              const {chunk,offset}=data;
              chunk.set(luts.subarray(offset,offset+chunk.length));
              worker.postMessage(chunk,[chunk.buffer]);
            } catch (error) { reject(error); }
            return;
          }
          paired=!!data.paired;
          if (paired && other && data.ticks%2===1) {
            data.snapshot=other.board;
            data.activeRows=other.rows;
            data.padded=true;
          }
          rejectPending=undefined;
          resolve(data);
        };
        const transfer=target ? [target.buffer] : [];
        if (init?.entries) transfer.push(init.entries.buffer);
        worker.postMessage({init,inputs,limit,budget,observe,spare:target,hasAlternate:!!other} satisfies Command,transfer);
        spare=other;
        init=undefined;
        inputs=[];
      }).finally(()=>{
        rejectPending=undefined;
        worker.onmessage=worker.onmessageerror=worker.onerror=null;
      });
    },
    dispose() {
      worker.terminate();
      rejectPending?.(new DOMException("Circuit replaced","AbortError"));
      rejectPending=undefined;
    }
  };
}

// Resume as an ordinary task. Repeated high-priority continuations can
// starve timers and input for the duration of an entire large frame.
export function yieldTask() {
  return new Promise<void>(resolve=>{
    const {port1,port2}=new MessageChannel();
    port1.onmessage=()=>{
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(0);
  });
}
