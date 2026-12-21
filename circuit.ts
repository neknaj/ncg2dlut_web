import { loadRuntime } from "@neknaj/ncg2dlut-wat";

export type Side = "up" | "right" | "down" | "left";

function checkIndex(value: number, limit: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > limit) {
    throw new RangeError("Expected an integer from 1 to " + limit);
  }
}

export async function createCircuit(width: number, height: number) {
  checkIndex(width, 0xffffffff);
  checkIndex(height, 0xffffffff);
  const stride = width + 2;
  const size = stride * (height + 2);
  const lutSize = width * height * 8;
  const total = lutSize + 2 * size;
  if (total > 2 ** 32) throw new RangeError("Circuit exceeds wasm32 memory");

  const memory = new WebAssembly.Memory({ initial: Math.ceil(total / 65536) });
  const runtime = await loadRuntime(memory);
  const luts = new DataView(memory.buffer, 0, lutSize);
  let layoutRevision = 0;
  const occupied = new Uint8Array(width * height);
  let current = new Uint8Array(memory.buffer, lutSize, size);
  let next = new Uint8Array(memory.buffer, lutSize + size, size);

  function cell(x: number, y: number) {
    checkIndex(x, width);
    checkIndex(y, height);
    return y * stride + x;
  }

  function offset(x: number, y: number) {
    cell(x, y);
    return ((y - 1) * width + x - 1) * 8;
  }

  function port(side: Side, index: number) {
    switch (side) {
      case "up": return { pos: cell(index, 1), delta: -stride, out: 1, inward: 4 };
      case "right": return { pos: cell(width, index), delta: 1, out: 2, inward: 8 };
      case "down": return { pos: cell(index, height), delta: stride, out: 4, inward: 1 };
      case "left": return { pos: cell(1, index), delta: -1, out: 8, inward: 2 };
      default: throw new RangeError("Unknown side");
    }
  }

  function advance() {
    runtime.next(width, height, 0, current.byteOffset, next.byteOffset);
    [current, next] = [next, current];
  }

  return {
    width, height,
    // Read the active buffer once per paint. step() swaps its identity.
    get layoutRevision() { return layoutRevision; },
    get states(): Readonly<Uint8Array> { return current; },
    get occupied(): Readonly<Uint8Array> { return occupied; },
    getLut(x: number, y: number) {
      return luts.getBigUint64(offset(x, y), true);
    },
    setLut(x: number, y: number, lut: bigint) {
      if (typeof lut !== "bigint" || lut < 0n || lut > 0xffffffffffffffffn) {
        throw new RangeError("Expected a u64 LUT");
      }
      const pos = offset(x, y);
      luts.setBigUint64(pos, lut, true);
      const active = Number(lut !== 0n);
      if (occupied[pos / 8] !== active) {
        occupied[pos / 8] = active;
        layoutRevision++;
      }
    },
    getState(x: number, y: number) {
      return current[cell(x, y)];
    },
    getInputs(x: number, y: number) {
      const i = cell(x, y);
      return ((current[i - stride] & 4) >> 2) | ((current[i + 1] & 8) >> 2)
           | ((current[i + stride] & 1) << 2) | ((current[i - 1] & 2) << 2);
    },
    setInput(side: Side, index: number, high: boolean) {
      const { pos, delta, inward } = port(side, index);
      // Keep held inputs identical across buffer swaps.
      current[pos + delta] = next[pos + delta] = high ? inward : 0;
    },
    getOutput(side: Side, index: number) {
      const { pos, out } = port(side, index);
      return (current[pos] & out) !== 0;
    },
    step: advance,
    stepN(ticks: number) {
      if (!Number.isSafeInteger(ticks) || ticks < 0) throw new RangeError("Invalid tick count");
      for (let i = 0; i < ticks; i++) advance();
    },
    reset() {
      current.fill(0);
      next.fill(0);
    },
  };
}

export type Circuit = Awaited<ReturnType<typeof createCircuit>>;
