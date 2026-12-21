import {createBinary, historyBytes, maxBytes, type HistoryJob, type HistoryResult} from "./binary.ts";
import {headerSize} from "./file-image.ts";

let worker: Worker | undefined;
let unavailable = false;
let queue = Promise.resolve();

// Only one message is in flight. A preview which has already been replaced
// can be skipped before copying its bytes or invoking the codec.
async function processImage(job: HistoryJob) {
  if (job.bytes.byteLength > historyBytes) throw new RangeError("Invalid history image size");
  if (!unavailable && typeof Worker !== "undefined" && job.bytes.length > maxBytes) {
    let result: HistoryResult | {error: unknown} | undefined;
    try {
      const service = worker ??= new Worker(new URL("./history-worker.ts", import.meta.url), {type:"module"});
      result = await new Promise<HistoryResult | {error: unknown}>((resolve,reject) => {
        service.onerror = e => { e.preventDefault(); reject(new Error(e.message)); };
        service.onmessageerror = () => reject(new Error("履歴データの転送に失敗しました。"));
        service.onmessage = e => resolve(e.data);
        service.postMessage(job);
      });
    } catch {
      worker?.terminate();
      worker = undefined;
      unavailable = true;
    } finally {
      // An idle worker must not retain the previous job's entire image.
      if (worker) worker.onmessage = worker.onmessageerror = worker.onerror = null;
    }
    // A bad image is a validation error, not a reason to retry on the UI.
    if (result) {
      if ("error" in result) throw result.error;
      return result;
    }
  }
  return (await createBinary()).historyImage(job);
}

function submit(job: HistoryJob, signal?: AbortSignal) {
  const run = () => {
    signal?.throwIfAborted();
    return processImage(job);
  };
  if (job.bytes.length <= maxBytes) return run();
  const task = queue.then(run);
  queue = task.then(() => {}, () => {});
  return task;
}

// The caller owns a private snapshot. Only the header changes when sealing.
export async function sealHistory(bytes: Uint8Array<ArrayBuffer>, width: number, height: number) {
  const result = await submit({bytes,seal:{width,height}});
  bytes.set(result.header!);
  return bytes;
}

export async function validateHistory(bytes: Uint8Array, signal?: AbortSignal) {
  const {width,height} = await submit({bytes},signal);
  signal?.throwIfAborted();
  const start = bytes.byteOffset + headerSize;
  const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  let luts: BigUint64Array;
  if (littleEndian && start % 8 === 0) {
    luts = new BigUint64Array(bytes.buffer,start,width*height);
  } else {
    const data = new DataView(bytes.buffer,start,8*width*height);
    luts = new BigUint64Array(width*height);
    for (let i=0;i<luts.length;i++) luts[i] = data.getBigUint64(i*8,true);
  }
  return {width,height,luts};
}
