import { Cells } from "./viewport.ts";
import { workspace, localBytes, exportProject, projectName, renameProject } from "./history.ts";
import { createCircuit, loadEvents, type Circuit, type Side } from "./circuit.ts";
import { setupWaves } from "./waves.ts";
import { describePort } from "./ports.ts";
import { speedControl } from "./speed.ts";
import { readout } from "./readout.ts";
import { setupEditor, layout } from "./editor.ts";
import { createBinary, fragment, address, fileDimensions, historyLimit, historyBytes, unpack, type Design } from "./binary.ts";
import { createTools, selectRange, type Rect } from "./selection.ts";
import { loadLut } from "@neknaj/ncg2dlut-wat";

const form = document.querySelector<HTMLFormElement>("#size")!;
const message = document.querySelector<HTMLElement>("#error")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const share = document.querySelector<HTMLButtonElement>("#share")!;
const file = document.querySelector<HTMLInputElement>("#file")!;
const undo = document.querySelector<HTMLButtonElement>("#undo")!;
const api = Promise.all([loadLut(), createBinary(), createTools()]);
let synced = false;
let unsavedFile = false;
window.addEventListener("beforeunload", e => {
  if (unsavedFile) { e.preventDefault(); e.returnValue = true; }
});
let revision = 0;
let running = true;
let interval = 0;
let restart: (() => void) | undefined;
speedControl(value => {
  interval = value;
  if (running) restart?.();
});
const warning = document.querySelector<HTMLElement>("#paused-warning")!;
let warningTimer: number;

function hideWarning() {
  clearTimeout(warningTimer);
  warning.hidden = true;
}

function warnPaused(port: HTMLElement) {
  const rect = port.getBoundingClientRect();
  clearTimeout(warningTimer);
  warning.hidden = false;
  const x = rect.left + (rect.width - warning.offsetWidth) / 2;
  const above = rect.top - warning.offsetHeight - 6;
  warning.style.left = Math.max(8, Math.min(x, innerWidth - warning.offsetWidth - 8)) + "px";
  warning.style.top = (above >= 8 ? above : rect.bottom + 6) + "px";
  warningTimer = window.setTimeout(hideWarning, 3000);
}
let dispose: (() => void) | undefined;
let refreshLink: (() => void) | undefined;
let persist = workspace(null, report);
const params = () => new URLSearchParams(location.hash.slice(1));
const nameField = document.querySelector<HTMLInputElement>("#project-name")!;
const pageTitle = document.title;
function showName(name: string) {
  nameField.value = name;
  document.title = name ? name + " – " + pageTitle : pageTitle;
}
async function identify(local: string | null) {
  const repo = local?.split(".")[0] ?? "";
  if (nameField.dataset.repo === repo) return;
  nameField.dataset.repo = repo;
  nameField.disabled = true;
  showName("");
  if (!repo) return;
  const name = await projectName(repo);
  if (nameField.dataset.repo !== repo) return;
  showName(name ?? "");
  nameField.disabled = false;
}
nameField.onkeydown = e => { if (e.key === "Enter") nameField.blur(); };
nameField.onchange = async () => {
  const repo = nameField.dataset.repo;
  if (!repo) return;
  const name = nameField.value.trim();
  try {
    await renameProject(repo, name);
    if (nameField.dataset.repo === repo) showName(name);
  } catch (error) { fail(error); }
};
function fileName(fallback: string) {
  return nameField.value.trim().replace(/[\\/:*?"<>|]/g, "_") || fallback;
}
const checkpoint = document.querySelector<HTMLButtonElement>("#checkpoint")!;
checkpoint.disabled = true;
let noticeTimer: number;

function report(text: string) {
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.textContent = ""; }, 6000);
}

function fail(error: unknown) {
  report(error instanceof Error ? error.message : String(error));
}

