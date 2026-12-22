export const sides = "URDL";
export const automatic = [...sides].map(d => "s" + d);
export const sampleLimit = 512;
export const defaultCount = 32;
export const ioPageSize = 64;

// Keep the signal ID independent of its alias. A doubled ! is literal.
export function splitLabels(settings = "") {
  const [base, ...pairs] = settings.slice(0, 32768).split("!");
  const labels = new Map<string,string>();
  for (let i = 0; i < pairs.length && labels.size < 512; i++) {
    const pair = pairs[i], colon = pair.indexOf(":");
    if (colon < 1) continue;
    const id = pair.slice(0,colon);
    let name = pair.slice(colon+1);
    while (pairs[i+1] === "" && i+2 < pairs.length) {
      name += "!" + pairs[i+2];
      i += 2;
    }
    if (/^[io](?:[URDL][1-9]\d{0,3}|[1-9]\d{0,3}-[1-9]\d{0,3}[URDL])$/.test(id)
        && name && name.length <= 32) labels.set(id,name);
  }
  return {base,labels};
}

export function labelSuffix(labels:Map<string,string>) {
  return [...labels].map(([id,name])=>"!" + id + ":" + name.replaceAll("!","!!")).join("");
}

// Retain exactly one value per tick, including edits while paused.
export class Samples {
  private readonly data = new Uint8Array(sampleLimit);
  private head = 0;
  private last = 0;
  private run = 0;
  revision = 0;
  length = 0;

  clear() {
    this.length = 0;
    this.head = 0;
    this.run = 0;
    this.revision++;
  }

  record(value: number, replace = false) {
    // Appending an identical value to a full, constant window leaves
    // every relative tick unchanged. The absolute tick lives in waves.
    if (this.run === sampleLimit && value === this.last) return;
    if (replace && this.length) {
      if (value === this.last) return;
      this.data[(this.head + this.length - 1) % sampleLimit] = value;
      this.run = 1;
    } else {
      if (this.length < sampleLimit) {
        this.data[this.length++] = value;
      } else {
        this.data[this.head] = value;
        this.head = (this.head + 1) % sampleLimit;
      }
      this.run = value === this.last ? this.run + 1 : 1;
    }
    this.last = value;
    this.revision++;
  }

  // A complete batch replaces the ring. Transpose its column in two
  // contiguous runs so the inner loop needs no wrap or capacity checks.
  replaceWindow(matrix:Uint8Array, start:number, stride:number,
      slot:number | undefined, maskOrInput:number) {
    if (slot===undefined) {
      if (this.run===sampleLimit && this.last===maskOrInput) return;
      this.data.fill(maskOrInput);
      this.last=maskOrInput;
      this.run=sampleLimit;
    } else {
      if (!stride || slot<0 || slot>=stride) throw new RangeError("Invalid probe column");
      let i=0;
      let changed=Number(this.head!==0 || this.length!==sampleLimit);
      for (let pos=start+slot;pos<matrix.length;pos+=stride) {
        const bit=Number((matrix[pos]&maskOrInput)!==0);
        changed|=this.data[i]^bit;
        this.data[i++]=bit;
      }
      for (let pos=slot;pos<start;pos+=stride) {
        const bit=Number((matrix[pos]&maskOrInput)!==0);
        changed|=this.data[i]^bit;
        this.data[i++]=bit;
      }
      if (!changed) return;
      this.last=this.data[sampleLimit-1];
      this.run=1;
      while (this.run<sampleLimit && this.data[sampleLimit-1-this.run]===this.last) this.run++;
    }
    this.length=sampleLimit;
    this.head=0;
    this.revision++;
  }

  // Chronological snapshot for protocol decoders, including ring wrap.
  snapshot() {
    if (!this.head) return this.data.slice(0, this.length);
    const result = new Uint8Array(this.length);
    result.set(this.data.subarray(this.head));
    result.set(this.data.subarray(0, this.head), this.length - this.head);
    return result;
  }

  at(index: number) {
    if (index < 0) index += this.length;
    if (index >= 0 && index < this.length) return this.data[(this.head + index) % sampleLimit];
  }
}

// The history advances on every tick. A complete period can leave the
// visible part of the waveform identical to the previous frame.
export class WaveView {
  readonly values = new Uint8Array(sampleLimit);
  length = 0;

  update(history:Samples, count:number) {
    const n = Math.min(count,history.length);
    const start = history.length-n;
    let changed = n!==this.length;
    for (let i=0;i<n;i++) {
      const value = history.at(start+i)!;
      if (this.values[i]!==value) {
        this.values[i]=value;
        changed=true;
      }
    }
    this.length=n;
    return changed;
  }
}

type ProbeTrigger = {
  slot:number; mask:number; edge:string; previous:number; after:number;
  // Elapsed ticks since the first matching edge, including discarded ticks.
  age?:number;
};

// Scan the watched bit before writing the ring. The simulation and devices
// advance through the whole block even when acquisition ends partway through.
function retained(trigger:ProbeTrigger, ticks:number, stride:number, values:Uint8Array) {
  if (trigger.age===undefined) {
    let offset=trigger.slot;
    for (let i=0;i<ticks;i++,offset+=stride) {
      const next=Number((values[offset]&trigger.mask)!==0);
      if (next===trigger.previous) continue;
      const hit=triggered(trigger.edge,trigger.previous,next);
      trigger.previous=next;
      if (hit) {
        trigger.age=ticks-i-1;
        break;
      }
    }
  } else trigger.age+=ticks;
  if (trigger.age===undefined || trigger.age<=trigger.after) return ticks;
  return Math.max(0,ticks-(trigger.age-trigger.after));
}

