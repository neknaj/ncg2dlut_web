import type { Circuit, Side } from "./circuit.ts";

const names = { up: "上", right: "右", down: "下", left: "左" };
type Signal = { label: string; input: boolean; read(): number };
type Port = { button: HTMLButtonElement; side: Side; index: number; high: boolean };

export function setupWaves(ports: Port[], cells: import("./viewport.ts").Cells, circuit: Circuit) {
  const traces = document.querySelector<HTMLElement>("#traces")!;
  const workspace = document.querySelector(".workspace")!;
  const toggle = document.querySelector<HTMLButtonElement>("#toggle-wave")!;
  const picker = document.querySelector<HTMLSelectElement>("#add-wave")!;
  const menu = document.querySelector<HTMLElement>("#signal-menu")!;
  const active = new Map<string, { signal: Signal; row: HTMLElement; samples: number[] }>();
  let lastTick = -1;
  traces.replaceChildren();

  // Reading clientWidth after updating the board forces synchronous layout.
  const widths = new WeakMap<Element, number>();
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) widths.set(entry.target, entry.contentRect.width);
    redraw();
  });

  function draw(signal: Signal, row: HTMLElement, history: number[]) {
    const canvas = row.querySelector("canvas")!;
    const width = widths.get(canvas);
    if (!width) return;
    const color = signal.input ? "#00adff" : "#ffa500";
    const value = row.querySelector("output")!;
    const latest = String(history.at(-1) ?? "–");
    if (value.value !== latest) value.value = latest;
    const scale = window.devicePixelRatio;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(48 * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(48 * scale);
    }
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, 48);
    ctx.strokeStyle = "#333";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, 38);
    ctx.lineTo(width, 38);
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const columns = Math.floor(width / 12);
    const start = Math.max(0, history.length - columns);
    const left = width - (history.length - start) * 12;
    for (let i = start; i < history.length; i++) {
      const y = history[i] ? 9 : 38;
      ctx.lineTo(left + (i - start) * 12, y);
      ctx.lineTo(left + (i - start + 1) * 12, y);
    }
    ctx.stroke();
  }


  function redraw() {
    for (const { signal, row, samples } of active.values()) draw(signal, row, samples);
  }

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

  function append(signal: Signal) {
    if (active.has(signal.label)) return;
    expand(true);
    const row = traces.appendChild(document.createElement("div"));
    row.className = "trace";
    const label = row.appendChild(document.createElement("span"));
    label.textContent = signal.label;
    const slot = row.appendChild(document.createElement("div"));
    slot.className = "wave-slot";
    const value = slot.appendChild(document.createElement("output"));
    value.style.color = signal.input ? "#00adff" : "#ffa500";
    observer.observe(row.appendChild(document.createElement("canvas")));
    const button = row.appendChild(document.createElement("button"));
    button.textContent = "×";
    button.setAttribute("aria-label", signal.label + " を削除");
    button.onclick = () => remove(signal.label);
    active.set(signal.label, { signal, row, samples: [signal.read()] });
    redraw();
    traces.scrollTop = traces.scrollHeight;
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
  cells.onRemove = button => sources.delete(button);
  cells.bind((button, i) => {
    const x = i % circuit.width + 1;
    const y = Math.floor(i / circuit.width) + 1;
    bind(button, () => directions.flatMap((dir, bit) => {
      const label = "(" + x + "," + y + ") " + names[dir];
      return [
        { label: label + "入力", input: true, read: () => (circuit.getInputs(x, y) >> bit) & 1 },
        { label: label + "出力", input: false, read: () => (circuit.getState(x, y) >> bit) & 1 },
      ];
    }));
  });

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
        item.disabled = active.has(signal.label);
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
    lastTick = -1;
    redraw();
  }
  document.querySelector<HTMLButtonElement>("#clear-wave")!.onclick = clear;
  const middle = Math.ceil(circuit.height / 2);
  for (const signal of boundary) {
    if (signal.label === "左" + middle + " 入力" || signal.label === "右" + middle + " 出力") append(signal);
  }

  return {
    clear, redraw,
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
