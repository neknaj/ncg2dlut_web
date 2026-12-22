import {loadRuntime} from "@neknaj/ncg2dlut-wat";
import {chunkSize, headerSize, readImage, writeImage, type FileJob, type FileMessage} from "./file-image.ts";

function send(message: FileMessage, transfer: Transferable[] = []) {
  self.postMessage(message,{transfer});
}

// A worker serves one file. Hand the same buffer back and forth so neither
// thread can build up a queue of unconsumed copies of a large LUT table.
async function exchange(kind: "load"|"index"|"save", bytes: Uint8Array) {
  let chunk = new Uint8Array(Math.min(bytes.length,chunkSize));
  for (let offset=0; offset<bytes.length; offset+=chunk.length) {
    const part = bytes.subarray(offset,offset+chunk.length);
    if (kind !== "save") chunk.set(part);
    chunk = await new Promise<Uint8Array<ArrayBuffer>>(resolve => {
      self.onmessage = event => resolve(event.data);
      send({kind,offset,chunk},[chunk.buffer]);
    });
    if (kind === "save") part.set(chunk.subarray(0,part.length));
  }
}

self.onmessageerror = () => send({kind:"error", error:new Error("ファイルの転送に失敗しました。")});
self.onmessage = async ({data}: MessageEvent<FileJob>) => {
  try {
    const {width,height,source} = data;
    const cells = width*height, size = headerSize + 8*cells;
    const memory = new WebAssembly.Memory({initial: Math.ceil((size + (source ? cells : 0))/65536)});
    const luts = new Uint8Array(memory.buffer,headerSize,8*cells);
    if (source) {
      await readImage(memory,source,width,height);
      const runtime = await loadRuntime(memory);
      const occupiedCount = runtime.indexLuts(headerSize,size,cells);
      // Release no bytes to the new circuit until the full image is valid.
      await exchange("load",luts);
      await exchange("index",new Uint8Array(memory.buffer,size,cells));
      send({kind:"done",occupiedCount});
    } else {
      await exchange("save",luts);
      send({kind:"done", file:await writeImage(memory,width,height)});
    }
  } catch (error) {
    send({kind:"error",error:error instanceof Error ? error : new Error(String(error))});
  }
};
