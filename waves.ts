import type { Circuit, SignalReader } from "./circuit.ts";
import { inputColor, outputColor } from "./signals.ts";
import { canvasReadout, readout } from "./readout.ts";
import { setupDecoder } from "./decode.ts";
import { automatic, cellIndex, defaultCount, ioPageSize, labelSuffix, moved, ProbeWindow, readAnalyzer, sampleLimit, Samples, sides, splitLabels, triggered, WaveView } from "./analyzer.ts";
import { connectedSignals, type Port } from "./ports.ts";

const names = { up: "上", right: "右", down: "下", left: "左" };
type Signal = { id: string; label: string; input: boolean; read: SignalReader };
const height = 32, axisHeight = 18;
const groupSize = 4, minColumnWidth = 440;
// The panel survives a circuit change. Start with its last observed width
// so a new set of traces usually needs only one grid layout.
const widths = new WeakMap<Element, number>();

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
  const tail = document.querySelector<HTMLInputElement>("#trigger-after")!;
  let after = config.after, captured: number | undefined;
  tail.valueAsNumber = after;
  let source = config.source, detection = config.edge, frozen = false;
  edge.value = config.edge;
  rearm.hidden = true;
  countInput.valueAsNumber = countSlider.valueAsNumber = count;
  const traces = document.querySelector<HTMLElement>("#traces")!;
  const workspace = document.querySelector(".workspace")!;
  const toggle = document.querySelector<HTMLButtonElement>("#toggle-wave")!;
  const picker = document.querySelector<HTMLSelectElement>("#add-wave")!;
  const pinRange = ports.length > 512 ? document.createElement("select") : undefined;
  const menu = document.querySelector<HTMLElement>("#signal-menu")!;
  const follow = document.querySelector<HTMLInputElement>("#follow-cell")!;
  const followIO = document.querySelector<HTMLInputElement>("#follow-io")!;
  const ioPage = document.querySelector<HTMLSelectElement>("#io-page")!;
  followIO.checked = config.followIO;
  let page = config.page;
  // Each pin has two slots, input then output. Only the active page needs
  // labels and readers, even on a board with every edge connected.
  const connections = connectedSignals(circuit,ports);
  let shownIO: Signal[] = [];
  follow.checked = config.follow;
  type Trace = { signal: Signal; row: HTMLElement; samples: Samples; canvas: HTMLCanvasElement; show: (value: string) => void;
    drawn?: number; gridKey?: string; view?: WaveView; previous?: number; slot?: number };
  const active = new Map<string, Trace>();
  let points: Uint16Array | undefined;
  let buffer: ProbeWindow | undefined;
  // Each source cell supplies all four directions. Boundary inputs are
  // held for the whole batch and can be read directly from the circuit.
  function probes() {
    if (points) return points;
    const slots = new Map<number, number>();
    const coords: number[] = [];
    for (const trace of active.values()) {
      const probe=trace.signal.read.probe;
      if (!probe) continue;
      const {x,y}=probe, key=(y-1)*circuit.width+x-1;
      let slot=slots.get(key);
      if (slot===undefined) {
        slot=slots.size;
        slots.set(key,slot);
        coords.push(x,y);
      }
      trace.slot=slot;
    }
    return points=Uint16Array.from(coords);
  }
  const decoder = setupDecoder(decoding, changed);
  const pinned = new Set<string>();
  let followed = new Set<string>();
  let lastTick = -1;
  traces.replaceChildren();
  let scrolled = false;
  traces.onscroll = () => { scrolled = traces.scrollTop > 0; };
  const axes: {canvas: HTMLCanvasElement; show: ReturnType<typeof canvasReadout>; key: string}[] = [];
  let cursor: number | undefined;

  // Reading clientWidth after updating the board forces synchronous layout.
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      widths.set(entry.target, entry.contentRect.width);
      if (entry.target === traces && columnCount() !== axes.length) layout();
    }
    redraw();
  });
  observer.observe(traces);

  // Retain every sample, trigger and decoder input. Only the canvases
  // inside the scroll panel (plus one row of overscan) need repainting.
  const visibleRows = new WeakSet<Element>();
  const visibility = new IntersectionObserver(entries => {
    let needsPaint = false;
    for (const {target,isIntersecting} of entries) {
      if (isIntersecting) {
        visibleRows.add(target);
        needsPaint = true;
      } else visibleRows.delete(target);
      target.classList.toggle("wave-visible", isIntersecting);
    }
    if (needsPaint) redraw();
  }, {root:traces,rootMargin:"40px 0px"});

  function columnCount() {
    const capacity = Math.max(1, Math.floor((widths.get(traces) ?? 0) / minColumnWidth));
    return Math.min(Math.ceil(active.size / groupSize), capacity);
  }

  // Keep all four directions together before advancing to the next column.
  function layout() {
    const columns = columnCount();
    if (columns !== axes.length) {
      cursor = undefined;
      for (const {canvas} of axes.splice(columns)) {
        observer.unobserve(canvas);
        canvas.parentElement!.remove();
      }
      while (axes.length < columns) {
        const ruler = traces.appendChild(document.createElement("div"));
        ruler.className = "wave-ruler";
        ruler.style.gridArea = "1 / " + (axes.length + 1);
        const canvas = ruler.appendChild(document.createElement("canvas"));
        const time = ruler.appendChild(document.createElement("span"));
        time.style.gridRow = "1";
        // The time label spans the fixed 122 px and 14 px columns and their gap.
        const show = canvasReadout(time, "#ccc", 12, 140, "left");
        axes.push({canvas, show, key: ""});
        observer.observe(canvas);
      }
      traces.style.gridTemplateColumns = columns ? `repeat(${columns}, minmax(0,1fr))` : "";
    }
    const rows = Array.from(traces.querySelectorAll<HTMLElement>(".trace"));
    // Use the next column for a complete selected-cell group if it would
    // otherwise be split across two columns by a short I/O group.
    const isSelected = (row: HTMLElement) => !!row.dataset.key?.startsWith("s");
    const start = rows.findIndex(isSelected);
    const grouped = columns > 1 && start > 0 && start + groupSize <= rows.length &&
      rows.slice(start, start + groupSize).every(isSelected);
    const pad = grouped ? (groupSize - start % groupSize) % groupSize : 0;
    rows.forEach((row, i) => {
      const slot = i >= start ? i + pad : i;
      const group = Math.floor(slot / groupSize);
      const y = Math.floor(group / columns) * groupSize + slot % groupSize;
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
    if (isAxis) {
      ctx.textAlign = "center";
      ctx.font = "12px monospace";
    }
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
    if (captured!==undefined && lastTick-captured<count) {
      ctx.fillStyle="#84ec8c";
      ctx.fillRect(width-(lastTick-captured+1)*pitch,0,1,h);
    }
    if (cursor !== undefined) {
      const x = width - (cursor + 1) * pitch;
      ctx.fillStyle = "#ffffff25";
      ctx.fillRect(x, 0, pitch, h);
      ctx.fillStyle = "#eee";
      ctx.fillRect(x, 0, 1, h);
    }
  }

  function draw(trace: Trace, scaleKey: string) {
    const {signal, samples: history, canvas, show} = trace;
    const width = widths.get(canvas);
    if (!width) return;
    const key = width + scaleKey;
    const sameGrid = trace.gridKey === key;
    if (sameGrid && trace.drawn === history.revision) return;
    trace.drawn = history.revision;
    trace.gridKey = key;
    const view = trace.view ??= new WaveView();
    if (!view.update(history,count) && sameGrid) return;
    const color = signal.input ? inputColor : outputColor;
    show(String(history.at(-1 - (cursor ?? 0)) ?? "–"));
    const ctx = prepare(canvas, width, height);
    const pitch = width / count;
    const left = width - view.length * pitch;
    ctx.fillStyle = color.off;
    for (let i = 0; i < view.length; i++) {
      if (view.values[i]) ctx.fillRect(left + i * pitch, 5, pitch, height - 10);
    }
    grid(ctx, width, height);
    ctx.strokeStyle = color.on;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < view.length; i++) {
      const y = view.values[i] ? 5 : height - 5;
      ctx.lineTo(left + i * pitch, y);
      ctx.lineTo(left + (i + 1) * pitch, y);
    }
    ctx.stroke();
  }


  function redraw() {
    if (workspace.classList.contains("collapsed")) return;
    const scaleKey = "/" + window.devicePixelRatio + "/" + count + "/" + cursor +
      (captured === undefined ? "" : "/" + (lastTick - captured));
    for (const axis of axes) {
      const width = widths.get(axis.canvas);
      if (!width) continue;
      const label = cursor === undefined ? (captured!==undefined ? "捕捉 tick " + captured : "相対 tick") :
        lastTick >= cursor ? "tick " + (lastTick - cursor) : "–";
      axis.show(label, cursor === undefined);
      const key = width + scaleKey;
      if (key !== axis.key) {
        grid(prepare(axis.canvas, width, axisHeight), width, axisHeight);
        axis.key = key;
      }
    }
    for (const trace of active.values()) {
      if (visibleRows.has(trace.row)) draw(trace, scaleKey);
    }
    decoder.update(lastTick, frozen);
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
      visibility.unobserve(trace.row);
      observer.unobserve(trace.canvas);
      trace.row.remove();
    }
    active.delete(label);
    points=undefined;
  }

  function expand(open: boolean) {
    workspace.classList.toggle("collapsed", !open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "波形 ▾" : "波形 ▸";
  }

  function pin(signal: Signal) {
    pinned.add(signal.label);
    if (order.includes(signal.id)) return;
    if (shownIO.includes(signal)) order = orderedKeys();
    else order.push(signal.id);
  }

  function updateInput(signal: Signal) {
    if (signal.input && portSignal(signal.id)) {
      labelRevision++;
      labelsChanged();
    }
  }

  function updateButton(label: string) {
    const button = active.get(label)!.row.querySelector("button")!;
    const fixed = pinned.has(label);
    const automaticRow = followed.has(label) || shownIO.some(s=>s.label===label);
    const title = label + (fixed ? (automaticRow ? " の固定を解除" : " を削除") : " を固定");
    if (button.title === title) return;
    button.textContent = fixed ? "×" : "＋";
    button.title = title;
    button.setAttribute("aria-label", button.title);
    button.onclick = () => {
      const {signal} = active.get(label)!;
      if (fixed) {
        pinned.delete(label);
        if (!shownIO.includes(signal)) order = order.filter(key => key !== signal.id);
      } else pin(signal);
      refreshSelection();
      updateInput(signal);
      changed();
    };
  }

  function ensureRow(signal: Signal) {
    const existing = active.get(signal.label);
    if (existing) return existing.row;
    const row = traces.appendChild(document.createElement("div"));
    row.className = "trace";
    visibility.observe(row);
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
    if (lastTick >= 0) samples.record(signal.read());
    active.set(signal.label, { signal, row, canvas, show, samples });
    points=undefined;
    return row;
  }

  function append(signal: Signal) {
    if (pinned.has(signal.label)) return;
    expand(true);
    pin(signal);
    ensureRow(signal);
    refreshSelection();
    updateInput(signal);
    changed();
    active.get(signal.label)!.row.scrollIntoView({block:"nearest"});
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

  const directions = ["up", "right", "down", "left"] as const;
  const bySide: Record<Port["side"], Port[]> = {up:[], right:[], down:[], left:[]};
  for (const port of ports) bySide[port.side].push(port);
  // Allocate signal objects only for pins requested by a picker or trace.
  // Pinned and automatically followed traces must share the same object.
  const boundary = new Map<Port,Signal[]>();
  function portSignals(port: Port) {
    const existing = boundary.get(port);
    if (existing) return existing;
    const { side, index } = port;
    const name = names[side] + index;
    const id = side[0].toUpperCase() + index;
    const signals = [
      { id: "i" + id, label: name + " 入力", input: true, read: circuit.inputReader(side,index) },
      { id: "o" + id, label: name + " 出力", input: false, read: port.output },
    ];
    boundary.set(port,signals);
    return signals;
  }

  function portSignal(id: string) {
    const side = directions[sides.indexOf(id[1])];
    const pin = bySide[side]?.[Number(id.slice(2))-1];
    if (pin) return portSignals(pin)[id[0]==="i" ? 0 : 1];
  }

  function cellSignals(i: number) {
    const x = i % circuit.width + 1;
    const y = Math.floor(i / circuit.width) + 1;
    return directions.flatMap((dir, bit) => {
      const label = "(" + x + "," + y + ") " + names[dir];
      const id = x + "-" + y + sides[bit];
      const {input, output} = circuit.cellReaders(x, y, dir);
      return [
        { id: "i" + id, label: label + "入力", input: true, read: input },
        { id: "o" + id, label: label + "出力", input: false, read: output },
      ];
    });
  }
  cells.onRemove = button => sources.delete(button);
  cells.bind((button, i) => bind(button, () => cellSignals(i)));

  let selected = -1;
  expand(!config.collapsed);
  for (const id of order) {
    if (automatic.includes(id) || config.unpinned.has(id)) continue;
    const i = cellIndex(id.slice(1,-1), circuit.width, circuit.height);
    const signal = i === undefined ? portSignal(id) : cellSignals(i).find(s => s.id === id);
    if (signal) {
      pinned.add(signal.label);
      ensureRow(signal);
    }
  }

  function orderedKeys() {
    // In the default order the URL only needs the I/O toggle. Materialize
    // individual keys when the user drags an automatic row.
    const explicit = new Set(order);
    return [...shownIO.map(s=>s.id).filter(id=>!explicit.has(id)),...order];
  }
  function arrange() {
    const rows = new Map<string, HTMLElement>();
    for (const {row} of active.values()) rows.set(row.dataset.key!, row);
    const keys = orderedKeys();
    // Leave stable rows and their canvases mounted. A new automatic
    // signal usually changes only one position in the ordered list.
    let next = traces.querySelector<Element>(".trace");
    for (const key of keys) {
      const row = rows.get(key);
      if (!row) continue;
      if (row!==next) traces.insertBefore(row,next);
      else {
        next = row.nextElementSibling;
        while (next && !next.classList.contains("trace")) next = next.nextElementSibling;
      }
    }
    const options = document.createDocumentFragment();
    options.append(new Option("トリガーなし", ""));
    const inputs=keys.some(key=>rows.has(key) && externalInput(key));
    if (inputs) options.append(new Option("外周入力のいずれか","ext"));
    for (const key of keys) {
      const row = rows.get(key);
      if (row) options.append(new Option(row.querySelector("span")!.textContent!, key));
    }
    trigger.replaceChildren(options);
    if (!rows.has(source) && !(inputs && source==="ext")) source = "";
    trigger.value = source;
    decoder.setLines(keys.flatMap(key => {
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
      order = moved(orderedKeys(), row.dataset.key!, target.dataset.key!);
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

  let previousPage = -1;
  function updateIOPage() {
    const connected = connections.slots;
    const pages = Math.ceil(connected.length/ioPageSize);
    page = Math.min(page,Math.max(0,pages-1));
    ioPage.hidden = !followIO.checked || pages<2;
    if (ioPage.hidden) {
      if (ioPage.length) ioPage.replaceChildren();
    } else {
      // Only the selected option displays the total. All other full
      // ranges keep their labels when a signal is added or removed.
      const label = (i:number) => (i*ioPageSize+1)+"–"+Math.min((i+1)*ioPageSize,connected.length)
        +(i===page ? " / "+connected.length : "");
      const last = ioPage.length-1;
      if (ioPage.length>pages) ioPage.length=pages;
      if (ioPage.length<pages) {
        const options = document.createDocumentFragment();
        for (let i=ioPage.length; i<pages; i++) options.append(new Option(label(i),String(i)));
        ioPage.append(options);
      }
      for (const i of [previousPage,page,last,pages-1]) {
        if (i>=0 && i<pages && ioPage.options[i].text!==label(i)) ioPage.options[i].text=label(i);
      }
      ioPage.selectedIndex = page;
      previousPage = page;
    }
    shownIO = followIO.checked ? connected.slice(page*ioPageSize,(page+1)*ioPageSize)
      .map(slot=>portSignals(ports[slot>>1])[slot&1]) : [];
  }
  function refreshSelection() {
    if (captured!==undefined) clear();
    const outputs = follow.checked ? cellSignals(selected).filter(s => !s.input) : [];
    followed = new Set(outputs.map(s => s.label));
    const io = new Set(shownIO.map(s=>s.label));
    if (followIO.checked) {
      // Do not grow the URL as the user browses pages of automatic rows.
      order = order.filter(id => {
        const signal = portSignal(id);
        return !signal || pinned.has(signal.label) || io.has(signal.label);
      });
    }
    for (const label of active.keys()) {
      if (!pinned.has(label) && !followed.has(label) && !io.has(label)) remove(label);
    }
    for (const signal of shownIO) ensureRow(signal);
    for (const signal of outputs) ensureRow(signal);
    for (const [label, {signal, row}] of active) {
      const key = followed.has(label) ? "s" + signal.id.at(-1) : signal.id;
      if (row.dataset.key !== key) row.dataset.key = key;
      updateButton(label);
    }
    arrange();
    // Setting scrollTop after inserting rows forces synchronous layout,
    // even when the panel is already at the top.
    if (scrolled) traces.scrollTop = 0;
    cursor = undefined;
    redraw();
  }
  follow.onchange = () => { refreshSelection(); changed(); };
  followIO.onchange = () => {
    if (followIO.checked) connections.sync();
    updateIOPage();
    refreshSelection();
    changed();
  };
  ioPage.onchange = () => {
    page = Number(ioPage.value);
    updateIOPage();
    refreshSelection();
    changed();
  };
  function externalInput(id:string) {
    return id.startsWith("i") && !!portSignal(id);
  }
  function arm() {
    source = trigger.value;
    detection = edge.value;
    for (const trace of active.values()) {
      const watch = source==="ext" ? externalInput(trace.signal.id) : source===trace.row.dataset.key;
      trace.previous = watch ? trace.signal.read() : undefined;
    }
    edge.hidden = !source;
    tail.parentElement!.hidden = !source;
  }
  trigger.onchange = () => {
    arm();
    if (captured!==undefined) clear();
    changed();
  };
  edge.onchange = () => { arm(); if (captured!==undefined) clear(); changed(); };
  tail.onchange = () => {
    if (tail.validity.valid && tail.value) after=tail.valueAsNumber;
    tail.valueAsNumber=after;
    if (captured!==undefined) clear();
    if (count<=after) setCount(after+1);
    else changed();
  };
  tail.onkeydown = e=>{if (e.key==="Enter") tail.blur();};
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
    if (pinRange) pinRange.hidden = false;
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
    cells.edit(target);
    if (target) document.addEventListener("pointerdown", dismissOutside);
    board.classList.add("picking");
    picker.hidden = true;
    if (pinRange) pinRange.hidden = true;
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
  picker.setAttribute("aria-label", "波形を追加");
  function listSignals(pins: Port[]) {
    const signals = pins.flatMap(portSignals);
    const options = document.createDocumentFragment();
    options.append(new Option("＋ 信号", ""), new Option("メイン画面で選択", "board"));
    for (const signal of signals) options.append(new Option(signal.label, signal.label));
    picker.replaceChildren(options);
    picker.onchange = () => {
      const index = picker.selectedIndex;
      picker.selectedIndex = 0;
      if (index === 1) selectOnBoard();
      if (index >= 2) append(signals[index - 2]);
    };
  }
  // A maximal board has 65,536 boundary signals. Keep just one range
  // in the native picker, independent of automatic I/O trace paging.
  if (pinRange) {
    const pages: Port[][] = [];
    pinRange.setAttribute("aria-label", "追加する信号のピン範囲");
    for (const side of directions) {
      const pins = bySide[side];
      for (let i=0; i<pins.length; i+=128) {
        const end = Math.min(i+128,pins.length);
        pinRange.add(new Option(names[side]+(i+1)+"–"+end,String(pages.length)));
        pages.push(pins.slice(i,end));
      }
    }
    picker.before(pinRange);
    pinRange.onchange = () => listSignals(pages[pinRange.selectedIndex]);
    listSignals(pages[0]);
  } else listSignals(ports);
  toggle.onclick = () => {
    finishSelection();
    expand(workspace.classList.contains("collapsed"));
    redraw();
    changed();
  };

  function markTrigger(trace:Trace,tick:number) {
    captured=tick;
    rearm.hidden=false;
    trace.row.classList.add("trigger-hit");
  }
  function recordedThrough(tick:number) {
    // Count actual ticks. Same-tick edits replace the last sample.
    if (captured!==undefined && tick-captured>=after) {
      lastTick=captured+after;
      frozen=true;
    } else lastTick=tick;
  }
  function clear() {
    for (const { samples, row } of active.values()) {
      samples.clear();
      row.classList.remove("trigger-hit");
    }
    frozen = false;
    captured = undefined;
    arm();
    rearm.hidden = true;
    lastTick = -1;
    cursor = undefined;
    redraw();
  }
  document.querySelector<HTMLButtonElement>("#clear-wave")!.onclick = clear;
  return {
    clear, redraw, probes,
    bindPort(button: HTMLButtonElement, port: Port) {
      bind(button, () => portSignals(port));
    },
    unbindPort: cells.onRemove,
    get recording() { return !frozen && active.size > 0; },
    capture(expected?:Uint16Array) {
      // Keep per-tick replay for a trigger or a different group of
      // probes selected while the worker was computing this frame.
      if (expected && (expected!==points || source)) return;
      if (!active.size || frozen || captured!==undefined || active.size>128) return;
      const sites=probes();
      if (buffer?.points!==sites) buffer=new ProbeWindow(sites);
      else buffer.clear();
      if (source) {
        for (const {signal:{read},previous,slot} of active.values()) {
          if (previous===undefined) continue;
          // A device can change a boundary input just before the first tick.
          if (!read.probe) {
            if (read()!==previous) return;
          } else {
            if (slot===undefined || slot<0 || buffer.trigger) return;
            buffer.trigger={slot,mask:read.probe.mask,edge:detection,previous,after};
          }
        }
      }
      return buffer;
    },
    finishCapture(window:ProbeWindow,tick:number) {
      const {trigger}=window;
      for (const trace of active.values()) {
        const {signal:{read},slot,samples}=trace;
        window.replay(samples,slot,read.probe?.mask ?? read());
        if (trigger && trace.previous!==undefined) {
          trace.previous=trigger.previous;
          if (trigger.age!==undefined) markTrigger(trace,tick-trigger.age);
        }
      }
      recordedThrough(tick);
    },
    // Limit replay work per worker reply, including off-screen signals.
    get batchLimit() { return frozen || !active.size ? 65535 : Math.max(1,Math.floor(65536/active.size)); },
    labels, sharedClock:decoder.sharedClock, setPs2:decoder.setPs2,
    watchedInput(port: Port) {
      const signals = boundary.get(port);
      return !!signals && pinned.has(signals[0].label);
    },
    get labelRevision() { return labelRevision; },
    initial: config.initial,
    syncIO() {
      if (followIO.checked && connections.sync()) {
        const previous = shownIO;
        updateIOPage();
        if (previous.length!==shownIO.length || previous.some((s,i)=>s!==shownIO[i])) refreshSelection();
      }
    },
    settings() {
      const x = selected % circuit.width + 1, y = Math.floor(selected / circuit.width) + 1;
      const flags = Number(follow.checked) + 2 * Number(workspace.classList.contains("collapsed")) +
        4 * Number(!followIO.checked);
      const extra = decoder.settings()+labelSuffix(labels);
      if (!extra && !page && flags === 1 && x === 1 && y === Math.min(3,circuit.height) && count === defaultCount &&
          !source && order.join() === automatic.join()) return "";
      const saved = order.map(id=>{
        const signal=portSignal(id);
        return signal && !pinned.has(signal.label) ? "a"+id : id;
      });
      if (page) saved.push("p"+page);
      if (source && after) saved.push("t"+after);
      return ["1",count,x + "-" + y,flags,edge.value + source,...saved].join(".") + extra;
    },
    select(index: number) {
      if (index === selected) return;
      const first = selected === -1;
      selected = index;
      if (first) {
        if (followIO.checked) connections.sync();
        updateIOPage();
      }
      if (follow.checked || first) refreshSelection();
      if (!first) changed();
    },
    dispose() {
      decoder.dispose();
      finishSelection();
      pinRange?.remove();
      observer.disconnect();
      visibility.disconnect();
      menu.hidePopover();
    },
    record(tick: number, paint = true, values?:Uint8Array, offset=0, remaining=0) {
      // A worker reply is replayed synchronously. Without a trigger, the
      // next full window overwrites these samples before any reader runs.
      // Keep the entire history capacity even if the view is zoomed in.
      if (!source && remaining >= sampleLimit) return;
      if (frozen) {
        if (paint) redraw();
        return;
      }
      const waiting = captured===undefined;
      for (const trace of active.values()) {
        const {read}=trace.signal;
        // A newly selected source first becomes observable at the end
        // of the in-flight batch. Do not synthesize its missing history.
        let next: number;
        if (values && read.probe) {
          if (trace.slot===undefined || trace.slot===-1) {
            if (trace.samples.length) trace.samples.clear();
            trace.slot=-1;
            continue;
          }
          next=Number((values[offset+trace.slot] & read.probe.mask)!==0);
        } else next=read();
        if (waiting && trace.previous!==undefined) {
          if (trace.slot!==-1 && triggered(detection,trace.previous,next)) markTrigger(trace,tick);
          trace.previous = next;
        }
        if (trace.slot===-1) trace.slot=undefined;
        trace.samples.record(next, tick === lastTick);
      }
      recordedThrough(tick);
      if (paint) redraw();
    },
  };
}
