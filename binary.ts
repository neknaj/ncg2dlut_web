import { loadChecksum, loadCodec } from "@neknaj/ncg2dlut-wat";

export type Design = { width: number; height: number; luts: bigint[] };
const header = 64;
const version = 0x1000; // 0.1.0
const magic = new TextEncoder().encode("NCG2DLUT");
export const maxBytes = header + 8 * 4096;

function dimensions(w: number, h: number) {
  if (![w, h].every(n => Number.isInteger(n) && n >= 1 && n <= 128) || w * h > 4096)
    throw new Error("回路の上限は各辺128、合計4096セル");
}

export async function createBinary() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const [{ crc64 }, { validSize }] = await Promise.all([loadChecksum(memory), loadCodec()]);
  function checksum(bytes: Uint8Array) {
    const scratch = new Uint8Array(memory.buffer);
    scratch.set(bytes);
    scratch.fill(0, 32, 40);
    return crc64(0, bytes.length);
  }

  function encode({ width, height, luts }: Design) {
    dimensions(width, height);
    if (luts.length !== width * height) throw new Error("セル数が一致しない");
    const bytes = new Uint8Array(header + 8 * luts.length);
    const view = new DataView(bytes.buffer);
    bytes.set(magic);
    view.setUint32(8, version, true);
    view.setUint32(12, version, true);
    view.setBigUint64(16, BigInt(width), true);
    view.setBigUint64(24, BigInt(height), true);
    view.setUint32(40, header, true);
    luts.forEach((lut, i) => view.setBigUint64(header + i * 8, lut, true));
    view.setBigUint64(32, checksum(bytes), true);
    return bytes;
  }

  function decode(bytes: Uint8Array): Design {
    if (bytes.length < header || bytes.length > maxBytes || !magic.every((b, i) => bytes[i] === b))
      throw new Error("NCG2DLUTファイルの識別子または長さが不正");
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (const offset of [8, 12]) {
      if ((v.getUint32(offset, true) >>> 12) !== (version >>> 12))
        throw new Error(offset === 8 ? "未対応のファイル形式" : "未対応の動作仕様");
    }
    if (v.getUint32(40, true) !== header || bytes.subarray(44, header).some(Boolean))
      throw new Error("ヘッダが不正");
    const w = v.getBigUint64(16, true), h = v.getBigUint64(24, true);
    if (!validSize(BigInt(bytes.length), w, h)) throw new Error("寸法とファイルサイズが一致しない");
    const width = Number(w), height = Number(h);
    dimensions(width, height);
    if (checksum(bytes) !== v.getBigUint64(32, true)) throw new Error("CRCが一致しない");
    const luts = Array.from({ length: width * height }, (_, i) => v.getBigUint64(header + i * 8, true));
    return { width, height, luts };
  }
  return { encode, decode };
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function fragment(bytes: Uint8Array<ArrayBuffer>) {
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
