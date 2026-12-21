import { loadBinary, loadRuntime } from "@neknaj/ncg2dlut-wat";

export type Side = "up" | "right" | "down" | "left";

export function packInputs(up: number, right: number, down: number, left: number) {
  return ((up & 4) >> 2) | ((right & 8) >> 2) | ((down & 1) << 2) | ((left & 2) << 2);
}

interface Events {
  setInput(side: number, index: number, high: boolean): void;
  stepN(count: number): void;
  getState(x: number, y: number): number;
  snapshot(): Uint8Array;
  takeChanges?(): Uint32Array | undefined;
  free(): void;
}
type EventFactory = new (w: number, h: number, luts: BigUint64Array) => Events;

// Fetch the Rust artifact only for boards using the event runtime.
export async function loadEvents(large = false): Promise<EventFactory> {
  const url = new URL(large ? "./rs-large/events.js" : "./rs/events.js", location.href);
  const module = await import(/* @vite-ignore */ url.href);
  await module.default();
  return module.EventCircuit;
}

function checkIndex(value: number, limit: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > limit) {
    throw new RangeError("Expected an integer from 1 to " + limit);
  }
}

export async function createCircuit(width: number, height: number, Engine?: EventFactory,
    onCompileError?: (error: unknown) => void) {
  checkIndex(width, 0xffffffff);
  checkIndex(height, 0xffffffff);
  const stride = width + 2;
  const size = stride * (height + 2);
  const lutSize = width * height * 8;
  const header = 64, fileSize = header + lutSize;
  const total = fileSize + 2 * size + width * height;
  if (total > 2 ** 32) throw new RangeError("Circuit exceeds wasm32 memory");

  const memory = new WebAssembly.Memory({ initial: Math.ceil(total / 65536) });
  const runtime = await loadRuntime(memory);
  const luts = new DataView(memory.buffer, header, lutSize);
  const bytes = new Uint8Array(memory.buffer, header, lutSize);
  let layoutRevision = 0, stateRevision = 0;
  let changedCells: Uint32Array | undefined;
  const occupied = new Uint8Array(memory.buffer, fileSize + 2 * size, width * height);
  let current = new Uint8Array(memory.buffer, fileSize, size);
  let next = new Uint8Array(memory.buffer, fileSize + size, size);
  let events: Events | undefined;
  let compile = !!Engine, dirty = false;
  let lastCell = -1, lastValue = 0;
  let observation = 0;

  // Only overview rendering and live edits need a complete padded frame.
  function materialize() {
    if (!dirty || !events) return;
    const changes = events.takeChanges?.();
    if (changes) {
      if (changes.length) {
        stateRevision++;
        changedCells = changes;
      }
      for (const change of changes) {
        const i = change >>> 4;
        current[i + 2 * Math.floor(i / width) + width + 3] = change & 15;
      }
      dirty = false;
      return;
    }
    const state = events.snapshot();
    changedCells = undefined;
    stateRevision++;
    for (let y = 0; y < height; y++) {
      current.set(state.subarray(y * width, (y + 1) * width), (y + 1) * stride + 1);
    }
    dirty = false;
  }

  function readEvent(source: Events, i: number, x: number, y: number) {
    // All four analyzer traces of a cell use the same Wasm read per tick.
    if (i === lastCell) return lastValue;
    lastValue = source.getState(x, y);
    lastCell = i;
    return lastValue;
  }

  function interior(x: number, y: number) {
    return x >= 1 && x <= width && y >= 1 && y <= height;
  }

  function read(i: number) {
    if (!dirty || !events) return current[i];
    const x = i % stride, y = Math.floor(i / stride);
    return interior(x, y) ? readEvent(events, i, x, y) : current[i];
  }

  // Bind the address once. A signal can feed multiple monitors and the
  // analyzer, so retain its sampled bit until the next event step.
  function bitReader(pos: number, mask: number) {
    const x = pos % stride, y = Math.floor(pos / stride);
    // Held inputs can change between two samples of the same tick.
    if (!interior(x, y)) return () => Number((current[pos] & mask) !== 0);
    let seen = -1, value = 0;
    return () => {
      if (!dirty || !events) return Number((current[pos] & mask) !== 0);
      if (seen !== observation) {
        value = Number((readEvent(events, pos, x, y) & mask) !== 0);
        seen = observation;
      }
      return value;
    };
  }

  function startEvents() {
    if (!Engine || !compile) return;
    const tables = new BigUint64Array(memory.buffer, header, width * height);
    if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1)
      throw new Error("The Rust adapter requires little-endian typed arrays");
    events = new Engine(width, height, tables);
    compile = false;
    for (const side of ["up", "right", "down", "left"] as const) {
      const count = side === "up" || side === "down" ? width : height;
      for (let i = 1; i <= count; i++) {
        const {pos, delta, inward, out} = port(side, i);
        if (current[pos + delta] & inward) events.setInput(out, i, true);
      }
    }
  }

  function cell(x: number, y: number) {
    checkIndex(x, width);
    checkIndex(y, height);
    return y * stride + x;
  }

  function offset(x: number, y: number) {
    cell(x, y);
    return ((y - 1) * width + x - 1) * 8;
  }

  function pin(x: number, y: number, side: Side) {
    const pos = cell(x, y);
    switch (side) {
      case "up": return { pos, delta: -stride, out: 1, inward: 4 };
      case "right": return { pos, delta: 1, out: 2, inward: 8 };
      case "down": return { pos, delta: stride, out: 4, inward: 1 };
      case "left": return { pos, delta: -1, out: 8, inward: 2 };
      default: throw new RangeError("Unknown side");
    }
  }

  function port(side: Side, index: number) {
    const x = side === "left" ? 1 : side === "right" ? width : index;
    const y = side === "up" ? 1 : side === "down" ? height : index;
    return pin(x, y, side);
  }

  function advance(ticks: number) {
    if (compile) {
      try { startEvents(); }
      catch (error) {
        if (!onCompileError) throw error;
        useWat();
        Engine = undefined;
        onCompileError(error);
      }
    }
    if (events) {
      // The Rust ABI takes u32. Preserve the JS safe-integer contract.
      while (ticks > 0xffffffff) {
        events.stepN(0xffffffff);
        ticks -= 0xffffffff;
      }
      events.stepN(ticks);
      observation++;
      lastCell = -1;
      dirty = true;
      return;
    }
    changedCells = undefined;
    for (let i = 0; i < ticks; i++) {
      runtime.next(width, height, header, current.byteOffset, next.byteOffset);
      stateRevision++;
      [current, next] = [next, current];
    }
  }

  function useWat() {
    materialize();
    events?.free();
    events = undefined;
    compile = false;
  }

  function reindex() {
    runtime.indexLuts(header, occupied.byteOffset, occupied.length);
    layoutRevision++;
  }

  return {
    width, height,
    // Import into a new, unpublished circuit. Validation precedes activation.
    async loadFile(source: Blob) {
      if (source.size !== fileSize) throw new RangeError("Invalid file size");
      const codec = await loadBinary(memory);
      const target = new Uint8Array(memory.buffer, 0, fileSize);
      const chunk = 8 * 1024 * 1024;
      for (let offset = 0; offset < fileSize; offset += chunk) {
        target.set(new Uint8Array(await source.slice(offset, offset + chunk).arrayBuffer()), offset);
      }
      const shape = codec.validateInPlace(fileSize);
      if (shape.width !== width || shape.height !== height) throw new RangeError("Invalid dimensions");
      reindex();
    },
    async file() {
      const codec = await loadBinary(memory);
      const data = codec.sealInPlace(width, height);
      return new Blob([data as Uint8Array<ArrayBuffer>], {type:"application/octet-stream"});
    },
    // Copy rows without unpacking LUTs to JS BigInts during resize.
    copyTo(target: Uint8Array, cols: number, rows: number) {
      const n = Math.min(cols, width) * 8;
      for (let y = 0; y < Math.min(rows, height); y++) {
        const offset = y * width * 8;
        target.set(bytes.subarray(offset, offset + n), y * cols * 8);
      }
    },
    loadFrom(other: {copyTo(target: Uint8Array, cols: number, rows: number): void}) {
      other.copyTo(bytes, width, height);
      reindex();
    },
    // Read the active buffer once per paint. step() swaps its identity.
    get layoutRevision() { return layoutRevision; },
    get stateRevision() { materialize(); return stateRevision; },
    // Changes from the immediately preceding state revision, when available.
    get changes(): Readonly<Uint32Array> | undefined { materialize(); return changedCells; },
    get states(): Readonly<Uint8Array> { materialize(); return current; },
    get eventMode() { return compile || !!events; },
    selectWat() {
      useWat();
      Engine = undefined;
    },
    selectEvents(factory: EventFactory) {
      if (events || compile) return true;
      Engine = factory;
      // Only the interior must be LOW. startEvents replays held inputs.
      for (let y = 1; y <= height; y++) {
        const row = y * stride + 1;
        if (current.subarray(row, row + width).some(Boolean)) return false;
      }
      compile = true;
      return true;
    },
    dispose() { events?.free(); events = undefined; },
    get occupied(): Readonly<Uint8Array> { return occupied; },
    getLut(x: number, y: number) {
      return luts.getBigUint64(offset(x, y), true);
    },
    setLut(x: number, y: number, lut: bigint) {
      if (typeof lut !== "bigint" || lut < 0n || lut > 0xffffffffffffffffn) {
        throw new RangeError("Expected a u64 LUT");
      }
      const pos = offset(x, y);
      if (luts.getBigUint64(pos,true) === lut) return;
      if (events) {
        // The event compiler assumes initial LOW. Continue arbitrary edited
        // states in the dense runtime until reset instead of losing pulses.
        useWat();
      }
      luts.setBigUint64(pos, lut, true);
      const active = Number(lut !== 0n);
      occupied[pos / 8] = active;
      layoutRevision++;
    },
    getState(x: number, y: number) {
      return read(cell(x, y));
    },
    getInputs(x: number, y: number) {
      const i = cell(x, y);
      return packInputs(read(i - stride), read(i + 1), read(i + stride), read(i - 1));
    },
    setInput(side: Side, index: number, high: boolean) {
      const { pos, delta, inward, out } = port(side, index);
      events?.setInput(out, index, high);
      // Keep held inputs identical across buffer swaps.
      current[pos + delta] = next[pos + delta] = high ? inward : 0;
    },
    getOutput(side: Side, index: number) {
      const { pos, out } = port(side, index);
      return (read(pos) & out) !== 0;
    },
    outputReader(side: Side, index: number) {
      const {pos, out} = port(side, index);
      return bitReader(pos, out);
    },
    cellReaders(x: number, y: number, side: Side) {
      const {pos, delta, inward, out} = pin(x, y, side);
      return {input: bitReader(pos + delta, inward), output: bitReader(pos, out)};
    },
    step() { advance(1); },
    stepN(ticks: number) {
      if (!Number.isSafeInteger(ticks) || ticks < 0) throw new RangeError("Invalid tick count");
      if (ticks) advance(ticks);
    },
    reset() {
      changedCells = undefined;
      stateRevision++;
      events?.free();
      events = undefined;
      dirty = false;
      compile = !!Engine;
      current.fill(0);
      next.fill(0);
    },
  };
}

export type Circuit = Awaited<ReturnType<typeof createCircuit>>;
