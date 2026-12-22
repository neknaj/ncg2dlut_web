import {loadBinary} from "@neknaj/ncg2dlut-wat";
import type {SparseLayout} from "./layout-transfer.ts";

export const headerSize = 64;
export const chunkSize = 2 * 1024 * 1024;
export type FileJob = {width: number; height: number; source?: Blob; sparseLimit?: number; entries?: SparseLayout};
export type FileResult = {kind: "done"; file?: Blob; occupiedCount?: number; entries?: SparseLayout};
export type FileMessage = FileResult | {kind: "error"; error: Error} |
  {kind: "load" | "index" | "save"; offset: number; chunk: Uint8Array<ArrayBuffer>; occupiedCount?: number};

// The worker and the single-threaded fallback use the same WAT codec.
export async function readImage(memory: WebAssembly.Memory, source: Blob, width: number, height: number, signal?: AbortSignal) {
  const codec = await loadBinary(memory);
  const target = new Uint8Array(memory.buffer, 0, source.size);
  // The worker owns one file and stops with it. Let the browser supply
  // consecutive chunks without opening a new file slice for every 2 MiB.
  if (!signal && typeof source.stream === "function") {
    const reader = source.stream().getReader();
    let offset = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        if (part.value.length > target.length-offset) throw new RangeError("Invalid file size");
        target.set(part.value,offset);
        offset += part.value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== target.length) throw new RangeError("Invalid file size");
  } else {
    // On the UI thread, bound each copy and check for cancellation.
    for (let offset=0; offset<target.length; offset+=chunkSize) {
      const part = await source.slice(offset,offset+chunkSize).arrayBuffer();
      signal?.throwIfAborted();
      target.set(new Uint8Array(part),offset);
    }
  }
  const shape = codec.validateInPlace(source.size);
  if (shape.width !== width || shape.height !== height) throw new RangeError("Invalid dimensions");
}

export async function writeImage(memory: WebAssembly.Memory, width: number, height: number) {
  const codec = await loadBinary(memory);
  const data = codec.sealInPlace(width,height);
  return new Blob([data], {type:"application/octet-stream"});
}