// One frame can contain many small synchronous Wasm calls.
export class ProbeWindow {
  readonly points:Uint16Array;
  trigger?:ProbeTrigger;
  private readonly data:Uint8Array;
  private readonly stride:number;
  private next=0;
  private length=0;

  constructor(points:Uint16Array) {
    this.points=points;
    this.stride=points.length/2;
    this.data=new Uint8Array(this.stride*sampleLimit);
  }

  clear(trigger?:ProbeTrigger) {
    this.next=this.length=0;
    this.trigger=trigger;
  }

  append(ticks:number, values:Uint8Array) {
    if (this.stride*ticks!==values.length) throw new Error("Probe count mismatch");
    if (this.trigger) {
      ticks=retained(this.trigger,ticks,this.stride,values);
      if (!ticks) return;
      if (ticks*this.stride<values.length) values=values.subarray(0,ticks*this.stride);
    }
    this.length=Math.min(sampleLimit,this.length+ticks);
    if (!this.stride) return;
    if (values.length>=this.data.length) {
      this.data.set(values.subarray(values.length-this.data.length));
      this.next=0;
      return;
    }
    const tail=this.data.length-this.next;
    if (values.length<=tail) this.data.set(values,this.next);
    else {
      this.data.set(values.subarray(0,tail),this.next);
      this.data.set(values.subarray(tail));
    }
    this.next=(this.next+values.length)%this.data.length;
  }

  // A boundary input is held throughout a synchronous batch.
  replay(samples:Samples, slot:number | undefined, maskOrInput:number) {
    if (this.length===sampleLimit) {
      samples.replaceWindow(this.data,this.next,this.stride,slot,maskOrInput);
      return;
    }
    if (slot===undefined) {
      for (let k=0;k<this.length;k++) samples.record(maskOrInput);
      return;
    }
    for (let k=0,i=slot;k<this.length;k++,i+=this.stride)
      samples.record(Number((this.data[i]&maskOrInput)!==0));
  }
}

// Positional IDs stay independent of display language and current grid stride.
export function cellIndex(pos: string, width: number, height: number) {
  if (!/^[1-9]\d{0,3}-[1-9]\d{0,3}$/.test(pos)) return;
  const [x, y] = pos.split("-").map(Number);
  if (x <= width && y <= height) return (y - 1) * width + x - 1;
}

export function readAnalyzer(value: string | null | undefined, width: number, height: number) {
  // Bound the number of DOM rows a shared link can request.
  const [version, count, cell, flags, trigger, ...ids] =
    value && value.length <= 8192 ? value.split(".") : [];
  const valid = version === "1" && /^\d{1,3}$/.test(count) &&
    +count >= 4 && +count <= sampleLimit && /^[0-7]$/.test(flags) &&
    /^[rfb]/.test(trigger) && ids.length <= 512;
  const order = new Set<string>();
  const unpinned = new Set<string>();
  let page = 0, after = 0;
  const boundary = (id:string) => /^[io][URDL][1-9]\d{0,3}$/.test(id) &&
    Number(id.slice(2)) <= ("UD".includes(id[1]) ? width : height);
  if (valid) for (const part of ids) {
    if (/^p\d{1,4}$/.test(part)) { page = Number(part.slice(1)); continue; }
    if (/^t\d{1,3}$/.test(part)) { after = Math.min(sampleLimit-1, Number(part.slice(1))); continue; }
    const auto = part.startsWith("a");
    const id = auto ? part.slice(1) : part;
    if (auto && !boundary(id)) continue;
    if (auto) unpinned.add(id);
    if (automatic.includes(id)) order.add(id);
    if (boundary(id)) order.add(id);
    if (/^[io].+[URDL]$/.test(id) && cellIndex(id.slice(1,-1), width, height) !== undefined) order.add(id);
  }
  for (const key of automatic) order.add(key);
  const followIO = !valid || !(+flags & 4);
  return {
    followIO, unpinned, page, after,
    initial: valid ? cellIndex(cell, width, height) : undefined,
    count: valid ? +count : defaultCount,
    follow: !valid || !!(+flags & 1),
    collapsed: valid && !!(+flags & 2),
    edge: valid && /^[rfb]/.test(trigger) ? trigger[0] : "r",
    source: valid && (trigger.slice(1)==="ext" || order.has(trigger.slice(1)) ||
      (followIO && boundary(trigger.slice(1)))) ? trigger.slice(1) : "",
    order: [...order],
  };
}

export function moved(order: string[], from: string, to: string) {
  const i = order.indexOf(from), j = order.indexOf(to);
  if (i === -1 || j === -1 || i === j) return order;
  const next = order.slice();
  next.splice(i, 1);
  next.splice(j, 0, from);
  return next;
}

export function triggered(edge: string, before: number | undefined, after: number) {
  return before !== undefined && before !== after &&
    (edge === "b" || edge === (after ? "r" : "f"));
}
