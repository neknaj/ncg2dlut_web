import { loadBinary } from "@neknaj/ncg2dlut-wat";

export type Design = { width: number; height: number; luts: bigint[] };
const header = 64;
export const maxSide = 8192;
export const maxCells = maxSide * maxSide;
export const historyLimit = 1024 * 1024;
export const fileLimit = header + 8 * maxCells;
export const historyBytes = header + 8 * historyLimit;
// Keep the wire limit fixed. Repeated LUTs can encode larger boards in
// short URLs. Bound decompression separately, before calling the codec.
const maxPackedBytes = header + 8 * 4096;
export const maxBytes = header + 8 * 16384;

export function address(local: string | null, hash: string) {
  return local ? "#l=" + local + (hash ? "&" + hash.slice(1) : "") : hash;
}

function dimensions(w: number, h: number) {
  if (![w, h].every(n => Number.isInteger(n) && n >= 1 && n <= maxSide))
    throw new Error("回路は幅・高さともに8192セルまで");
}

// Bound allocation before the WAT codec validates the complete file in place.
export async function fileDimensions(file: Blob) {
  if (file.size < header || file.size > fileLimit) throw new Error("回路ファイルのサイズが不正");
  const view = new DataView(await file.slice(0, header).arrayBuffer());
  const width = Number(view.getBigUint64(16, true)), height = Number(view.getBigUint64(24, true));
  dimensions(width, height);
  if (file.size !== header + width * height * 8) throw new Error("回路の寸法とファイルサイズが一致しません");
  return {width, height};
}

export type HistoryJob = {bytes: Uint8Array; seal?: {width: number; height: number}};
export type HistoryResult = {width: number; height: number; header?: Uint8Array};

let scratch: ReturnType<typeof loadBinary> | undefined;
let memory: WebAssembly.Memory;
export async function createBinary() {
  // Operations on the codec are synchronous. No view of the shared scratch
  // space escapes a call, even when multiple projects are open.
  memory ??= new WebAssembly.Memory({ initial: Math.ceil(historyBytes / 65536) });
  const codec = await (scratch ??= loadBinary(memory));
  return {
    encode(design: Design) {
      dimensions(design.width, design.height);
      if (design.luts.length > historyLimit) throw new Error("履歴に保存できる回路は1048576セルまで");
      return codec.encode(design);
    },
    decode(bytes: Uint8Array) {
      const result = codec.decode(bytes);
      dimensions(result.width, result.height);
      return result;
    },
    historyImage({bytes,seal}: HistoryJob): HistoryResult {
      if (bytes.length < header || bytes.length > historyBytes) throw new RangeError("Invalid history image size");
      const image = new Uint8Array(memory.buffer, 0, bytes.length);
      image.set(bytes);
      if (seal) {
        const {width,height} = seal;
        dimensions(width,height);
        if (bytes.length !== header+8*width*height) throw new RangeError("Invalid history image size");
        const data = codec.sealInPlace(width,height);
        return {width,height,header:data.slice(0,header)};
      }
      const shape = codec.validateInPlace(bytes.length);
      dimensions(shape.width,shape.height);
      return shape;
    },
  };
}
function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function fragment(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length > maxBytes) return "";
  if (typeof CompressionStream !== "undefined") {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (compressed.length < bytes.length && compressed.length <= maxPackedBytes) return "#c=z." + base64url(compressed);
  }
  return bytes.length <= maxPackedBytes ? "#c=r." + base64url(bytes) : "";
}

export async function unpack(hash: string) {
  if (hash.length > 5 + Math.ceil(maxPackedBytes * 4 / 3) || !/^#c=[rz]\.[\w-]+$/.test(hash))
    throw new Error("共有URLの形式または長さが不正");
  const data = hash.slice(5);
  const bytes = Uint8Array.from(atob(data.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
  if (base64url(bytes) !== data) throw new Error("共有URLが不正");
  if (hash[3] === "r") return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader = stream.getReader();
  const result = new Uint8Array(maxBytes);
  let pos = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return result.subarray(0, pos);
    if (pos + value.length > maxBytes) {
      await reader.cancel();
      throw new Error("展開後のサイズが上限を超過");
    }
    result.set(value, pos);
    pos += value.length;
  }
}