async function start(width: number, height: number,
    previous?: Circuit, restored?: Design | File, analyzer?: string | null) {
  const token = ++revision;
  const frontier = width * height > 65536;
  let preferRust = new URLSearchParams(location.search).get("runtime") !== "wat";
  const preload = preferRust ? loadEvents(frontier).catch(() => undefined) : undefined;
  const [circuit, [lutApi, binary, tools]] = await Promise.all([createCircuit(width, height, undefined, error => {
    preferRust = false;
    console.warn(error);
    report("Rust 版の初期化に失敗したため WAT で実行");
  }), api]);
  if (token !== revision) return;
  const large = width * height > historyLimit;
  if (restored instanceof File) await circuit.loadFile(restored);
  else if (restored) restored.luts.forEach((value,i) =>
    circuit.setLut(i % width + 1, Math.floor(i / width) + 1, value));
  else if (previous) circuit.loadFrom(previous);
  else layout(circuit, lutApi);
  if (token !== revision) return;
  dispose?.();
  unsavedFile = large && !!previous;
  document.querySelector<HTMLElement>("#file-mode")!.hidden = !large;
  if (large) {
    nameField.dataset.repo = "";
    nameField.disabled = false;
    showName(restored instanceof File ? restored.name.replace(/\.[^.]*$/, "") : nameField.value);
    persist = workspace(null, report);
  }
  previous = undefined;
  restored = undefined;
  const runtime = document.querySelector<HTMLSelectElement>("#runtime")!;
  const badge = document.querySelector<HTMLElement>("#runtime-badge")!;
  const fast = document.querySelector<HTMLButtonElement>("#restart-fast")!;
  runtime.title = frontier ? "Rust は出力変化のある辺から隣接セルを更新" : "実行方式を選択";
  let loading = !!preload, request = 0;
  let currentMode = "";
  form.querySelector<HTMLInputElement>("#width")!.valueAsNumber = width;
  form.querySelector<HTMLInputElement>("#height")!.valueAsNumber = height;
  const board = document.querySelector<HTMLElement>("#cells")!;
  board.replaceChildren();
  board.style.setProperty("--cols", String(width + 2));
  board.style.setProperty("--rows", String(height + 2));
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const step = document.querySelector<HTMLButtonElement>("#step")!;
  const tick = document.querySelector<HTMLOutputElement>("#tick")!;
  const showTick = readout(tick, "#eee", true);
  const cells = new Cells();
  const ports: { button: HTMLButtonElement; side: Side; index: number; high: boolean }[] = [];
  let ticks = 0;
  let timer: number | undefined;
  let frame: number | undefined;

  for (let y = 0; y <= height + 1; y++) {
    for (let x = 0; x <= width + 1; x += y > 0 && y <= height ? width + 1 : 1) {
      const edgeX = x === 0 || x === width + 1;
      const edgeY = y === 0 || y === height + 1;
      if (edgeX && edgeY) continue;
      const button = document.createElement("button");
      button.style.gridArea = (y + 1) + " / " + (x + 1);

      const side: Side = x === 0 ? "left" : x > width ? "right" : y === 0 ? "up" : "down";
      const index = edgeX ? y : x;
      const entry = { button, side, index, high: false };
      ports.push(entry);
      button.className = "port";
      button.textContent = String(index);
      button.setAttribute("aria-label", side + " " + index);
      button.onclick = () => {
        entry.high = !entry.high;
        circuit.setInput(side, index, entry.high);
        render();
        if (!running) warnPaused(button);
      };
    }
  }

  const previousPorts = new Int8Array(ports.length).fill(-1);
  let visible: number[] = [];
  cells.onBounds = (left, top, right, bottom) => {
    // Port order is top, alternating left/right, then bottom.
    const next = new Set<number>();
    for (let x = left; x < right; x++) {
      if (!top) next.add(x);
      if (bottom === height) next.add(width + 2 * height + x);
    }
    for (let y = top; y < bottom; y++) {
      if (!left) next.add(width + 2 * y);
      if (right === width) next.add(width + 2 * y + 1);
    }
    for (const i of visible) if (!next.has(i)) ports[i].button.remove();
    visible = [...next];
    for (const i of visible) {
      const button = ports[i].button;
      if (!button.isConnected) { previousPorts[i] = -1; board.append(button); }
    }
  };

  let circuitAddress = "";
  function updateAddress() {
    if (!circuitAddress) return;
    const settings = encodeURIComponent(waves.settings()).replaceAll("%3A",":").replaceAll("%2C",",");
    history.replaceState(null, "", circuitAddress + (settings ? "&a=" + settings : ""));
  }
  const waves = setupWaves(ports, cells, circuit, analyzer, updateAddress, ()=>render(false));
  let portLayout = -1, portLabels = -1;

  function render(record = true) {
    showTick("tick " + ticks, !running);
    const mode = loading ? "loading" : circuit.eventMode ? "events" : preferRust ? "edited" : "wat";
    if (currentMode !== mode) {
      currentMode = runtime.value = mode;
      fast.hidden = mode !== "edited";
      badge.textContent = circuit.eventMode ? "RS" : "WAT";
      badge.classList.toggle("rs", circuit.eventMode);
      badge.title = tick.title = circuit.eventMode ? "Rust / Wasm" : "WAT";
    }
    const relabel = portLayout !== circuit.layoutRevision || portLabels !== waves.labelRevision;
    if (!cells.overview) visible.forEach(i => {
      const { button, side, index, high } = ports[i];
      const output = circuit.getOutput(side, index);
      const flags = Number(high) * 2 + Number(output);
      if (relabel || previousPorts[i] === -1) describePort(circuit,side,index,button,waves.labels);
      else if (previousPorts[i] === flags) return;
      previousPorts[i] = flags;
      button.setAttribute("aria-pressed", String(high));
      button.classList.toggle("output", output);
      button.title = button.dataset.description + "  in:" + Number(high) + " out:" + Number(output);
    });
    if (!cells.overview) {
      portLayout = circuit.layoutRevision;
      portLabels = waves.labelRevision;
    }
    cells.draw();
    editor.paintSelection();
    if (record) waves.record(ticks);
    else waves.redraw();
  }

  function advance() {
    circuit.step();
    ticks++;
    render();
  }

  let pending = false;
  function stop() {
    if (pending) { render(false); pending = false; }
    if (!running) showTick("tick " + ticks, true);
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = "run";
    step.disabled = false;
  }

  function run() {
    hideWarning();
    stop();
    if (interval <= 0) {
      const budget = interval === 0 ? 4 : 8;
      const batch = () => {
        // Reserve time for drawing. A large circuit may need the entire
        // simulation budget for a single step, including its wave samples.
        const start = performance.now();
        const limit = -interval || (circuit.eventMode ? 65535 : 256);
        for (let i = 1; i <= limit; i++) {
          circuit.step();
          waves.record(++ticks, false);
          const elapsed = performance.now() - start;
          if (elapsed + elapsed / i >= budget) break;
        }
        render(false);
        frame = requestAnimationFrame(batch);
      };
      frame = requestAnimationFrame(batch);
    } else {
      timer = window.setInterval(() => {
        circuit.step();
        waves.record(++ticks, false);
        if (pending) return;
        pending = true;
        frame = requestAnimationFrame(() => { pending = false; render(false); });
      }, interval);
    }
    play.textContent = "stop";
    step.disabled = true;
  }

  dispose = () => { request++; hideWarning(); stop(); cells.dispose(); waves.dispose(); circuit.dispose(); };
  const whole = {x:0, y:0, w:width, h:height};
  function snapshot(area = whole): Design {
    const {x, y, w, h} = area;
    if (w * h > historyLimit) throw new Error("一度に編集できる範囲は1,048,576セルまで");
    const luts = Array.from({length:w*h}, (_, i) =>
      circuit.getLut(x + i % w + 1, y + Math.floor(i / w) + 1));
    return {width:w, height:h, luts};
  }
  const historyStack: {area: Rect; luts: bigint[]}[] = [];
  let undoCells = 0;
  undo.disabled = true;
  function remember(area: Rect, luts = snapshot(area).luts) {
    historyStack.push({area, luts});
    undoCells += luts.length;
    while (historyStack.length > 32 || undoCells > 4194304) undoCells -= historyStack.shift()!.luts.length;
    undo.disabled = false;
  }
  function syncLink(label = "") {
    const id = ++revision;
    const oldHash = location.hash;
    circuitAddress = "";
    synced = false;
    share.disabled = true;
    if (large) {
      checkpoint.disabled = true;
      share.title = "大規模回路は .ncg2dlut で共有";
      history.replaceState(null, "", location.pathname + location.search);
      return;
    }
    const bytes = binary.encode(snapshot());
    const saved = persist(bytes, label).catch(() => {
      report("履歴を保存できません。ファイルで保存してください");
      return null;
    });
    Promise.all([fragment(bytes), saved]).then(([hash, local]) => {
      if (id !== revision || oldHash !== location.hash) return;
      circuitAddress = address(local, hash);
      void identify(local).catch(fail);
      if (circuitAddress) updateAddress();
      else history.replaceState(null, "", location.pathname + location.search);
      synced = true;
      share.disabled = !hash;
      share.title = hash ? "" : "大きな回路は .ncg2dlut または Bundle で共有";
      checkpoint.disabled = !local;
      if (label && local) report("履歴に記録しました");
    }).catch(error => { if (id === revision) fail(error); });
  }
  refreshLink = syncLink;
  checkpoint.onclick = () => {
    const label = prompt("この版のメモ")?.trim();
    if (label) syncLink(label);
  };
  const editor = setupEditor(cells, circuit, lutApi, (index, lut) => {
    remember({x:index % width, y:Math.floor(index / width), w:1, h:1});
    unsavedFile = large;
    circuit.setLut(index % width + 1, Math.floor(index / width) + 1, lut);
    render();
    syncLink();
  });
  function replace(area: Rect, luts: bigint[]) {
    unsavedFile = large;
    luts.forEach((value, i) => {
      const x = area.x + i % area.w + 1, y = area.y + Math.floor(i / area.w) + 1;
      if (value === circuit.getLut(x, y)) return;
      circuit.setLut(x, y, value);
      editor.replace((y - 1) * width + x - 1);
    });
    render();
    syncLink();
  }
  let selected = waves.initial ?? editor.initial;
  if (selected !== editor.initial) editor.select(selected);
  waves.select(selected);
  selectRange(cells, width, selected, i => {
    selected = i;
    editor.select(i);
    waves.select(i);
  }, (rect, op) => {
    try {
      const swap = op === "rotate90" || op === "rotate270";
      const target = op === "paste" ? tools.clipboard() : swap ? {w:rect.h,h:rect.w} : rect;
      const area = {...rect, w:Math.max(rect.w,target.w), h:Math.max(rect.h,target.h)};
      if (area.x + area.w > width || area.y + area.h > height) throw new Error("範囲が盤面からはみ出すため中止");
      const before = snapshot(area);
      const { result, luts } = tools.perform(before, {...rect,x:0,y:0}, op);
      if (op === "copy" || op === "cut") report(rect.w + "×" + rect.h + " をコピー");
      if (luts) {
        remember(area, before.luts);
        replace(area, luts);
      }
      return {...result,x:rect.x,y:rect.y};
    } catch (error) {
      fail(error);
      return rect;
    }
  });
  undo.onclick = () => {
    const old = historyStack.pop();
    if (old) { undoCells -= old.luts.length; replace(old.area, old.luts); editor.select(selected); }
    undo.disabled = !historyStack.length;
  };
  document.querySelector<HTMLButtonElement>("#save")!.onclick = async () => {
    const id = revision;
    try {
    const data = await circuit.file();
    if (id !== revision) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(data);
    link.download = fileName("circuit-" + width + "x" + height) + ".ncg2dlut";
    link.click();
    unsavedFile = false;
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) { fail(error); }
  };
  share.onclick = async () => {
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      report("URLをコピー（" + url.length + "文字）");
    } catch {
      window.prompt("共有URLをコピー", url);
    }
  };
  step.onclick = () => { hideWarning(); advance(); };
  play.onclick = () => {
    running = !running;
    if (running) run();
    else stop();
  };
  function reset() {
    hideWarning();
    circuit.reset();
    for (const port of ports) port.high = false;
    ticks = 0;
    waves.clear();
    render();
  }
  document.querySelector<HTMLButtonElement>("#reset")!.onclick = reset;
  fast.onclick = () => {
    reset();
    if (!running) {
      running = true;
      run();
    }
  };
  function setPreference(rust: boolean) {
    preferRust = rust;
    const url = new URL(location.href);
    if (rust) url.searchParams.delete("runtime");
    else url.searchParams.set("runtime", "wat");
    history.replaceState(null, "", url);
  }
  runtime.onchange = async () => {
    const id = ++request;
    if (running && frame === undefined && timer === undefined) run();
    if (runtime.value === "wat") {
      loading = false;
      circuit.selectWat();
      setPreference(false);
      render(false);
      return;
    }
    loading = true;
    render(false);
    const factory = await loadEvents(frontier).catch(() => undefined);
    if (id !== request) return;
    loading = false;
    if (!factory) {
      report("Rust 版を読み込めなかったため WAT で実行");
    } else if (circuit.selectEvents(factory)) {
      setPreference(true);
    } else if (confirm("Rust への切り替えには reset が必要です。入力・出力・波形・tick を初期化しますか？")) {
      setPreference(true);
      reset();
      return;
    } else if (!preferRust) circuit.selectWat();
    render(false);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const w = form.querySelector<HTMLInputElement>("#width")!;
    const h = form.querySelector<HTMLInputElement>("#height")!;
    const newWidth = w.valueAsNumber;
    const newHeight = h.valueAsNumber;
    message.textContent = "";
    if (width === newWidth && height === newHeight) return;
    const lost = (newWidth < width || newHeight < height) && circuit.occupied.some((used, i) =>
      !!used && (i % width >= newWidth || Math.floor(i / width) >= newHeight));
    if (lost && !confirm("範囲外のセルが消えます。サイズを変更しますか？")) {
      w.valueAsNumber = width;
      h.valueAsNumber = height;
      return;
    }
    const button = form.querySelector("button")!;
    button.disabled = true;
    try {
      await start(newWidth, newHeight, circuit, undefined, waves.settings());
    } catch (error) {
      message.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  };
  cells.mount(board, circuit, render);
  render();
  syncLink();
  restart = run;
  // Show the board immediately. A slow network must not block simulation.
  if (!preload) {
    if (running) run();
    return;
  }
  const id = request;
  const timerId = window.setTimeout(() => {
    if (id === request && running && frame === undefined && timer === undefined) run();
  }, 250);
  const factory = await preload;
  clearTimeout(timerId);
  if (id !== request) return;
  loading = false;
  if (!factory) {
    preferRust = false;
    report("Rust 版を読み込めなかったため WAT で実行");
  } else circuit.selectEvents(factory);
  render(false);
  if (running && frame === undefined && timer === undefined) run();
}

