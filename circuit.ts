import { loadRuntime } from "@neknaj/ncg2dlut-wat";
import { chunkSize, headerSize as header, readImage, writeImage, type FileJob, type FileMessage, type FileResult } from "./file-image.ts";
import {eventSession, yieldTask} from "./background.ts";
import {gatherLuts, occupiedIndices, scatterLuts} from "./layout-transfer.ts";
import type {EventFactory, Events, Frame} from "./event-frame.ts";
import type {Rect} from "./selection.ts";
export {loadEvents} from "./event-frame.ts";

export type Side = "up" | "right" | "down" | "left";
export type SignalReader = (() => number) & {probe?: {x:number; y:number; mask:number}};

// A full observer can read the board on every tick. An analyzer can
// instead read only its selected cells until the final board is ready.
type Observer = (() => void) | {
  points: Uint16Array;
  // All earlier ticks are available together. The final tick always
  // comes from the committed board, including after a Worker fallback.
  // Return true when the observer has consumed all earlier samples.
  samples?(values:Uint8Array, ticks:number): boolean | void;
  record(values?:Uint8Array, offset?:number, remaining?:number): void;
};

export function packInputs(up: number, right: number, down: number, left: number) {
  return ((up & 4) >> 2) | ((right & 8) >> 2) | ((down & 1) << 2) | ((left & 2) << 2);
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
  const fileSize = header + lutSize;
  const total = fileSize + 2 * size + width * height;
  if (total > 2 ** 32) throw new RangeError("Circuit exceeds wasm32 memory");

  const memory = new WebAssembly.Memory({ initial: Math.ceil(total / 65536) });
  const runtime = await loadRuntime(memory);
  const luts = new DataView(memory.buffer, header, lutSize);
  const bytes = new Uint8Array(memory.buffer, header, lutSize);
  let layoutRevision = 0, stateRevision = 0, pairedRevision = -1;
  let indexedRevision = 0, indexedCount: number | undefined = 0;
  let editedCell: number | undefined;
  let changedCells: Uint32Array | undefined;
  let rowActivity: {revision:number; rows:Uint8Array} | undefined;
  const occupied = new Uint8Array(memory.buffer, fileSize + 2 * size, width * height);
  // A sparse layout can be copied or projected without reading every empty
  // page in Wasm memory. Bound the extra index even on a fully wired board.
  const siteLimit = 8192;
  const trackSites = occupied.length > 1048576;
  let sites = trackSites ? new Set<number>() : undefined;
  function sparseLayout() {
    return sites && gatherLuts(bytes,sites,sites.size);
  }
  function indexSites(start: number, length: number) {
    if (!sites) return;
    const part = occupied.subarray(start,start+length);
    for (const i of occupiedIndices(part)) {
      if (sites.size === siteLimit) { sites = undefined; return; }
      sites.add(start+i);
    }
  }
  const stateA = new Uint8Array(memory.buffer, fileSize, size);
  const stateB = new Uint8Array(memory.buffer, fileSize + size, size);
  let current: Uint8Array = stateA, next: Uint8Array = stateB;
  // Reset always reuses A. A transferred Worker snapshot can replace
  // current without ever writing the interior of either local buffer.
  // A held input can change again while A is not the displayed buffer.
  // Remember every ghost cell that was HIGH, including released inputs.
  const inputWrites = trackSites ? new Set<number>() : undefined;
  let firstWriteLayout: number | undefined;
  function markWrite(target: Uint8Array) {
    if (inputWrites && target === stateA) firstWriteLayout ??= layoutRevision;
  }

  function clearStates() {
    if (!inputWrites) {
      stateA.fill(0);
      stateB.fill(0);
      return;
    }
    if (firstWriteLayout !== undefined) {
      // With a fixed layout every zero LUT has always produced LOW.
      // An edit may have removed cells whose last output was HIGH.
      if (sites && firstWriteLayout === layoutRevision) {
        for (const i of sites) stateA[i + 2 * Math.floor(i / width) + width + 3] = 0;
      } else stateA.fill(0);
      firstWriteLayout = undefined;
    }
    // WAT and staged snapshots overwrite B's entire interior before
    // exposing it. Only the held boundary inputs survive those writes.
    for (const p of inputWrites) stateA[p] = stateB[p] = 0;
    inputWrites.clear();
  }

  let events: Events | undefined;
  let remote: ReturnType<typeof eventSession> | undefined;
  type Pending = [Side,number,boolean][];
  let pending: Pending | undefined;
  let compile = !!Engine, dirty = false, initial = true;
  let lastCell = -1, lastValue = 0;
  let observation = 0;

  function apply(changes: Uint32Array, from=0, to=changes.length) {
    if (from < to) markWrite(current);
    for (let k=from; k<to; k++) {
      const change=changes[k], i=change>>>4;
      current[i + 2 * Math.floor(i / width) + width + 3] = change & 15;
    }
  }

  // Only overview rendering and live edits need a complete padded frame.
  function materialize() {
    if (!dirty || !events) return;
    const changes = events.takeChanges?.();
    if (changes) {
      if (changes.length) {
        stateRevision++;
        changedCells = changes;
      }
      apply(changes);
      dirty = false;
      return;
    }
    changedCells = undefined;
    stateRevision++;
    markWrite(current);
    if (!events.paddedSnapshot?.(current)) {
      const state = events.snapshot();
      for (let y = 0; y < height; y++) {
        current.set(state.subarray(y * width, (y + 1) * width), (y + 1) * stride + 1);
      }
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
  function bitReader(pos: number, mask: number): SignalReader {
    const x = pos % stride, y = Math.floor(pos / stride);
    // Held inputs can change between two samples of the same tick.
    if (!interior(x, y)) return () => Number((current[pos] & mask) !== 0);
    let seen = -1, value = 0;
    const read = () => {
      if (!dirty || !events) return Number((current[pos] & mask) !== 0);
      if (seen !== observation) {
        value = Number((readEvent(events, pos, x, y) & mask) !== 0);
        seen = observation;
      }
      return value;
    };
    read.probe={x,y,mask};
    return read;
  }

  function startEvents() {
    if (!Engine || !compile) return;
    const tables = new BigUint64Array(memory.buffer, header, width * height);
    if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1)
      throw new Error("The Rust adapter requires little-endian typed arrays");
    events = new Engine(width, height, tables);
    compile = false;
    replayInputs(events);
  }

  function replayInputs(engine: Pick<Events,"setInput">) {
    for (const side of ["up", "right", "down", "left"] as const) {
      const count = side === "up" || side === "down" ? width : height;
      for (let i = 1; i <= count; i++) {
        const {pos, delta, inward, out} = port(side, i);
        if (current[pos + delta] & inward) engine.setInput(out, i, true);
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

  function stepped() {
    observation++;
    lastCell = -1;
    dirty = true;
  }

  function advance(ticks: number) {
    if (pending) throw new Error("A tick is already in progress");
    if (remote) useWat();
    initial = false;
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
      stepped();
      return;
    }
    changedCells = undefined;
    // Multiple synchronous ticks may write both buffers.
    markWrite(stateA);
    for (let i = 0; i < ticks; i++) {
      runtime.next(width, height, header, current.byteOffset, next.byteOffset);
      stateRevision++;
      [current, next] = [next, current];
    }
  }

  function setInput(side: Side, index: number, high: boolean) {
    const {pos, delta, inward, out}=port(side,index);
    // Never change an input in the middle of a row sweep or a batch.
    if (pending) { pending.push([side,index,high]); return; }
    if (!!current[pos + delta] === high) return;
    events?.setInput(out,index,high);
    remote?.setInput(out,index,high);
    if (high) inputWrites?.add(pos + delta);
    current[pos + delta] = next[pos + delta] = high ? inward : 0;
  }

  function finishBatch() {
    const queue=pending;
    pending=undefined;
    if (queue) for (const [side,index,high] of queue) setInput(side,index,high);
  }

  // The worker transfers a complete padded board into its own ArrayBuffer.
  // Copy it into Wasm memory only when a WAT tick will need that pointer.
  function restoreWatBuffer() {
    if (current.buffer===memory.buffer) return;
    const target=next===stateA ? stateB : stateA;
    markWrite(target);
    target.set(current);
    current=target;
  }

  function useWat() {
    remote?.dispose();
    remote=undefined;
    materialize();
    events?.free();
    events = undefined;
    compile = false;
    restoreWatBuffer();
    finishBatch();
  }

  function beginEdit() {
    if (events || remote) {
      // Continue a live circuit from its last complete tick. The event
      // compiler can restart immediately only for an initial LOW board.
      useWat();
      if (initial) compile=!!Engine;
    } else if (pending) finishBatch();
  }

  // Editor rectangles have a zero-based origin. Copy into independent
  // packed rows, so undo never retains a reference to the active Wasm heap.
  function checkArea({x,y,w,h}:Rect) {
    checkIndex(x+1,width);
    checkIndex(y+1,height);
    checkIndex(w,width-x);
    checkIndex(h,height-y);
  }

  function captureRect(area:Rect) {
    checkArea(area);
    const {x,y,w,h}=area;
    const result=new BigUint64Array(w*h);
    const dest=new Uint8Array(result.buffer);
    if (w===width) dest.set(bytes.subarray(y*width*8,(y+h)*width*8));
    else for (let row=0;row<h;row++) {
      const start=((y+row)*width+x)*8;
      dest.set(bytes.subarray(start,start+w*8),row*w*8);
    }
    return result;
  }

  function replaceRect(area:Rect, luts:BigUint64Array) {
    checkArea(area);
    const {x,y,w,h}=area;
    if (luts.length!==w*h) throw new RangeError("Invalid selection length");
    const source=new Uint8Array(luts.buffer,luts.byteOffset,luts.byteLength);
    const first=y*width+x;
    // Equal rectangles leave a live event simulation intact.
    const before=new Uint32Array(bytes.buffer,bytes.byteOffset,bytes.length/4);
    const after=new Uint32Array(source.buffer,source.byteOffset,source.length/4);
    let changed=false;
    for (let j=0;j<h && !changed;j++) {
      const start=2*(first+j*width);
      for (let k=0;k<2*w;k++) {
        if (before[start+k]!==after[2*j*w+k]) { changed=true; break; }
      }
    }
    if (!changed) return false;
    beginEdit();
    // Commit every row before the next simulation tick. Rebuild the
    // occupancy index in Wasm only for the modified part of the board.
    if (sites) for (const i of sites) {
      if (i>=y*width && i<(y+h)*width && i%width>=x && i%width<x+w) sites.delete(i);
    }
    const span=w===width ? w*h : w;
    for (let k=0, dest=first; k<luts.length; k+=span,dest+=width) {
      bytes.set(source.subarray(k*8,(k+span)*8),dest*8);
      const count=runtime.indexLuts(header+dest*8,occupied.byteOffset+dest,span);
      if (count) {
        if (sites && sites.size+count>siteLimit) sites=undefined;
        else indexSites(dest,span);
      }
    }
    editedCell=w*h===1 ? first : undefined;
    layoutRevision++;
    return true;
  }

  // A sub-grid has the same stride as the board. Shift the state pointers
  // to use the adjacent rows as ghosts and swap only after the final row.
  async function sweep(batch:Pending) {
    markWrite(next);
    const rows=Math.max(1,Math.floor(262144/width));
    let start=performance.now();
    for (let y=0;y<height;y+=rows) {
      runtime.next(width,Math.min(height-y,rows),header+y*width*8,
        current.byteOffset+y*stride,next.byteOffset+y*stride);
      if (y+rows<height && performance.now()-start>=3) {
        await yieldTask();
        if (pending!==batch) return false;
        start=performance.now();
      }
    }
    return true;
  }

  // Stage a large snapshot in the spare buffer, keeping the last complete
  // tick available to the editor while rows are copied.
  async function stage(snapshot:Uint8Array, batch:Pending) {
    markWrite(next);
    let start=performance.now();
    for (let y=0;y<height;y++) {
      next.set(snapshot.subarray(y*width,(y+1)*width),(y+1)*stride+1);
      if ((y&63)===63 && performance.now()-start>=3) {
        await yieldTask();
        if (pending!==batch) return;
        start=performance.now();
      }
    }
  }

  function swap(padded?:Uint8Array, rows?:Uint8Array) {
    if (current.buffer!==memory.buffer) remote?.recycle(current,
      rowActivity?.revision===stateRevision ? rowActivity.rows : undefined);
    if (padded) current=padded;
    else {
      current=next;
      next=next===stateA ? stateB : stateA;
    }
    changedCells=undefined;
    stateRevision++;
    rowActivity=rows && {revision:stateRevision,rows};
    initial=false;
  }

  function replay(frame:Frame, observer?:Observer) {
    const {changes,ends,snapshot,samples}=frame;
    const padded=frame.padded ? snapshot : undefined;
    if (samples && typeof observer==="object") {
      if (observer.samples?.(samples,frame.ticks-1)!==true) {
        const stride=observer.points.length/2;
        for (let t=0;t<frame.ticks-1;t++) observer.record(samples,t*stride,frame.ticks-1-t);
      }
    }
    if (ends) {
      if (typeof observer!=="function") throw new Error("Missing transition observer");
      let from=0;
      for (let i=0;i<ends.length;i++) {
        apply(changes,from,ends[i]);
        from=ends[i];
        if (snapshot && i===ends.length-1) swap(padded,frame.activeRows);
        observer();
      }
    } else if (snapshot) swap(padded,frame.activeRows);
    else apply(changes);
    if (!snapshot && changes.length) {
      changedCells=changes;
      stateRevision++;
    }
    initial=false;
    pairedRevision=frame.paired ? stateRevision : -1;
    if (typeof observer==="object") observer.record();
    return frame.ticks;
  }

  async function stepFrame(limit:number,budget:number,observer?:Observer) {
    if (!Number.isSafeInteger(limit) || limit<0 || limit>65535) throw new RangeError("Invalid frame limit");
    if (!limit) return 0;
    if (pending) throw new Error("A tick is already in progress");
    lifetime.signal.throwIfAborted();
    const batch:Pending=[];
    pending=batch;
    try {
      if (compile || remote) {
        let frame:Frame | undefined;
        try {
          if (!remote) {
            remote=eventSession(width,height,bytes,sparseLayout());
            compile=false;
            replayInputs(remote);
          }
          frame=await remote.run(limit,budget,typeof observer==="object" ? observer.points : !!observer);
        } catch (error) {
          if (pending!==batch) return 0;
          remote?.dispose();
          remote=undefined;
          compile=false;
          Engine=undefined;
          restoreWatBuffer();
          if (!onCompileError) throw error;
          onCompileError(error);
        }
        if (frame) {
          if (pending!==batch) return 0;
          if (frame.snapshot && !frame.padded) await stage(frame.snapshot,batch);
          return pending===batch ? replay(frame,observer) : 0;
        }
      }
      if (events) {
        // A circuit previously stepped synchronously already has a local
        // engine. Preserve its live state until reset.
        events.stepN(1);
        stepped();
      } else {
        // This also completes the requested tick after a worker error.
        if (!await sweep(batch) || pending!==batch) return 0;
        swap();
      }
      if (typeof observer==="object") observer.record();
      else observer?.();
      return 1;
    } finally {
      if (pending===batch) finishBatch();
    }
  }

  // Counts supplied by the codec belong to one complete layout only.
  function indexed(count: number | undefined) {
    editedCell = undefined;
    layoutRevision++;
    indexedRevision = layoutRevision;
    indexedCount = count;
  }

  function reindex() {
    const count = runtime.indexLuts(header, occupied.byteOffset, occupied.length);
    sites = trackSites && count <= siteLimit ? new Set() : undefined;
    if (count) indexSites(0,occupied.length);
    indexed(count);
  }

  const lifetime = new AbortController();

  // A resize can span several UI tasks. The old circuit stays live until
  // the new one is complete. Never combine rows from different edits.
  async function visitRange(first: number, end: number, visit: (i: number) => boolean, signal?: AbortSignal) {
    const version = layoutRevision;
    let start = performance.now();
    for (let i=first; i<end; i++) {
      if (visit(i)) return true;
      if ((i & 15) === 15 && i+1 < end && performance.now()-start >= 3) {
        await yieldTask();
        lifetime.signal.throwIfAborted();
        signal?.throwIfAborted();
        if (layoutRevision !== version) throw new Error("回路を編集中のため、サイズ変更を中止しました。");
        start = performance.now();
      }
    }
    return false;
  }

  async function copyRows(target: Uint8Array, index: Uint8Array, cols: number, rows: number, signal: AbortSignal,
      indexRange?: (start: number, length: number) => void) {
    if (sites) {
      const positions = [...sites];
      await visitRange(0,positions.length,k => {
        const pos = positions[k], y = Math.floor(pos/width), x = pos%width;
        if (x < cols && y < rows) {
          const dest = y*cols+x;
          target.set(bytes.subarray(pos*8,pos*8+8),dest*8);
          index[dest] = 1;
          indexRange?.(dest,1);
        }
        return false;
      },signal);
      return;
    }
    const span = Math.min(cols,width);
    await visitRange(0,Math.min(rows,height),y => {
      // The destination starts empty. Skip empty rows and blank margins,
      // and carry the occupancy index along with the unchanged LUTs.
      const start = y*width;
      const used = occupied.subarray(start,start+span);
      const left = used.indexOf(1);
      if (left < 0) return false;
      const right = used.lastIndexOf(1)+1;
      const dest = y*cols+left;
      target.set(bytes.subarray((start+left)*8,(start+right)*8),dest*8);
      index.set(used.subarray(left,right),dest);
      indexRange?.(dest,right-left);
      return false;
    },signal);
  }
  async function transferFile(source?: Blob) {
    const {signal} = lifetime;
    signal.throwIfAborted();
    if (fileSize < chunkSize || typeof Worker === "undefined") return;
    const revision = layoutRevision;
    let worker: Worker;
    try {
      worker = new Worker(new URL("./file-worker.ts", import.meta.url), {type:"module"});
    } catch {
      return;
    }
    let cancel: () => void = () => {};
    try {
      return await new Promise<FileResult | undefined>((resolve,reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, {once:true});
        let started = false;
        worker.onerror = event => {
          // A browser may expose Worker but block module workers at startup.
          if (!started) { event.preventDefault(); resolve(undefined); }
          else reject(new Error(event.message));
        };
        worker.onmessageerror = () => reject(new Error("ファイルの転送に失敗しました。"));
        worker.onmessage = ({data}: MessageEvent<FileMessage>) => {
          started = true;
          if (data.kind === "error") return reject(data.error);
          if (!source && layoutRevision !== revision)
            return reject(new Error("保存中に回路が変更されたため、保存を中止しました。"));
          if (data.kind === "done") {
            if (data.entries && layoutRevision!==revision)
              return reject(new Error("読み込み中に回路が変更されたため、読み込みを中止しました。"));
            return resolve(data);
          }
          try {
            const {kind,offset,chunk} = data;
            const target = kind === "index" ? occupied : bytes;
            const part = target.subarray(offset,offset+chunk.length);
            if (kind === "save") {
              // Simulation can continue, but every LUT chunk must come
              // from the same version of the circuit.
              chunk.set(part);
            } else {
              part.set(chunk.subarray(0,part.length));
              if (kind === "load" && data.occupiedCount===occupied.length) {
                // Each LUT chunk covers a whole number of cells. Bound
                // the fill by the same chunk instead of blocking on 64 MiB.
                occupied.fill(1,offset/8,(offset+part.length)/8);
                sites=undefined;
              } else if (kind === "index" && trackSites) {
                if (!offset) sites = (data.occupiedCount ?? 0)>siteLimit ? undefined : new Set();
                indexSites(offset,part.length);
              }
            }
            worker.postMessage(chunk,[chunk.buffer]);
          } catch (error) { reject(error); }
        };
        const job: FileJob = {width,height,source};
        // Omitted cells are zero only on a new board. Replacing an
        // existing layout still transfers every cell, including clears.
        if (source) {
          if (!revision && sites) job.sparseLimit = siteLimit;
        } else job.entries = sparseLayout();
        worker.postMessage(job, job.entries ? [job.entries.buffer] : []);
      });
    } finally {
      signal.removeEventListener("abort",cancel);
      worker.terminate();
    }
  }

  return {
    width, height,
    // Import into a new, unpublished circuit. Validation precedes activation.
    async loadFile(source: Blob) {
      if (source.size !== fileSize) throw new RangeError("Invalid file size");
      const loaded = await transferFile(source);
      if (loaded) {
        if (loaded.entries) {
          const positions = new Set<number>();
          scatterLuts(bytes,loaded.entries,i=>{ occupied[i]=1; positions.add(i); });
          sites=positions;
        }
        indexed(loaded.occupiedCount);
      } else {
        await readImage(memory,source,width,height,lifetime.signal);
        reindex();
      }
    },
    async file() {
      const result = await transferFile();
      return result?.file ?? writeImage(memory,width,height);
    },
    // Keep the snapshot independent of subsequent edits and runtime state.
    // The history codec writes its 64-byte header on the private copy.
    captureLayout() {
      return new Uint8Array(memory.buffer,0,fileSize).slice();
    },
    loadLayout(image: Uint8Array) {
      if (image.length !== fileSize) throw new RangeError("Invalid layout size");
      bytes.set(image.subarray(header));
      reindex();
    },
    wouldClip(cols: number, rows: number) {
      if (sites) {
        for (const i of sites) if (i%width >= cols || i >= rows*width) return true;
        return false;
      }
      const first = cols < width ? 0 : rows;
      return visitRange(first,height,y => {
        const offset = y*width + (y < rows ? cols : 0);
        return occupied.subarray(offset,(y+1)*width).includes(1);
      });
    },
    copyRows,
    async resizeFrom(other: {copyRows: typeof copyRows}) {
      if (layoutRevision) throw new Error("Resize requires a new circuit");
      await other.copyRows(bytes,occupied,width,height,lifetime.signal,trackSites ? indexSites : undefined);
      lifetime.signal.throwIfAborted();
      layoutRevision++;
    },
    // Read the active buffer once per paint. step() swaps its identity.
    get layoutRevision() { return layoutRevision; },
    // A consumer that missed any edit must rebuild its view in full.
    get editedCell() { return editedCell; },
    get stateRevision() { materialize(); return stateRevision; },
    // Changes from the immediately preceding state revision, when available.
    get changes(): Readonly<Uint32Array> | undefined { materialize(); return changedCells; },
    get activeRows(): Readonly<Uint8Array> | undefined {
      materialize();
      return rowActivity?.revision===stateRevision ? rowActivity.rows : undefined;
    },
    // Live view, valid until the next update. The worker can reuse a
    // retired frame once the renderer has switched to the new board.
    get states(): Readonly<Uint8Array> { materialize(); return current; },
    get eventMode() { return compile || !!events || !!remote; },
    selectWat() {
      useWat();
      Engine = undefined;
    },
    selectEvents(factory: EventFactory) {
      if (events || compile || remote) return true;
      Engine = factory;
      // New and reset circuits are LOW by construction. Only a live WAT
      // switch needs to inspect the interior. Held inputs are replayed later.
      if (!initial) {
        const view = new DataView(current.buffer, current.byteOffset, current.byteLength);
        for (let y = 1; y <= height; y++) {
          let i = y * stride + 1;
          const end = i + width;
          for (; i <= end - 4; i += 4) if (view.getUint32(i)) return false;
          for (; i < end; i++) if (current[i]) return false;
        }
      }
      finishBatch();
      compile = true;
      return true;
    },
    dispose() {
      lifetime.abort();
      pending=undefined;
      remote?.dispose();
      remote=undefined;
      events?.free();
      events=undefined;
    },
    get occupiedCount() { return indexedRevision === layoutRevision ? indexedCount : sites?.size; },
    get occupied(): Readonly<Uint8Array> { return occupied; },
    get occupiedSites(): ReadonlySet<number> | undefined { return sites; },
    // While the worker reuses a verified phase, the identity of its
    // transferred board also identifies the unchanged interior.
    get phaseKey():object | undefined {
      return remote && pairedRevision===stateRevision ? current : undefined;
    },
    get initialLow() { return initial; },
    captureRect, replaceRect,
    getLut(x: number, y: number) {
      return luts.getBigUint64(offset(x, y), true);
    },
    setLut(x: number, y: number, lut: bigint) {
      if (typeof lut !== "bigint" || lut < 0n || lut > 0xffffffffffffffffn) {
        throw new RangeError("Expected a u64 LUT");
      }
      const pos = offset(x, y);
      if (luts.getBigUint64(pos,true) === lut) return;
      beginEdit();
      luts.setBigUint64(pos, lut, true);
      const active = Number(lut !== 0n);
      occupied[pos / 8] = active;
      if (sites) {
        if (!active) sites.delete(pos/8);
        else if (sites.add(pos/8).size > siteLimit) sites = undefined;
      }
      editedCell = pos/8;
      layoutRevision++;
    },
    getState(x: number, y: number) {
      return read(cell(x, y));
    },
    getInputs(x: number, y: number) {
      const i = cell(x, y);
      return packInputs(read(i - stride), read(i + 1), read(i + stride), read(i - 1));
    },
    setInput,
    stepFrame,
    getOutput(side: Side, index: number) {
      const { pos, out } = port(side, index);
      return (read(pos) & out) !== 0;
    },
    outputReader(side: Side, index: number) {
      const {pos, out} = port(side, index);
      return bitReader(pos, out);
    },
    inputReader(side: Side, index: number) {
      const {pos, delta, inward} = port(side,index);
      return bitReader(pos+delta,inward);
    },
    cellReaders(x: number, y: number, side: Side) {
      const {pos, delta, inward, out} = pin(x, y, side);
      return {input: bitReader(pos + delta, inward), output: bitReader(pos, out)};
    },
    step() { advance(1); },
    get canSample() { return !!events?.stepSamples && !pending; },
    stepSamples(ticks:number, points:Uint16Array) {
      if (pending || !events?.stepSamples) throw new Error("Synchronous sampling unavailable");
      const values=events.stepSamples(ticks,points);
      if (ticks) stepped();
      return values;
    },
    stepN(ticks: number) {
      if (!Number.isSafeInteger(ticks) || ticks < 0) throw new RangeError("Invalid tick count");
      if (ticks) advance(ticks);
    },
    reset() {
      pending=undefined;
      remote?.dispose();
      remote=undefined;
      initial = true;
      changedCells = undefined;
      stateRevision++;
      events?.free();
      events = undefined;
      dirty = false;
      compile = !!Engine;
      current=stateA;
      next=stateB;
      clearStates();
    },
  };
}

export type Circuit = Awaited<ReturnType<typeof createCircuit>>;
