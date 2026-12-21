import type { Circuit, Side } from "./circuit.ts";
import { inputColor, outputColor } from "./signals.ts";
import { readout } from "./readout.ts";
import { setupDecoder } from "./decode.ts";
import { automatic, cellIndex, defaultCount, labelSuffix, moved, readAnalyzer, sampleLimit, Samples, sides, splitLabels, triggered } from "./analyzer.ts";

const names = { up: "上", right: "右", down: "下", left: "左" };
type Signal = { id: string; label: string; input: boolean; read(): number };
type Port = { button: HTMLButtonElement; side: Side; index: number; high: boolean };
const height = 32, axisHeight = 18;
const groupSize = 4, minColumnWidth = 500;

export function setupWaves(ports: Port[], cells: import("./viewport.ts").Cells, circuit: Circuit,
    settings: string | null | undefined, changed: () => void, labelsChanged:()=>void) {
  const {base,labels} = splitLabels(settings ?? "");
  const [analyzer, decoding] = base.split("~", 2);
  const caption = (s:Signal) => labels.get(s.id) ?? s.label;
  let labelRevision = 0;
  const config = readAnalyzer(analyzer, circuit.width, circuit.height);
  let {count, order} = config;
  const countInput = document.querySelector<HTMLInputElement>("#wave-count")!;
  const countSlider = document.querySelector<HTMLInputElement>("#wave-window")!;
  const trigger = document.querySelector<HTMLSelectElement>("#trigger-source")!;
  const edge = document.querySelector<HTMLSelectElement>("#trigger-edge")!;
  const rearm = document.querySelector<HTMLButtonElement>("#rearm")!;
  let source = config.source, triggerLabel = "", frozen = false;
  let previousTrigger: number | undefined;
  edge.value = config.edge;
  rearm.hidden = true;
  countInput.valueAsNumber = countSlider.valueAsNumber = count;
  const traces = document.querySelector<HTMLElement>("#traces")!;
  const workspace = document.querySelector(".workspace")!;
  const toggle = document.querySelector<HTMLButtonElement>("#toggle-wave")!;
  const picker = document.querySelector<HTMLSelectElement>("#add-wave")!;
  const menu = document.querySelector<HTMLElement>("#signal-menu")!;
  const follow = document.querySelector<HTMLInputElement>("#follow-cell")!;
  follow.checked = config.follow;
  type Trace = { signal: Signal; row: HTMLElement; samples: Samples; canvas: HTMLCanvasElement; show: (value: string) => void };
  const active = new Map<string, Trace>();
  const decoder = setupDecoder(decoding, changed);
  const pinned = new Set<string>();
  let followed = new Set<string>();
  let lastTick = -1;
  traces.replaceChildren();
  const axes: {canvas: HTMLCanvasElement; time: HTMLElement; key: string}[] = [];
  let cursor: number | undefined;

  // Reading clientWidth after updating the board forces synchronous layout.
  const widths = new WeakMap<Element, number>();
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      widths.set(entry.target, entry.contentRect.width);
      if (entry.target === traces) layout();
    }
    redraw();
  });
  observer.observe(traces);

  // Keep all four directions together before advancing to the next column.
  function layout() {
    const capacity = Math.max(1, Math.floor((widths.get(traces) ?? 0) / minColumnWidth));
    const columns = Math.min(Math.ceil(active.size / groupSize), capacity);
    if (columns !== axes.length) {
      cursor = undefined;
      for (const {canvas, time} of axes.splice(columns)) {
        observer.unobserve(canvas);
        time.parentElement!.remove();
      }
      while (axes.length < columns) {
        const ruler = traces.appendChild(document.createElement("div"));
        ruler.className = "wave-ruler";
        ruler.style.gridArea = "1 / " + (axes.length + 1);
        const time = ruler.appendChild(document.createElement("span"));
        const canvas = ruler.appendChild(document.createElement("canvas"));
        axes.push({canvas, time, key: ""});
        observer.observe(canvas);
      }
      traces.style.gridTemplateColumns = columns ? `repeat(${columns}, minmax(0,1fr))` : "";
    }
    traces.querySelectorAll<HTMLElement>(".trace").forEach((row, i) => {
      const group = Math.floor(i / groupSize);
      const y = Math.floor(group / columns) * groupSize + i % groupSize;
      row.style.gridArea = (y + 2) + " / " + (group % columns + 1);
    });
  }

  function prepare(canvas: HTMLCanvasElement, width: number, h: number) {
    const scale = window.devicePixelRatio;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(h * scale);
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, h);
    return ctx;
  }

  // Every row is right-aligned, including signals added after recording began.
  function grid(ctx: CanvasRenderingContext2D, width: number, h: number) {
    const isAxis = h === axisHeight;
    ctx.textAlign = "center";
    ctx.font = "12px monospace";
    const pitch = width / count;
    const every = 2 ** Math.max(0, Math.ceil(Math.log2(58 / pitch)));
    for (let n = 0; n < count; n += Math.max(1, every / 8)) {
      const x = width - (n + 1) * pitch;
      const major = n % every === 0;
      if (isAxis && major && (!n || x + pitch/2 >= 16)) {
        ctx.fillStyle = "#ccc";
        ctx.fillText(String(-n), Math.min(width - 5, x + pitch / 2), 13);
      }
      ctx.fillStyle = major ? "#444" : "#1b1b1b";
      ctx.fillRect(x, isAxis ? h - 4 : 0, 1, h);
    }
    if (cursor !== undefined) {
      const x = width - (cursor + 1) * pitch;
      ctx.fillStyle = "#ffffff25";
      ctx.fillRect(x, 0, pitch, h);
      ctx.fillStyle = "#eee";
      ctx.fillRect(x, 0, 1, h);
    }
  }

  function draw({signal, samples: history, canvas, show}: Trace) {
    const width = widths.get(canvas);
    if (!width) return;
    const color = signal.input ? inputColor : outputColor;
    show(String(history.at(-1 - (cursor ?? 0)) ?? "–"));
    const ctx = prepare(canvas, width, height);
    const pitch = width / count;
    const start = Math.max(0, history.length - count);
    const left = width - (history.length - start) * pitch;
    ctx.fillStyle = color.off;
    for (let i = start; i < history.length; i++) {
      if (history.at(i)) ctx.fillRect(left + (i - start) * pitch, 5, pitch, height - 10);
    }
    grid(ctx, width, height);
    ctx.strokeStyle = color.on;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = start; i < history.length; i++) {
      const y = history.at(i) ? 5 : height - 5;
      ctx.lineTo(left + (i - start) * pitch, y);
      ctx.lineTo(left + (i - start + 1) * pitch, y);
    }
    ctx.stroke();
  }


  function redraw() {
    for (const axis of axes) {
      const width = widths.get(axis.canvas);
      if (!width) continue;
      const label = cursor === undefined ? (frozen ? "捕捉 tick " + lastTick : "相対 tick") :
        lastTick >= cursor ? "tick " + (lastTick - cursor) : "–";
      if (axis.time.textContent !== label) axis.time.textContent = label;
      const key = width + "/" + window.devicePixelRatio + "/" + count + "/" + cursor;
      if (key !== axis.key) {
        grid(prepare(axis.canvas, width, axisHeight), width, axisHeight);
        axis.key = key;
      }
    }
    for (const trace of active.values()) draw(trace);
    if (!workspace.classList.contains("collapsed")) decoder.update(lastTick, frozen);
  }

  function point(next?: number) {
    if (next === cursor) return;
    cursor = next;
    redraw();
  }
  traces.onpointermove = event => {
    if (!(event.target instanceof HTMLCanvasElement) || !widths.has(event.target)) return point();
    const width = widths.get(event.target) ?? 0;
    const n = count - 1 - Math.floor(event.offsetX * count / width);
    point(n >= 0 && n < count ? n : undefined);
  };
  traces.onpointerleave = () => point();

  function remove(label: string) {
    const trace = active.get(label);
    if (trace) {
      observer.unobserve(trace.canvas);
      trace.row.remove();
    }
    active.delete(label);
  }

  function expand(open: boolean) {
    workspace.classList.toggle("collapsed", !open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "波形 ▾" : "波形 ▸";
  }

  function updateButton(label: string) {
    const button = active.get(label)!.row.querySelector("button")!;
    const fixed = pinned.has(label);
    button.textContent = fixed ? "×" : "＋";
    button.title = label + (fixed ? (followed.has(label) ? " の固定を解除" : " を削除") : " を固定");
    button.setAttribute("aria-label", button.title);
    button.onclick = () => {
      const id = active.get(label)!.signal.id;
      if (fixed) {
        pinned.delete(label);
        order = order.filter(key => key !== id);
      } else {
        pinned.add(label);
        order.push(id);
      }
      refreshSelection();
      changed();
    };
  }

  function ensureRow(signal: Signal) {
    const existing = active.get(signal.label);
    if (existing) return existing.row;
    const row = traces.appendChild(document.createElement("div"));
    row.className = "trace";
    const label = row.appendChild(document.createElement("span"));
    row.dataset.signal = signal.label;
    label.textContent = caption(signal);
    enableMove(row, label, signal);
    const slot = row.appendChild(document.createElement("div"));
    slot.className = "wave-slot";
    const value = slot.appendChild(document.createElement("output"));
    const show = readout(value, signal.input ? inputColor.on : outputColor.on);
    const canvas = row.appendChild(document.createElement("canvas"));
    observer.observe(canvas);
    row.appendChild(document.createElement("button"));
    const samples = new Samples();
    samples.record(signal.read());
    active.set(signal.label, { signal, row, canvas, show, samples });
    return row;
  }

  function append(signal: Signal) {
    if (pinned.has(signal.label)) return;
    expand(true);
    pinned.add(signal.label);
    order.push(signal.id);
    ensureRow(signal);
    refreshSelection();
    changed();
    traces.scrollTop = followed.has(signal.label) ? 0 : traces.scrollHeight;
  }

  const board = document.querySelector<HTMLElement>("#cells")!;
  const cancel = document.querySelector<HTMLButtonElement>("#cancel-wave")!;
  const sources = new Map<HTMLButtonElement, () => Signal[]>();

  function bind(button: HTMLButtonElement, getSignals: () => Signal[]) {
    sources.set(button, getSignals);
    button.oncontextmenu = event => {
      event.preventDefault();
      finishSelection();
      const item = document.createElement("button");
      item.textContent = "ロジアナに追加";
      item.onclick = () => {
        menu.hidePopover();
        selectOnBoard(button);
      };
      menu.replaceChildren(item);
      menu.showPopover();
      item.focus({ preventScroll: true });
      menu.style.left = Math.max(0, Math.min(event.clientX, innerWidth - menu.offsetWidth)) + "px";
      menu.style.top = Math.max(0, Math.min(event.clientY, innerHeight - menu.offsetHeight)) + "px";
    };
  }

  const boundary = ports.flatMap(port => {
    const { button, side, index } = port;
    const name = names[side] + index;
    const id = side[0].toUpperCase() + index;
    const signals = [
      { id: "i" + id, label: name + " 入力", input: true, read: () => Number(port.high) },
      { id: "o" + id, label: name + " 出力", input: false, read: () => Number(circuit.getOutput(side, index)) },
    ];
    bind(button, () => signals);
    return signals;
  });

  const directions = ["up", "right", "down", "left"] as const;
  function cellSignals(i: number) {
    const x = i % circuit.width + 1;
    const y = Math.floor(i / circuit.width) + 1;
    return directions.flatMap((dir, bit) => {
      const label = "(" + x + "," + y + ") " + names[dir];
      const id = x + "-" + y + sides[bit];
      return [
        { id: "i" + id, label: label + "入力", input: true, read: () => (circuit.getInputs(x, y) >> bit) & 1 },
        { id: "o" + id, label: label + "出力", input: false, read: () => (circuit.getState(x, y) >> bit) & 1 },
      ];
    });
  }
  cells.onRemove = button => sources.delete(button);
  cells.bind((button, i) => bind(button, () => cellSignals(i)));

  let selected = -1;
  expand(!config.collapsed);
  const portsById = new Map(boundary.map(s => [s.id, s]));
  for (const id of order) {
    if (automatic.includes(id)) continue;
    const i = cellIndex(id.slice(1,-1), circuit.width, circuit.height);
    const signal = i === undefined ? portsById.get(id) : cellSignals(i).find(s => s.id === id);
    if (signal) {
      pinned.add(signal.label);
      ensureRow(signal);
    }
  }

  function arrange() {
    const rows = new Map<string, HTMLElement>();
    for (const {row} of active.values()) rows.set(row.dataset.key!, row);
    for (const key of order) {
      const row = rows.get(key);
      if (row) traces.append(row);
    }
    trigger.replaceChildren(new Option("トリガーなし", ""));
    for (const key of order) {
      const row = rows.get(key);
      if (row) trigger.add(new Option(row.querySelector("span")!.textContent!, key));
    }
    if (!rows.has(source)) source = "";
    trigger.value = source;
    decoder.setLines(order.flatMap(key => {
      const row = rows.get(key);
      if (!row) return [];
      const trace = active.get(row.dataset.signal!)!;
      return [{key, label:caption(trace.signal), samples:trace.samples}];
    }));
    arm();
    layout();
  }

  function enableMove(row: HTMLElement, handle: HTMLElement, signal:Signal) {
    handle.tabIndex = 0;
    handle.title = signal.label+"　クリックで名前を編集、ドラッグで並べ替え";
    function rename() {
      const field = document.createElement("input");
      field.className = "wave-name";
      field.maxLength = 32;
      field.placeholder = signal.label;
      field.setAttribute("aria-label", signal.label+" のラベル");
      field.value = labels.get(signal.id) ?? "";
      handle.replaceWith(field);
      field.focus();
      field.select();
      field.onkeydown = e => {
        if (e.isComposing) return;
        if (e.key === "Escape") field.value = labels.get(signal.id) ?? "";
        if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); field.blur(); }
      };
      field.onblur = () => {
        field.replaceWith(handle);
        const value = field.value.trim();
        if ((labels.get(signal.id) ?? "") === value) return;
        if (value) labels.set(signal.id,value);
        else labels.delete(signal.id);
        labelRevision++;
        handle.textContent = caption(signal);
        arrange();
        changed();
        labelsChanged();
      };
    }
    function move(target?: HTMLElement | null) {
      if (!target || row === target) return;
      order = moved(order, row.dataset.key!, target.dataset.key!);
      arrange();
      handle.focus({preventScroll:true});
      changed();
    }
    handle.onkeydown = e => {
      if (e.key === "Enter" || e.key === "F2") {e.preventDefault();rename();return;}
      const delta = {ArrowUp:-1, ArrowDown:1, ArrowLeft:-groupSize, ArrowRight:groupSize}[e.key];
      if (!delta) return;
      e.preventDefault();
      const rows = [...traces.querySelectorAll<HTMLElement>(".trace")];
      move(rows[rows.indexOf(row) + delta]);
    };
    let target: HTMLElement | null = null;
    let dragged = false;
    handle.onclick = () => { if (!dragged) rename(); };
    handle.onpointerdown = e => {
      if (e.button !== 0) return;
      dragged = false;
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = e => {
      if (!handle.hasPointerCapture(e.pointerId)) return;
      target?.classList.remove("drop-target");
      target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>(".trace") ?? null;
      if (target && target !== row) dragged = true;
      if (target !== row) target?.classList.add("drop-target");
      if (target) target.scrollIntoView({block:"nearest"});
    };
    handle.onlostpointercapture = () => {
      target?.classList.remove("drop-target");
      target = null;
    };
    handle.onpointerup = () => {
      target?.classList.remove("drop-target");
      move(target);
      target = null;
    };
  }

  function refreshSelection() {
    if (frozen) clear();
    const outputs = follow.checked ? cellSignals(selected).filter(s => !s.input) : [];
    followed = new Set(outputs.map(s => s.label));
    for (const label of active.keys()) if (!pinned.has(label) && !followed.has(label)) remove(label);
    for (const signal of outputs) ensureRow(signal);
    for (const [label, {signal, row}] of active) {
      row.dataset.key = followed.has(label) ? "s" + signal.id.at(-1) : signal.id;
      updateButton(label);
    }
    arrange();
    traces.scrollTop = 0;
    cursor = undefined;
    redraw();
  }
  follow.onchange = () => { refreshSelection(); changed(); };
  function arm() {
    source = trigger.value;
    triggerLabel = source ? [...active.values()].find(t=>t.row.dataset.key===source)?.signal.label ?? "" : "";
    previousTrigger = active.get(triggerLabel)?.signal.read();
    edge.hidden = !source;
  }
  trigger.onchange = () => {
    arm();
    if (frozen) clear();
    changed();
  };
  edge.onchange = () => { if (frozen) clear(); changed(); };
  rearm.onclick = clear;
  function setCount(value: number) {
    count = Number.isFinite(value) ? Math.max(4, Math.min(sampleLimit, Math.round(value))) : count;
    countSlider.valueAsNumber = countInput.valueAsNumber = count;
    cursor = undefined;
    redraw();
    changed();
  }
  countSlider.oninput = () => setCount(countSlider.valueAsNumber);
  countInput.onchange = () => setCount(countInput.valueAsNumber);
  countInput.onkeydown = e => { if (e.key === "Enter") countInput.blur(); };

  let pickingAll = false;
  function finishSelection() {
    pickingAll = false;
    if (!board.classList.contains("picking")) return;
    board.classList.remove("picking");
    board.querySelectorAll(".signal-pad").forEach(pad => pad.remove());
    for (const source of sources.keys()) source.inert = false;
    picker.hidden = false;
    cancel.hidden = true;
    document.removeEventListener("keydown", escapeSelection);
    document.removeEventListener("pointerdown", dismissOutside);
  }

  function escapeSelection(event: KeyboardEvent) {
    if (event.key === "Escape") finishSelection();
  }

  function dismissOutside(event: PointerEvent) {
    if (event.target instanceof Element && !event.target.closest(".signal-pad, #cancel-wave")) {
      finishSelection();
    }
  }

  function selectOnBoard(target?: HTMLButtonElement) {
    cells.edit();
    if (target) document.addEventListener("pointerdown", dismissOutside);
    board.classList.add("picking");
    picker.hidden = true;
    cancel.hidden = false;
    cancel.focus({ preventScroll: true });
    document.addEventListener("keydown", escapeSelection);
    pickingAll = !target;
    showPads(target);
  }

  cells.afterMount = () => {
    if (pickingAll) showPads();
    else finishSelection();
  };

  function showPads(target?: HTMLButtonElement) {
    board.querySelectorAll(".signal-pad").forEach(pad => pad.remove());
    const pads = document.createDocumentFragment();
    for (const [source, getSignals] of sources) {
      if (!source.isConnected || (target && source !== target)) continue;
      const pad = document.createElement("div");
      pad.className = "signal-pad";
      pad.style.gridArea = source.style.gridArea;
      const signals = getSignals();
      const port = signals.length === 2;
      if (port) pad.classList.add("boundary");
      source.inert = true;
      for (const signal of signals) {
        const item = pad.appendChild(document.createElement("button"));
        item.title = signal.label;
        item.setAttribute("aria-label", signal.label);
        item.className = signal.input ? "in" : "out";
        item.disabled = pinned.has(signal.label);
        item.onclick = () => {
          append(signal);
          finishSelection();
        };
      }
      pads.append(pad);
    }
    board.append(pads);
    if (target) board.querySelector<HTMLButtonElement>(".signal-pad button:enabled")?.focus({ preventScroll: true });
  }

  cancel.onclick = finishSelection;
  picker.replaceChildren();
  picker.setAttribute("aria-label", "波形を追加");
  picker.add(new Option("＋ 信号", ""));
  picker.add(new Option("メイン画面で選択", "board"));
  const options = document.createDocumentFragment();
  for (const signal of boundary) options.append(new Option(signal.label, signal.label));
  picker.append(options);
  picker.onchange = () => {
    const index = picker.selectedIndex;
    picker.selectedIndex = 0;
    if (index === 1) selectOnBoard();
    if (index >= 2) append(boundary[index - 2]);
  };
  toggle.onclick = () => {
    finishSelection();
    expand(workspace.classList.contains("collapsed"));
    redraw();
    changed();
  };

  function clear() {
    for (const { samples } of active.values()) samples.clear();
    frozen = false;
    previousTrigger = active.get(triggerLabel)?.signal.read();
    rearm.hidden = true;
    lastTick = -1;
    cursor = undefined;
    redraw();
  }
  document.querySelector<HTMLButtonElement>("#clear-wave")!.onclick = clear;
  return {
    clear, redraw,
    labels,
    get labelRevision() { return labelRevision; },
    initial: config.initial,
    settings() {
      const x = selected % circuit.width + 1, y = Math.floor(selected / circuit.width) + 1;
      const flags = Number(follow.checked) + 2 * Number(workspace.classList.contains("collapsed"));
      const extra = decoder.settings()+labelSuffix(labels);
      if (!extra && flags === 1 && x === 1 && y === Math.min(3,circuit.height) && count === defaultCount &&
          !source && order.join() === automatic.join()) return "";
      return ["1",count,x + "-" + y,flags,edge.value + source,...order].join(".") + extra;
    },
    select(index: number) {
      if (index === selected) return;
      const first = selected === -1;
      selected = index;
      if (follow.checked || first) refreshSelection();
      if (!first) changed();
    },
    dispose() {
      decoder.dispose();
      finishSelection();
      observer.disconnect();
      menu.hidePopover();
    },
    record(tick: number, paint = true) {
      if (frozen) {
        if (paint) redraw();
        return;
      }
      for (const { signal, samples } of active.values()) {
        const next = signal.read();
        if (signal.label === triggerLabel) {
          if (triggered(edge.value, previousTrigger, next)) {
            frozen = true;
            rearm.hidden = false;
          }
          previousTrigger = next;
        }
        samples.record(next, tick === lastTick);
      }
      lastTick = tick;
      if (paint) redraw();
    },
  };
}
