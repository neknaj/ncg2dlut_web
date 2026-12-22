// In-process transfer between an editor and its workers. Each triple
// contains a row-major cell index and the two words of its LUT.
export type SparseLayout = Uint32Array<ArrayBuffer>;

export function* occupiedIndices(map: Uint8Array) {
  for (let i=map.indexOf(1); i>=0; i=map.indexOf(1,i+1)) yield i;
}

export function gatherLuts(bytes: Uint8Array, indices: Iterable<number>, count: number): SparseLayout {
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength/4);
  const entries = new Uint32Array(count*3);
  let p = 0;
  for (const i of indices) {
    entries[p++] = i;
    entries[p++] = words[i*2];
    entries[p++] = words[i*2+1];
  }
  if (p!==entries.length) throw new Error("Inconsistent LUT index");
  return entries;
}

// The destination is a new, zero-initialized LUT table. Copy the words
// unchanged, including the high bit of each 64-bit truth table.
export function scatterLuts(bytes: Uint8Array, entries: SparseLayout, mark?: (i: number) => void) {
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength/4);
  for (let p=0; p<entries.length; p+=3) {
    const i = entries[p];
    words[i*2] = entries[p+1];
    words[i*2+1] = entries[p+2];
    mark?.(i);
  }
}
