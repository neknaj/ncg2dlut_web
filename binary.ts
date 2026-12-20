import { loadBinary } from "@neknaj/ncg2dlut-wat";

export type Design = { width: number; height: number; luts: bigint[] };
const header = 64;
export const maxCells = 1024 * 1024;
export const fileLimit = header + 8 * maxCells;
export const maxBytes = header + 8 * 4096;

export function address(local: string | null, hash: string) {
  return local ? "#l=" + local + (hash ? "&" + hash.slice(1) : "") : hash;
}

function dimensions(w: number, h: number) {
  if (![w, h].every(n => Number.isInteger(n) && n >= 1 && n <= 4096) || w * h > maxCells)
    throw new Error("回路の上限は各辺4096、合計1048576セル");
}

export async function createBinary() {
  const codec = await loadBinary(new WebAssembly.Memory({ initial: Math.ceil(fileLimit / 65536) }));
  return {
    encode(design: Design) {
      dimensions(design.width, design.height);
      return codec.encode(design);
    },
    decode(bytes: Uint8Array) {
      const result = codec.decode(bytes);
      dimensions(result.width, result.height);
      return result;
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
    if (compressed.length < bytes.length) return "#c=z." + base64url(compressed);
  }
  return "#c=r." + base64url(bytes);
}

export async function unpack(hash: string) {
  if (hash.length > 5 + Math.ceil(maxBytes * 4 / 3) || !/^#c=[rz]\.[\w-]+$/.test(hash))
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
