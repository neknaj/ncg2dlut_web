export const sides = "URDL";
export const automatic = [...sides].map(d => "s" + d);
export const sampleLimit = 512;
export const defaultCount = 32;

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
    +count >= 4 && +count <= sampleLimit && /^[0-3]$/.test(flags) &&
    /^[rfb]/.test(trigger) && ids.length <= 512;
  const order = new Set<string>();
  if (valid) for (const id of ids) {
    if (automatic.includes(id)) order.add(id);
    if (/^[io][URDL][1-9]\d{0,3}$/.test(id) &&
        Number(id.slice(2)) <= ("UD".includes(id[1]) ? width : height)) order.add(id);
    if (/^[io].+[URDL]$/.test(id) && cellIndex(id.slice(1,-1), width, height) !== undefined) order.add(id);
  }
  for (const key of automatic) order.add(key);
  return {
    initial: valid ? cellIndex(cell, width, height) : undefined,
    count: valid ? +count : defaultCount,
    follow: !valid || !!(+flags & 1),
    collapsed: valid && !!(+flags & 2),
    edge: valid && /^[rfb]/.test(trigger) ? trigger[0] : "r",
    source: valid && order.has(trigger.slice(1)) ? trigger.slice(1) : "",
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