async function open(source?: File) {
  const id = ++revision;
  try {
    const [, binary] = await api;
    const query = params();
    const large = source && source.size > historyBytes;
    const small = large ? undefined :
      binary.decode(source ? new Uint8Array(await source.arrayBuffer())
        : query.has("c") ? await unpack("#c=" + query.get("c")) : await localBytes(query.get("l")));
    const design = small ?? await fileDimensions(source!);
    if (id !== revision) return;
    if (source && refreshLink && !confirm("現在の回路を読み込んだ回路に置き換えますか？")) {
      refreshLink();
      return;
    }
    if (!large) persist = workspace(source ? null : query.get("l"), report);
    await start(design.width, design.height, undefined, small ?? source, source ? null : query.get("a"));
  } catch (error) {
    if (id !== revision) return;
    fail(error);
    if (!refreshLink) await start(8, 5);
    else refreshLink();
  }
}
document.querySelector<HTMLButtonElement>("#open")!.onclick = () => file.click();
file.onchange = () => {
  const source = file.files?.[0];
  file.value = "";
  if (source) void open(source);
};
window.addEventListener("hashchange", () => {
  if ((params().has("c") || params().has("l"))) void open();
});
share.disabled = true;
const download = document.querySelector<HTMLButtonElement>("#bundle")!;
let receiving: Promise<void> | undefined;
download.onclick = async () => {
  download.disabled = true;
  try {
    const data = await exportProject(params().get("l")!);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    link.download = fileName("circuit") + ".bundle";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) { window.alert(String(error)); }
  finally { download.disabled = false; }
};
document.querySelector<HTMLButtonElement>("#versions")!.onclick = async () => {
  try {
    const [[,codec], ui] = await Promise.all([api, import("./projects.ts")]);
    download.disabled = !synced || !params().has("l");
    await ui.browse(codec, params().get("l"), () => synced);
    receiving ??= Promise.all([api, import("./receive.ts")]).then(([[, codec], ui]) =>
      ui.setupReceive(codec, () => synced));
    await receiving;
  } catch (error) { fail(error); }
};
((params().has("c") || params().has("l")) ? open() : start(8, 5)).catch(fail);
