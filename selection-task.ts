import type {Operation, Rect, createTools} from "./selection.ts";

export type TransformJob = {
  design: {width:number; height:number; luts:BigUint64Array};
  rect: Rect;
  op: Extract<Operation,"rotate90"|"rotate270"|"flipX"|"flipY">;
};
type Result = ReturnType<Awaited<ReturnType<typeof createTools>>["perform"]>;
export type TransformReply = Result | {error:unknown};

// The editor owns the clipboard across projects. The worker receives only
// pure transforms, with a private copy of the undo snapshot as input.
export function transformSession() {
  let worker:Worker | undefined;
  let unavailable = false;
  let pending: ((result: Result | undefined) => void) | undefined;

  function close() {
    worker?.terminate();
    worker=undefined;
    unavailable=true;
    pending?.(undefined);
    pending=undefined;
  }

  async function run(job:TransformJob) {
    if (unavailable || typeof Worker==="undefined") return;
    if (pending) throw new Error("変換中です。");
    return new Promise<Result | undefined>((resolve,reject)=>{
      pending=resolve;
      try {
        worker ??= new Worker(new URL("./selection-worker.ts",import.meta.url),{type:"module"});
        const service=worker;
        service.onerror=e=>{e.preventDefault(); close();};
        service.onmessageerror=close;
        service.onmessage=({data}:MessageEvent<TransformReply>)=>{
          pending=undefined;
          service.onmessage=null;
          if ("error" in data) reject(data.error);
          else resolve(data);
        };
        service.postMessage(job);
      } catch {
        close();
      }
    });
  }
  return {run,close};
}
