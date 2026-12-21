import type { Circuit, Side } from "./circuit.ts";
import { inputColor, outputColor } from "./signals.ts";

const names = { up: "上", right: "右", down: "下", left: "左" };
type Signal = { label: string; input: boolean; read(): number };
type Port = { button: HTMLButtonElement; side: Side; index: number; high: boolean };
const pitch = 12, height = 32, axisHeight = 18;
const groupSize = 4, minColumnWidth = 500;

export function setupWaves(ports: Port[], cells: import("./viewport.ts").Cells, circuit: Circuit) {
  const traces = document.querySelector<HTMLElement>("#traces")!;
  const workspace = document.querySelector(".workspace")!;
  const toggle = document.querySelector<HTMLButtonElement>("#toggle-wave")!;
  const picker = document.querySelector<HTMLSelectElement>("#add-wave")!;
  const menu = document.querySelector<HTMLElement>("#signal-menu")!;
  const follow = document.querySelector<HTMLInputElement>("#follow-cell")!;
  const active = new Map<string, { signal: Signal; row: HTMLElement; samples: number[] }>();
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
    for (let n = 0; n < Math.floor(width / pitch); n++) {
      const x = width - (n + 1) * pitch;
      const major = n % 8 === 0;
      if (isAxis && major && (!n || x >= 8)) {
        ctx.fillStyle = "#ccc";
        ctx.fillText(String(-n), x + pitch / 2, 13);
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

  function draw(signal: Signal, row: HTMLElement, history: number[]) {
    const canvas = row.querySelector("canvas")!;
    const width = widths.get(canvas);
    if (!width) return;
    const color = signal.input ? inputColor : outputColor;
    const value = row.querySelector("output")!;
    const sample = String(history.at(-1 - (cursor ?? 0)) ?? "–");
    if (value.value !== sample) value.value = sample;
    const ctx = prepare(canvas, width, height);
    const start = Math.max(0, history.length - Math.floor(width / pitch));
    const left = width - (history.length - start) * pitch;
    ctx.fillStyle = color.off;
    for (let i = start; i < history.length; i++) {
      if (history[i]) ctx.fillRect(left + (i - start) * pitch, 5, pitch, height - 10);
    }
    grid(ctx, width, height);
    ctx.strokeStyle = color.on;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = start; i < history.length; i++) {
      const y = history[i] ? 5 : height - 5;
      ctx.lineTo(left + (i - start) * pitch, y);
      ctx.lineTo(left + (i - start + 1) * pitch, y);
    }
    ctx.stroke();
  }


  function redraw() {
    for (const axis of axes) {
      const width = widths.get(axis.canvas);
      if (!width) continue;
      const label = cursor === undefined ? "相対 tick" : lastTick >= cursor ? "tick " + (lastTick - cursor) : "–";
      if (axis.time.textContent !== label) axis.time.textContent = label;
      const key = width + "/" + window.devicePixelRatio + "/" + cursor;
      if (key !== axis.key) {
        grid(prepare(axis.canvas, width, axisHeight), width, axisHeight);
        axis.key = key;
      }
    }
    for (const { signal, row, samples } of active.values()) draw(signal, row, samples);
  }

  function point(next?: number) {
    if (next === cursor) return;
    cursor = next;
    redraw();
  }
  traces.onpointermove = event => {
    if (!(event.target instanceof HTMLCanvasElement)) return point();
    const width = widths.get(event.target) ?? 0;
    const n = Math.ceil((width - event.offsetX) / pitch) - 1;
    point(n >= 0 && n < Math.floor(width / pitch) ? n : undefined);
  };
  traces.onpointerleave = () => point();

  function remove(label: string) {
    const row = active.get(label)?.row;
    if (row) {
      observer.unobserve(row.querySelector("canvas")!);
      row.remove();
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
      if (fixed) pinned.delete(label);
      else pinned.add(label);
      if (followed.has(label)) updateButton(label);
      else {
        remove(label);
        layout();
      }
    };
  }

  function ensureRow(signal: Signal) {
    const existing = active.get(signal.label);
    if (existing) return existing.row;
    const row = traces.appendChild(document.createElement("div"));
    row.className = "trace";
    const label = row.appendChild(document.createElement("span"));
    label.textContent = signal.label;
    const slot = row.appendChild(document.createElement("div"));
    slot.className = "wave-slot";
    const value = slot.appendChild(document.createElement("output"));
    value.style.color = signal.input ? inputColor.on : outputColor.on;
    observer.observe(row.appendChild(document.createElement("canvas")));
    row.appendChild(document.createElement("button"));
    active.set(signal.label, { signal, row, samples: [signal.read()] });
    return row;
  }

  function append(signal: Signal) {
    if (pinned.has(signal.label)) return;
    expand(true);
    pinned.add(signal.label);
    ensureRow(signal);
    updateButton(signal.label);
    layout();
    redraw();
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
    const signals = [
      { label: name + " 入力", input: true, read: () => Number(port.high) },
      { label: name + " 出力", input: false, read: () => Number(circuit.getOutput(side, index)) },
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
      return [
        { label: label + "入力", input: true, read: () => (circuit.getInputs(x, y) >> bit) & 1 },
        { label: label + "出力", input: false, read: () => (circuit.getState(x, y) >> bit) & 1 },
      ];
    });
  }
  cells.onRemove = button => sources.delete(button);
  cells.bind((button, i) => bind(button, () => cellSignals(i)));

  let selected = -1;
  function refreshSelection() {
    const outputs = follow.checked ? cellSignals(selected).filter(s => !s.input) : [];
    for (const label of followed) if (!pinned.has(label)) remove(label);
    followed = new Set(outputs.map(s => s.label));
    for (const signal of outputs) traces.append(ensureRow(signal));
    for (const [label, { row }] of active) {
      if (!followed.has(label)) traces.append(row);
      updateButton(label);
    }
    layout();
    traces.scrollTop = 0;
    cursor = undefined;
    redraw();
  }
  follow.onchange = refreshSelection;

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
  boundary.forEach(signal => picker.add(new Option(signal.label, signal.label)));
  picker.onchange = () => {
    const index = picker.selectedIndex;
    picker.selectedIndex = 0;
    if (index === 1) selectOnBoard();
    if (index >= 2) append(boundary[index - 2]);
  };
  toggle.onclick = () => {
    finishSelection();
    expand(workspace.classList.contains("collapsed"));
  };

  function clear() {
    for (const { samples } of active.values()) samples.length = 0;
    cursor = undefined;
    redraw();
  }
  document.querySelector<HTMLButtonElement>("#clear-wave")!.onclick = clear;
  return {
    clear, redraw,
    select(index: number) {
      if (index === selected) return;
      selected = index;
      if (follow.checked) refreshSelection();
    },
    dispose() {
      finishSelection();
      observer.disconnect();
      menu.hidePopover();
    },
    record(tick: number, paint = true) {
      for (const { signal, samples } of active.values()) {
        if (tick === lastTick) samples.pop();
        samples.push(signal.read());
        if (samples.length > 512) samples.shift();
      }
      lastTick = tick;
      if (paint) redraw();
    },
  };
}
