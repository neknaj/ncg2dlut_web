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
  length = 0;

  clear() {
    this.length = 0;
    this.head = 0;
  }

  record(value: number, replace = false) {
    if (replace && this.length) {
      this.data[(this.head + this.length - 1) % sampleLimit] = value;
    } else if (this.length < sampleLimit) {
      this.data[this.length++] = value;
    } else {
      this.data[this.head] = value;
      this.head = (this.head + 1) % sampleLimit;
    }
  }

  at(index: number) {
    if (index < 0) index += this.length;
    if (index >= 0 && index < this.length) return this.data[(this.head + index) % sampleLimit];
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
  let page = 0;
  const boundary = (id:string) => /^[io][URDL][1-9]\d{0,3}$/.test(id) &&
    Number(id.slice(2)) <= ("UD".includes(id[1]) ? width : height);
  if (valid) for (const part of ids) {
    if (/^p\d{1,4}$/.test(part)) { page = Number(part.slice(1)); continue; }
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
    followIO, unpinned, page,
    initial: valid ? cellIndex(cell, width, height) : undefined,
    count: valid ? +count : defaultCount,
    follow: !valid || !!(+flags & 1),
    collapsed: valid && !!(+flags & 2),
    edge: valid && /^[rfb]/.test(trigger) ? trigger[0] : "r",
    source: valid && (order.has(trigger.slice(1)) || (followIO && boundary(trigger.slice(1)))) ? trigger.slice(1) : "",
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
