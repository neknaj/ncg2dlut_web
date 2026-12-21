import { Cells } from "./viewport.ts";
import { workspace, localBytes, versions, key, exportProject } from "./history.ts";
import { createCircuit, loadEvents, type Side } from "./circuit.ts";
import { setupWaves } from "./waves.ts";
import { speedControl } from "./speed.ts";
import { readout } from "./readout.ts";
import { setupEditor, layout, fromLut, type Rule } from "./editor.ts";
import { createBinary, fragment, address, fileLimit, maxCells, unpack, type Design } from "./binary.ts";
import { createTools, selectRange } from "./selection.ts";
import { loadLut } from "@neknaj/ncg2dlut-wat";

const form = document.querySelector<HTMLFormElement>("#size")!;
const message = document.querySelector<HTMLElement>("#error")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const share = document.querySelector<HTMLButtonElement>("#share")!;
const file = document.querySelector<HTMLInputElement>("#file")!;
const undo = document.querySelector<HTMLButtonElement>("#undo")!;
const api = Promise.all([loadLut(), createBinary(), createTools()]);
let synced = false;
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
    previous?: { width: number; configs: Rule[][] }, restored?: Design, analyzer?: string | null) {
  const token = ++revision;
  const supported = width * height <= 65536;
  let preferRust = supported && new URLSearchParams(location.search).get("runtime") !== "wat";
  const preload = preferRust ? loadEvents().catch(() => undefined) : undefined;
  const [circuit, [lutApi, binary, tools]] = await Promise.all([createCircuit(width, height, undefined, error => {
    preferRust = false;
    console.warn(error);
    report("Rust 版の初期化に失敗したため WAT で実行");
  }), api]);
  if (token !== revision) return;
  const cache = new Map<bigint, Rule[]>();
  const configs = restored ? restored.luts.map(lut => {
    if (!cache.has(lut)) cache.set(lut, fromLut(lut, lutApi));
    return cache.get(lut)!;
  }) : layout(width, height, previous);
  dispose?.();
  const runtime = document.querySelector<HTMLSelectElement>("#runtime")!;
  const fast = document.querySelector<HTMLButtonElement>("#restart-fast")!;
  runtime.options[0].disabled = !supported;
  runtime.title = supported ? "実行方式を選択" : "65,536セルを超える回路は WAT で実行";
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
      if (!button.isConnected) board.append(button);
    }
  };

  let circuitAddress = "";
  function updateAddress() {
    if (!circuitAddress) return;
    const settings = waves.settings();
    history.replaceState(null, "", circuitAddress + (settings ? "&a=" + settings : ""));
  }
  const waves = setupWaves(ports, cells, circuit, analyzer, updateAddress);

  function render(record = true) {
    showTick("tick " + ticks, !running);
    const mode = loading ? "loading" : circuit.eventMode ? "events" : preferRust ? "edited" : "wat";
    if (currentMode !== mode) {
      currentMode = runtime.value = mode;
      fast.hidden = mode !== "edited";
      tick.title = circuit.eventMode ? "Rust / Wasm" : "WAT";
    }
    if (!cells.overview) visible.forEach(i => {
      const { button, side, index, high } = ports[i];
      const output = circuit.getOutput(side, index);
      const flags = Number(high) * 2 + Number(output);
      if (previousPorts[i] === flags) return;
      previousPorts[i] = flags;
      button.setAttribute("aria-pressed", String(high));
      button.classList.toggle("output", output);
      button.title = side + " " + index + "  in:" + Number(high) + " out:" + Number(output);
    });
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
  function snapshot(): Design {
    const luts = configs.map((_, i) => circuit.getLut(i % width + 1, Math.floor(i / width) + 1));
    return { width, height, luts };
  }
  const historyStack: bigint[][] = [];
  undo.disabled = true;
  function remember() {
    historyStack.push(snapshot().luts);
    if (historyStack.length > Math.min(32, Math.ceil(4194304 / configs.length))) historyStack.shift();
    undo.disabled = false;
  }
  function syncLink(label = "") {
    const id = ++revision;
    const oldHash = location.hash;
    circuitAddress = "";
    synced = false;
    share.disabled = true;
    const bytes = binary.encode(snapshot());
    const saved = persist(bytes, label).catch(() => {
      report("履歴を保存できません。ファイルで保存してください");
      return null;
    });
    Promise.all([fragment(bytes), saved]).then(([hash, local]) => {
      if (id !== revision || oldHash !== location.hash) return;
      circuitAddress = address(local, hash);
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
  const editor = setupEditor(cells, circuit, lutApi, configs, (index, lut) => {
    remember();
    circuit.setLut(index % width + 1, Math.floor(index / width) + 1, lut);
    render();
    syncLink();
  });
  const lutAt = editor.currentLut;
  configs.forEach((_, i) => circuit.setLut(i % width + 1, Math.floor(i / width) + 1, restored?.luts[i] ?? lutAt(i)));
  function replace(luts: bigint[]) {
    luts.forEach((value, i) => {
      const x = i % width + 1, y = Math.floor(i / width) + 1;
      if (value === circuit.getLut(x, y)) return;
      editor.replace(i, value);
      circuit.setLut(x, y, value);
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
      const { result, luts } = tools.perform(snapshot(), rect, op);
      if (op === "copy" || op === "cut") report(rect.w + "×" + rect.h + " をコピー");
      if (luts) {
        remember();
        replace(luts);
      }
      return result;
    } catch (error) {
      fail(error);
      return rect;
    }
  });
  undo.onclick = () => {
    const old = historyStack.pop();
    if (old) { replace(old); editor.select(selected); }
    undo.disabled = !historyStack.length;
  };
  document.querySelector<HTMLButtonElement>("#save")!.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([binary.encode(snapshot())], { type: "application/octet-stream" }));
    link.download = "circuit-" + width + "x" + height + ".ncg2dlut";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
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
    const factory = await loadEvents().catch(() => undefined);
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
    if (newWidth * newHeight > maxCells) {
      message.textContent = "表示できるのは 1048576 セルまで";
      return;
    }
    const lost = configs.some((_, i) =>
      (i % width >= newWidth || Math.floor(i / width) >= newHeight) && lutAt(i) !== 0n);
    if (lost && !confirm("範囲外のセルが消えます。サイズを変更しますか？")) {
      w.valueAsNumber = width;
      h.valueAsNumber = height;
      return;
    }
    const button = form.querySelector("button")!;
    button.disabled = true;
    try {
      await start(newWidth, newHeight, {
        width, configs,
      }, undefined, waves.settings());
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
    if (source && source.size > fileLimit) throw new Error("回路は1048576セルまで");
    const [, binary] = await api;
    const query = params();
    const bytes = source ? new Uint8Array(await source.arrayBuffer())
      : query.has("c") ? await unpack("#c=" + query.get("c")) : await localBytes(query.get("l"));
    const design = binary.decode(bytes);
    if (id !== revision) return;
    if (source && refreshLink && !confirm("現在の回路を読み込んだ回路に置き換えますか？")) {
      refreshLink();
      return;
    }
    persist = workspace(source ? null : query.get("l"), report);
    await start(design.width, design.height, undefined, design, source ? null : query.get("a"));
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
    link.download = "circuit.bundle";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) { window.alert(String(error)); }
  finally { download.disabled = false; }
};
document.querySelector<HTMLButtonElement>("#versions")!.onclick = async () => {
  try {
    const entries = document.querySelector("#entries")!;
    const links = await Promise.all((await versions()).map(async item => {
      const a = document.createElement("a");
      a.textContent = [new Date(item.time).toLocaleString(), item.repo.slice(0,6),
        item.change.slice(0,6), item.message || "自動保存"].join("  ");
      a.href = address(key(item), await fragment(new Uint8Array(item.bytes)));
      a.target = "_blank";
      a.rel = "noopener";
      if (params().get("l") === key(item)) a.setAttribute("aria-current", "page");
      return a;
    }));
    entries.replaceChildren(...links);
    download.disabled = !synced || !params().has("l");
    document.querySelector<HTMLDialogElement>("#history")!.showModal();
    receiving ??= Promise.all([api, import("./receive.ts")]).then(([[, codec], ui]) =>
      ui.setupReceive(codec, () => synced));
    await receiving;
  } catch (error) { fail(error); }
};
((params().has("c") || params().has("l")) ? open() : start(8, 5)).catch(fail);
