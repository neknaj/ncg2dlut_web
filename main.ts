import { Cells } from "./viewport.ts";
import { workspace, localBytes, exportProject, projectName, renameProject, saveView } from "./history.ts";
import { createCircuit, loadEvents, type Circuit, type Side } from "./circuit.ts";
import { setupWaves } from "./waves.ts";
import { boundaryPins, describePort, portConnections, portLights, type Port } from "./ports.ts";
import { setupIO } from "./io.ts";
import { welcomeScreen } from "./welcome.ts";
import { runFrame, speedControl, workerBudget } from "./speed.ts";
import { readout } from "./readout.ts";
import { rateDisplay } from "./rates.ts";
import { setupEditor, layout } from "./editor.ts";
import { createBinary, fragment, address, fileDimensions, historyLimit, historyBytes, unpack, type Design } from "./binary.ts";
import { sealHistory, validateHistory } from "./history-image.ts";
import { createTools, selectRange, type Rect } from "./selection.ts";
import { transformSession } from "./selection-task.ts";
import { yieldTask } from "./background.ts";
import { loadLut } from "@neknaj/ncg2dlut-wat";

const form = document.querySelector<HTMLFormElement>("#size")!;
const message = document.querySelector<HTMLElement>("#error")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const share = document.querySelector<HTMLButtonElement>("#share")!;
const file = document.querySelector<HTMLInputElement>("#file")!;
const undo = document.querySelector<HTMLButtonElement>("#undo")!;
const api = Promise.all([loadLut(), createBinary(), createTools()]);
const exampleButton = document.querySelector<HTMLButtonElement>("#examples-open")!;
const startTools = document.querySelector<HTMLElement>("#start-tools")!;
const welcome = document.querySelector<HTMLDialogElement>("#welcome")!;
const versions = document.querySelector<HTMLButtonElement>("#versions")!;
const analysisButton = document.querySelector<HTMLButtonElement>("#analysis-open")!;
const analysisDialog = document.querySelector<HTMLDialogElement>("#analysis")!;
document.querySelector<HTMLButtonElement>("#new-tab")!.onclick = () => {
  window.open(location.pathname, "_blank", "noopener");
};
const examplesRequested = () => location.hash === "#example" || location.hash === "#examples";
const guide=document.querySelector<HTMLButtonElement>("#tutorial-open")!;
guide.onclick=()=>void import("./tutorial/index.ts").then(m=>m.contents()).catch(fail);
const narrow = window.matchMedia("(max-width: 900px)");
function placeExamples() {
  // On small screens the editor sidebar appears below the entire board.
  if (narrow.matches) document.querySelector(".files")!.prepend(startTools);
  else document.querySelector(".app-title")!.append(startTools);
}
placeExamples();
narrow.onchange = placeExamples;
if (document.fullscreenEnabled) {
  const toggle = document.querySelector<HTMLButtonElement>("#fullscreen")!;
  const root = document.documentElement;
  const sync = () => {
    const active = document.fullscreenElement === root;
    toggle.setAttribute("aria-pressed", String(active));
    toggle.title = active ? "全画面表示を終了（Esc）" : "全画面表示";
  };
  document.addEventListener("fullscreenchange", sync);
  sync();
  toggle.hidden = false;
  toggle.onclick = async () => {
    if (toggle.hasAttribute("aria-busy")) return;
    toggle.setAttribute("aria-busy", "true");
    try {
      if (document.fullscreenElement === root) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch {
      report("全画面表示を切り替えられません。ブラウザーの全画面表示の設定を確認してください。");
    } finally {
      toggle.removeAttribute("aria-busy");
    }
  };
}
exampleButton.onclick = async () => {
  try {
    const {examples}=await import("./examples.ts");
    examples();
  } catch (e) {fail(e);}
};
let synced = false;
let unsavedFile = false;
window.addEventListener("beforeunload", e => {
  if (unsavedFile) { e.preventDefault(); e.returnValue = true; }
});
let revision = 0;
let incoming: Circuit | undefined;
let running = true;
let interval = 0;
let restart: (() => void) | undefined;
const setSpeed = speedControl(value => {
  interval = value;
  if (running) restart?.();
});
const warning = document.querySelector<HTMLElement>("#paused-warning")!;
const settingsButton = warning.querySelector("button")!;
let warningTimer: number;

function hideWarning() {
  clearTimeout(warningTimer);
  warning.hidden = true;
  settingsButton.onclick = null;
}

function warnPort(port: HTMLElement, owner?: string, showSettings?: () => void) {
  const rect = port.getBoundingClientRect();
  clearTimeout(warningTimer);
  warning.querySelector("strong")!.textContent = owner
    ? port.dataset.pin + " の入力は " + owner + " が制御中" : "シミュレーション停止中";
  warning.querySelector("span")!.textContent = owner
    ? "手動で切り替えるには I/O の接続を切断する。" : "入力は step または run で伝搬します";
  settingsButton.hidden = !owner;
  settingsButton.onclick = () => { hideWarning(); showSettings?.(); };
  warning.hidden = false;
  const x = rect.left + (rect.width - warning.offsetWidth) / 2;
  const above = rect.top - warning.offsetHeight - 6;
  warning.style.left = Math.max(8, Math.min(x, innerWidth - warning.offsetWidth - 8)) + "px";
  warning.style.top = (above >= 8 ? above : rect.bottom + 6) + "px";
  warningTimer = window.setTimeout(hideWarning, owner ? 6500 : 3000);
}
let dispose: (() => void) | undefined;
let refreshLink: (() => void) | undefined;
let persist = workspace(null, report);
const params = () => new URLSearchParams(location.hash.slice(1));
const ioParams = (query:URLSearchParams) => query.getAll("io").join("~") || null;
function hasProject(query: URLSearchParams) {
  return query.has("c") || query.has("l") || !!query.get("example");
}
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
  const reason = error instanceof Error ? error.message : String(error);
  const message = reason === "CRC mismatch" ? "回路ファイルの CRC が一致しないため、読み込みを中止しました。" : reason;
  if (welcome.open) document.querySelector("#welcome-error")!.textContent = message;
  else report(message);
}

async function start(width: number, height: number,
    previous?: Circuit, restored?: Design | Uint8Array<ArrayBuffer> | File | null, analyzer?: string | null, ioSettings = ioParams(params()), demoHigh=false,
    token = ++revision, project?: ReturnType<typeof workspace>) {
  incoming?.dispose();
  incoming = undefined;
  const extended = width * height > 65536 || width>4096 || height>4096;
  let preferRust = new URLSearchParams(location.search).get("runtime") !== "wat";
  const preload = preferRust ? loadEvents(extended).catch(() => undefined) : undefined;
  const [circuit, [lutApi, ,tools]] = await Promise.all([createCircuit(width, height, undefined, error => {
    preferRust = false;
    console.warn(error);
    report("Rust 版の初期化に失敗したため WAT で実行");
  }), api]);
  if (token !== revision) { circuit.dispose(); return; }
  const large = width * height > historyLimit;
  let image: {version:number; bytes:Promise<Uint8Array<ArrayBuffer>>} | undefined;
  if (restored instanceof File) {
    incoming = circuit;
    const status = welcome.open ? document.querySelector("#welcome-error")! : notice;
    const text = "回路ファイルを検証中…";
    clearTimeout(noticeTimer);
    status.textContent = text;
    try { await circuit.loadFile(restored); }
    catch (error) { circuit.dispose(); throw error; }
    finally {
      if (incoming === circuit) incoming = undefined;
      if (!incoming && status.textContent === text) status.textContent = "";
    }
  }
  else if (restored instanceof Uint8Array) {
    circuit.loadLayout(restored);
    image = {version:circuit.layoutRevision,bytes:Promise.resolve(restored)};
  }
  else if (restored) restored.luts.forEach((value,i) =>
    circuit.setLut(i % width + 1, Math.floor(i / width) + 1, value));
  else if (previous) {
    incoming = circuit;
    try { await circuit.resizeFrom(previous); }
    catch (error) {
      circuit.dispose();
      if (token !== revision) return;
      throw error;
    }
    finally { if (incoming === circuit) incoming = undefined; }
  }
  else if (restored !== null) layout(circuit, lutApi);
  if (token !== revision) { circuit.dispose(); return; }
  dispose?.();
  unsavedFile = large && !!previous;
  document.querySelector<HTMLElement>("#file-mode")!.hidden = !large;
  if (large) {
    nameField.dataset.repo = "";
    nameField.disabled = false;
    showName(restored instanceof File ? restored.name.replace(/\.[^.]*$/, "") : nameField.value);
    persist = workspace(null, report);
  } else if (project) {
    persist = project;
    // Until the new project's first write finishes, the previous name and
    // memo button would still address the previously open project.
    nameField.dataset.repo = "";
    nameField.disabled = true;
    showName("");
    checkpoint.disabled = true;
  }
  previous = undefined;
  restored = undefined;
  const runtime = document.querySelector<HTMLSelectElement>("#runtime")!;
  const badge = document.querySelector<HTMLElement>("#runtime-badge")!;
  const fast = document.querySelector<HTMLButtonElement>("#restart-fast")!;
  runtime.title = "実行方式を選択";
  let loading = !!preload, request = 0;
  let currentMode = "";
  form.querySelector<HTMLInputElement>("#width")!.valueAsNumber = width;
  form.querySelector<HTMLInputElement>("#height")!.valueAsNumber = height;
  const board = document.querySelector<HTMLElement>("#cells")!;
  board.replaceChildren();
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const step = document.querySelector<HTMLButtonElement>("#step")!;
  const tick = document.querySelector<HTMLOutputElement>("#tick")!;
  const showTick = readout(tick, "#eee", true);
  let progressTimer: number | undefined;
  function progress(waiting: boolean) {
    if (waiting) {
      if (progressTimer !== undefined) return;
      step.setAttribute("aria-busy","true");
      progressTimer=window.setTimeout(()=>{step.textContent="計算中";},120);
    } else if (progressTimer !== undefined) {
      clearTimeout(progressTimer);
      progressTimer=undefined;
      step.removeAttribute("aria-busy");
      if (step.textContent!=="step") step.textContent="step";
    }
  }
  const cells = new Cells();
  const ports: Port[] = [];
  let ticks = 0;
  let stepping = false, simulation = 0, inputChanged = false;
  // Scheduling is independent of the file and local history limits.
  const offload = width * height >= 512 * 1024;
  let timer: number | undefined;
  let frame: number | undefined;

  // I/O devices and traces keep their pins even when the board is zoomed
  // out or scrolled away. Only visible pins need a button.
  function toggle(this: Port) {
    const {button, side, index, driven} = this;
    if (driven) {
      if (button) warnPort(button, driven, ()=>io.showSettings(this));
      return;
    }
    hideWarning();
    if (!this.high && !(button ? button.classList.contains("connected-in")
        : portConnections(circuit,side,index).input)) return;
    this.high = !this.high;
    circuit.setInput(side, index, this.high);
    if (stepping) inputChanged = true;
    render(!stepping);
    if (!running && button) warnPort(button);
  }
  // A full-size board has 32,768 pins. Only mounted buttons, watched
  // traces and I/O devices need a reader with a live probe.
  class Pin implements Port {
    readonly side: Side;
    readonly index: number;
    high: boolean;
    toggle = toggle;
    private reader?: Port["output"];
    constructor(side: Side, index: number) {
      this.side = side;
      this.index = index;
      this.high = demoHigh && side==="left" && index===3;
      if (this.high) circuit.setInput(side,index,true);
    }
    get output() {
      return this.reader ??= circuit.outputReader(this.side, this.index);
    }
  }
  for (let x=1; x<=width; x++) ports.push(new Pin("up",x));
  for (let y=1; y<=height; y++) ports.push(new Pin("left",y),new Pin("right",y));
  for (let x=1; x<=width; x++) ports.push(new Pin("down",x));

  function portTitle(button:HTMLButtonElement, flags:number) {
    button.title=button.dataset.description+"  in:"+((flags>>1)&1)+" out:"+(flags&1);
  }
  let hovered: HTMLButtonElement | undefined;
  let autoPins = false;
  function placePort(button: HTMLButtonElement, {side,index}: Port) {
    const x = side==="left" ? 0 : side==="right" ? width+1 : index;
    const y = side==="up" ? 0 : side==="down" ? height+1 : index;
    button.style.gridArea = (y + 1) + " / " + (x + 1);
  }
  function mountPort(i: number) {
    const pin = ports[i];
    const {side,index} = pin;
    const button = document.createElement("button");
    button.className = "port";
    button.dataset.pin = side[0].toUpperCase()+index;
    button.setAttribute("aria-label", side + " " + index);
    if (!autoPins) placePort(button,pin);
    button.onpointerenter=()=>{ hovered=button; portTitle(button,previousPorts[i]); };
    button.onpointerleave=()=>{ if (hovered===button) hovered=undefined; };
    button.onfocus=()=>portTitle(button,previousPorts[i]);
    button.onclick = () => { if (!io.intercept(button)) pin.toggle(); };
    waves.bindPort(button,pin);
    return button;
  }

  const previousPorts = new Int8Array(ports.length).fill(-1);
  let visible: number[] = [];
  let tinyPorts = false;
  let lights: ReturnType<typeof portLights> | undefined, relight=false;
  let edgeLayout: Parameters<typeof portLights> | undefined;
  cells.onBounds = (left, top, right, bottom, target, pitch) => {
    lights?.remove();
    relight=!!lights;
    lights=undefined;
    edgeLayout=undefined;
    // Port order is top, alternating left/right, then bottom.
    const next = new Set<number>();
    for (let x = left; target && x < right; x++) {
      if (!top) next.add(x);
      if (bottom === height) next.add(width + 2 * height + x);
    }
    for (let y = top; target && y < bottom; y++) {
      if (!left) next.add(width + 2 * y);
      if (right === width) next.add(width + 2 * y + 1);
    }
    for (const i of visible) if (!next.has(i)) {
      const button = ports[i].button!;
      if (hovered===button) hovered=undefined;
      waves.unbindPort(button);
      button.remove();
      ports[i].button = undefined;
    }
    // A fresh, complete overview mounts each side in index order. After
    // scrolling, reused buttons can be in any order, so place them explicitly.
    const wasAuto = autoPins;
    autoPins = cells.overview && next.size === ports.length && (wasAuto || !visible.length);
    visible = [...next];
    if (!target) return;
    target.classList.toggle("auto-pins",autoPins);
    const tiny = cells.overview && pitch < 20;
    const fragment = document.createDocumentFragment();
    for (const i of visible) {
      const pin = ports[i];
      if (wasAuto && !autoPins && pin.button) placePort(pin.button,pin);
      const button = pin.button ??= mountPort(i);
      if (tiny !== tinyPorts) previousPorts[i] = -1;
      if (button.parentElement === target) continue;
      previousPorts[i] = -1;
      fragment.append(button);
    }
    if (fragment.childElementCount) target.append(fragment);
    tinyPorts = tiny;
    if (tiny && visible.length>=96) {
      lights=portLights(target,pitch,width,height,left,top,right,bottom);
      relight=true;
    } else if (!cells.overview && visible.length>=24) {
      edgeLayout=[target,pitch,width,height,left,top,right,bottom];
    }
  };

  let circuitAddress = "";
  let lastView = "";
  function updateAddress() {
    if (!circuitAddress && !large) return;
    const settings = encodeURIComponent(waves.settings()).replaceAll("%3A",":").replaceAll("%2C",",");
    const ioParam=io.settings();
    const hash=[circuitAddress.slice(1),settings && "a="+settings,ioParam && "io="+ioParam].filter(Boolean).join("&");
    const local=new URLSearchParams(circuitAddress.slice(1)).get("l");
    const view=hash.slice(circuitAddress.slice(1).length);
    if (local && lastView!==local+view) {
      lastView=local+view;
      void saveView(local,view).catch(()=>report("計測器の設定をローカル履歴に保存できません"));
    }
    history.replaceState(null, "", location.pathname+location.search+(hash ? "#"+hash : ""));
  }
  const waves = setupWaves(ports, cells, circuit, analyzer, updateAddress, ()=>render(false));
  const io = setupIO(circuit,ports,ioSettings,updateAddress,()=>render(),waves,()=>{
    if (running && (frame!==undefined || timer!==undefined)) run();
  });
  const rates = rateDisplay(() => ticks, io.timing.measured);
  if (ioSettings) await io.restore();
  if (token!==revision) {io.dispose();waves.dispose();circuit.dispose();return;}
  let analysis: AbortController | undefined;
  analysisButton.disabled=false;
  analysisButton.onclick=async()=>{
    analysis?.abort();
    const {signal}=analysis=new AbortController();
    const status=analysisDialog.querySelector<HTMLElement>("#analysis-status")!;
    status.textContent="回路を解析中…";
    analysisDialog.querySelector<HTMLElement>("#analysis-results")!.hidden=true;
    analysisDialog.showModal();
    analysisDialog.scrollTop=0;
    try {
      const {analyze}=await import("./analysis/dialog.ts");
      if (!signal.aborted) await analyze(circuit,ports,waves.labels,signal);
    } catch (error) {
      if (!signal.aborted) status.textContent=String(error instanceof Error ? error.message : error);
    }
  };
  analysisDialog.onclose=()=>{ if (!analysisDialog.open) analysis?.abort(); };
  let portLayout = -1, portLabels = -1;

  function render(record = true) {
    waves.syncIO();
    showTick("tick " + ticks, !running);
    const mode = loading ? "loading" : circuit.eventMode ? "events" : preferRust ? "edited" : "wat";
    if (currentMode !== mode) {
      currentMode = runtime.value = mode;
      fast.hidden = mode !== "edited";
      badge.textContent = circuit.eventMode ? "RS" : "WAT";
      badge.classList.toggle("rs", circuit.eventMode);
      badge.title = tick.title = circuit.eventMode ? "Rust / Wasm" : "WAT";
    }
    const edited = portLayout+1===circuit.layoutRevision ? circuit.editedCell : undefined;
    const pins = edited===undefined ? undefined : boundaryPins(width,height,edited);
    const relabelAll = portLabels!==waves.labelRevision || (!pins && portLayout!==circuit.layoutRevision);
    const focus=document.activeElement;
    let changedOutputs=0;
    visible.forEach(i => {
      const { button, high, driven } = ports[i];
      if (!button) return;
      const output = !!ports[i].output();
      const flags = (driven ? 4 : 0) + Number(high) * 2 + Number(output);
      const diff = previousPorts[i] ^ flags;
      const relabel = relabelAll || pins?.includes(i);
      if (!relabel && !diff && !relight) return;
      const fresh=previousPorts[i]<0;
      if (!fresh && (diff & 1)) changedOutputs++;
      if (relabel || fresh || (diff & 4) || (!driven && (diff & 2)))
        describePort(circuit,ports[i],waves.labels,waves.watchedInput(ports[i]),tinyPorts);
      if (fresh || (diff & 2)) button.setAttribute("aria-pressed", String(high));
      if (!lights?.paint(ports[i],output)) button.classList.toggle("output",output);
      else if (relight) button.classList.remove("output");
      previousPorts[i] = flags;
      if (!lights || button===hovered || button===focus || fresh || relabel || (diff&6))
        portTitle(button, flags);
    });
    // Small or quiet circuits keep the button lamps. Only allocate
    // canvas strips after observing many changes in a single frame.
    relight=false;
    if (edgeLayout && changedOutputs>=24) {
      lights=portLights(...edgeLayout);
      edgeLayout=undefined;
      relight=true;
    }
    portLayout = circuit.layoutRevision;
    portLabels = waves.labelRevision;
    cells.draw();
    io.draw();
    editor.paintSelection();
    if (record) waves.record(ticks);
    else waves.redraw();
    rates.present(ticks);
  }

  function advance() {
    if (offload) { void advanceFrame(1,0,true); return; }
    io.step();
    ticks++;
    render();
  }

  let pending = false;
  // Limit the work between time checks if a quiet board suddenly becomes active.
  // Poll active I/O and the scalar engine often. Sample blocks in the
  // event engine are cheaper and still checked against the frame budget.
  const maxBlock = Math.max(1, Math.min(64, Math.floor(262_144 / (width * height))));
  const batchSize = Math.max(1, Math.min(64, Math.floor(2_097_152 / (width * height))));
  function observe(count: number) {
    for (let i = 0; i < count; i++) {
      io.step();
      waves.record(++ticks, false);
    }
  }
  function passiveBatch(capture: ReturnType<typeof waves.capture>) {
    return !waves.recording || capture ? io.capture(capture) : undefined;
  }

  // One request at a time. A slow worker never builds a backlog of frames.
  // Active inputs advance one tick at a time. While they hold their
  // levels, output devices share every sample with the analyzer.
  async function advanceFrame(limit:number,budget:number,manual=false) {
    if (stepping || limit<1) return;
    stepping=true;
    if (manual) step.disabled=true;
    if (manual || !ticks) progress(true);
    const id=simulation, before=ticks, start=performance.now();
    try {
      do {
        const devices=io.connected;
        if (devices) io.prepareTick();
        const batch=devices && limit>1 && circuit.eventMode ? passiveBatch(waves.capture()) : undefined;
        const probes = batch?.points ?? (!devices && waves.recording ? waves.probes() : undefined);
        const sample=devices && !batch ? () => {
          io.sampleTick();
          waves.record(++ticks,false);
        } : probes ? {
          points: probes,
          samples(values:Uint8Array,count:number) {
            if (batch) { io.sampleBatch(batch,values); return; }
            if (count<8) return;
            const window=waves.capture(probes);
            if (!window) return;
            window.append(count,values);
            ticks+=count;
            waves.finishCapture(window,ticks);
            return true;
          },
          record: (values?:Uint8Array,offset?:number,remaining?:number) => {
            if (batch && !values) io.sampleTick();
            waves.record(++ticks,false,values,offset,remaining);
          },
        } : undefined;
        const count=await circuit.stepFrame(devices && !batch ? 1 : Math.min(limit,waves.batchLimit), budget, sample);
        if (id!==simulation) return;
        if (!count) break;
        if (!sample) {
          ticks+=count;
          waves.record(ticks,false);
        }
        if (!manual) io.timing.consume(count);
        limit-=count;
      } while (limit>0 && running && performance.now()-start<budget);
      if (ticks!==before || inputChanged) {
        // Send the next batch before painting this one. The worker has
        // its own state, so the displayed snapshot stays valid throughout
        // the synchronous paint. I/O still observes and drives each tick.
        if (running && !manual && frame!==undefined && circuit.eventMode && !io.connected && !inputChanged)
          pending = true;
        else render(inputChanged);
      }
      inputChanged=false;
    } catch (error) {
      if (id===simulation) {
        running=false;
        stop();
        fail(error);
      }
    } finally {
      if (id===simulation) {
        progress(false);
        stepping=false;
        if (!running) step.disabled=false;
      }
    }
  }
  function stop() {
    rates.stop();
    if (pending) { render(false); pending = false; }
    if (!running) showTick("tick " + ticks, true);
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = "run";
    step.disabled = stepping;
    if (!running && stepping) progress(true);
  }

  function run() {
    hideWarning();
    stop();
    rates.start();
    const speed = io.timing.target() ? 0 : interval;
    io.timing.reset();
    if (speed <= 0) {
      const allowance = workerBudget();
      const batch = (timestamp:number) => {
        // Reserve time for drawing. A large circuit may need the entire
        // simulation budget for a single step, including its wave samples.
        const start = performance.now();
        const due = io.limit();
        const auto = speed === 0 && due === undefined;
        const budget = auto ? 4 : 8;
        const limit = Math.min(due ?? Infinity, -speed || (circuit.eventMode || due !== undefined ? 65535 : 256));
        if (offload) {
          const ms = auto && circuit.eventMode ? allowance(timestamp,stepping) : budget;
          if (!stepping) void advanceFrame(limit,ms);
          if (pending) { pending = false; render(false); }
          frame=requestAnimationFrame(batch);
          return;
        }
        const before = ticks;
        // A hidden analyzer or I/O panel can still observe every tick.
        const direct = circuit.eventMode && !io.connected && !waves.recording;
        const batching = !direct && circuit.canSample && batchSize>1 && limit>1;
        const capture = batching ? waves.capture() : undefined;
        const devices = batching && io.connected ? passiveBatch(capture) : undefined;
        const samples = io.connected ? devices : capture;
        const advance = samples ? (n:number)=>samples.append(n,circuit.stepSamples(n,samples.points))
          : direct ? circuit.stepN : observe;
        const done = runFrame(limit, samples || direct ? batchSize : maxBlock, budget, advance, () => performance.now() - start);
        if ((direct || samples) && done) {
          ticks += done;
          if (capture) waves.finishCapture(devices?.history ?? capture,ticks);
          else waves.record(ticks, false);
        }
        io.timing.consume(ticks-before);
        if (ticks!==before) render(false);
        frame = requestAnimationFrame(batch);
      };
      frame = requestAnimationFrame(batch);
    } else {
      timer = window.setInterval(() => {
        if (io.limit()===0) return;
        if (offload) { if (!stepping) void advanceFrame(1,0); return; }
        io.step();
        io.timing.consume(1);
        waves.record(++ticks, false);
        if (pending) return;
        pending = true;
        frame = requestAnimationFrame(() => { pending = false; render(false); });
      }, speed);
    }
    play.textContent = "stop";
    step.disabled = true;
  }

  dispose = () => {
    request++;
    simulation++;
    hideWarning();
    stop();
    progress(false);
    disposeSelection();
    analysis?.abort();
    analysisDialog.close();
    analysisButton.disabled=true;
    transforms.close();
    io.dispose();
    cells.dispose();
    waves.dispose();
    circuit.dispose();
  };
  function snapshot(area: Rect) {
    const {w, h} = area;
    if (w * h > historyLimit) throw new Error("一度に編集できる範囲は1,048,576セルまで");
    return {width:w, height:h, luts:circuit.captureRect(area)};
  }
  const historyStack: {area: Rect; luts: BigUint64Array}[] = [];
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
      updateAddress();
      return;
    }
    const version = circuit.layoutRevision;
    if (image?.version !== version) {
      const bytes = sealHistory(circuit.captureLayout(),width,height);
      image = {version,bytes};
      bytes.catch(() => { if (image?.bytes === bytes) image = undefined; });
    }
    const {bytes} = image;
    const saved = persist(bytes, label).catch(() => {
      report("履歴を保存できません。ファイルで保存してください");
      return null;
    });
    Promise.all([bytes.then(fragment), saved]).then(([hash, local]) => {
      if (id !== revision || oldHash !== location.hash) return;
      circuitAddress = address(local, hash);
      void identify(local).catch(fail);
      if (circuitAddress) updateAddress();
      else history.replaceState(null, "", location.pathname + location.search);
      synced = true;
      share.disabled = !hash;
      share.title = hash ? "現在の回路と I/O・波形の設定を共有。編集履歴の共有には Git Bundle を使用" :
        "大きな回路は .ncg2dlut または Git Bundle で共有";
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
    const x=index % width, y=Math.floor(index / width);
    if (circuit.getLut(x+1,y+1) === lut) return;
    remember({x,y,w:1,h:1});
    unsavedFile = large;
    circuit.setLut(x+1,y+1,lut);
    render();
    syncLink();
  });
  function replace(area: Rect, luts: BigUint64Array, before?: BigUint64Array<ArrayBuffer>) {
    if (!circuit.replaceRect(area,luts)) return;
    if (before) remember(area,before);
    unsavedFile = large;
    editor.replace(area);
    render();
    syncLink();
  }
  let selected = waves.initial ?? editor.initial;
  if (selected !== editor.initial) editor.select(selected);
  waves.select(selected);
  const transforms=transformSession();
  const disposeSelection=selectRange(cells, width, selected, i => {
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
      const local={...rect,x:0,y:0};
      function commit({result,luts}: ReturnType<typeof tools.perform>) {
        if (op === "copy" || op === "cut") report(rect.w + "×" + rect.h + " をコピー");
        if (luts) replace(area,luts,before.luts);
        return {...result,x:rect.x,y:rect.y};
      }
      if (before.luts.length<65536 || op==="copy") return commit(tools.perform(before,local,op));
      const version=circuit.layoutRevision, request=revision;
      return (async () => {
        const transformed = op==="rotate90" || op==="rotate270" || op==="flipX" || op==="flipY"
          ? await transforms.run({design:before,rect:local,op}) : await yieldTask();
        if (refreshLink!==syncLink) return;
        if (version!==circuit.layoutRevision || request!==revision) {
          report("回路が変更されたため、範囲操作を中止しました。");
          return;
        }
        // Apply the entire result at a tick boundary. A worker startup
        // failure falls back to the same WAT operation on the main thread.
        return commit(transformed ?? tools.perform(before,local,op));
      })().catch(error => { if (refreshLink===syncLink) fail(error); return undefined; });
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
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  save.disabled = false;
  save.onclick = async () => {
    const version = circuit.layoutRevision;
    save.disabled = true;
    try {
      if (large) report("保存用ファイルを作成中…");
      const data = await circuit.file();
      if (refreshLink !== syncLink) return;
      if (version !== circuit.layoutRevision) throw new Error("保存中に回路が変更されたため、保存を中止しました。");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(data);
      link.download = fileName("circuit-" + width + "x" + height) + ".ncg2dlut";
      link.click();
      unsavedFile = false;
      if (large) report("回路ファイルのダウンロードを開始しました");
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) {
      if (refreshLink === syncLink && !(error instanceof DOMException && error.name==="AbortError")) fail(error);
    } finally {
      if (refreshLink === syncLink) save.disabled = false;
    }
  };
  share.onclick = async () => {
    const link=new URL(location.href);
    link.searchParams.delete("tutorial");
    const url=link.href;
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
    progress(false);
    simulation++;
    if (offload) pending=false;
    stepping=false;
    inputChanged=false;
    step.disabled=running;
    circuit.reset();
    for (const port of ports) port.high = false;
    io.reset();
    ticks = 0;
    if (running) rates.start();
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
    const factory = await loadEvents(extended).catch(() => undefined);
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
    const button = form.querySelector("button")!;
    if (button.disabled) return;
    const version = circuit.layoutRevision;
    button.disabled = true;
    try {
      const old = revision;
      const lost = await circuit.wouldClip(newWidth,newHeight);
      if (old !== revision || w.valueAsNumber !== newWidth || h.valueAsNumber !== newHeight) return;
      const connections=io.resize(newWidth,newHeight);
      const changes=[
        lost?"範囲外のセルが消えます。":"",
        connections.dropped.length?"ピンが範囲外になる機器を切断します。\n"+connections.dropped.join("\n"):"",
      ].filter(Boolean);
      if (changes.length && !confirm(changes.join("\n")+"\nサイズを変更しますか？")) {
        w.valueAsNumber = width;
        h.valueAsNumber = height;
        return;
      }
      await start(newWidth, newHeight, circuit, undefined, waves.settings(),connections.settings);
    } catch (error) {
      if (refreshLink === syncLink && !(error instanceof DOMException && error.name === "AbortError"))
        message.textContent = String(error);
    } finally {
      // An edit can supersede the resize during the clipping check or
      // while copying rows. Keep any dimensions typed after submission.
      if (refreshLink === syncLink && circuit.layoutRevision !== version) {
        if (w.valueAsNumber === newWidth && h.valueAsNumber === newHeight) {
          w.valueAsNumber = width;
          h.valueAsNumber = height;
        }
        message.textContent = "回路を編集中のため、サイズ変更を中止しました。";
      }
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
    const query = params();
    // An example is a new project. Existing project links always take precedence.
    const sample = !source && !query.has("l") && !query.has("c") && query.get("example")
      ? (await import("./examples.ts")).openExample(query.get("example")!) : undefined;
    const large = source && source.size > historyBytes;
    const bytes = large || sample ? undefined : source ? new Uint8Array(await source.arrayBuffer())
      : query.has("c") ? await unpack("#c=" + query.get("c")) : await localBytes(query.get("l"));
    const design = sample?.design ?? (bytes ? await validateHistory(bytes) : await fileDimensions(source!));
    if (id !== revision) return;
    if (source && refreshLink && !confirm("現在の回路を読み込んだ回路に置き換えますか？")) {
      refreshLink();
      return;
    }
    const project = large ? undefined : workspace(source ? null : query.get("l"), report, sample?.name);
    if (sample?.delay && !new URLSearchParams(location.search).has("delay")) setSpeed(sample.delay);
    // Keep one request ID through header validation, CRC and activation.
    await start(design.width, design.height, undefined, sample?.design ?? bytes ?? source,
      source ? null : sample?.analyzer ?? query.get("a"), source ? null : sample?.io ?? ioParams(query), false, id, project);
    if (welcome.open) welcome.close("open");
  } catch (error) {
    if (id !== revision) return;
    fail(error);
    if (welcome.open) return;
    if (!refreshLink) await start(8, 5);
    else refreshLink();
  }
}
document.querySelector<HTMLButtonElement>("#open")!.onclick = () => file.click();
file.onchange = () => {
  const source = file.files?.[0];
  file.value = "";
  if (source && /\.bundle$/i.test(source.name)) void browse(source);
  else if (source) void open(source);
};
window.addEventListener("hashchange", event => {
  if (location.hash==="#tutorial") {
    history.replaceState(null, "", event.oldURL);
    guide.click();
    return;
  }
  if (examplesRequested()) {
    // Opening the gallery in a running editor must preserve its share URL.
    history.replaceState(null, "", event.oldURL);
    exampleButton.click();
    return;
  }
  if (hasProject(params())) {
    void open();
  }
});
share.disabled = true;
const download = document.querySelector<HTMLButtonElement>("#bundle")!;
let receiving: Promise<ReturnType<typeof import("./receive.ts").setupReceive>> | undefined;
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
async function browse(bundle?: File) {
  try {
    const ui = await import("./projects.ts");
    download.disabled = !synced || !params().has("l");
    const saved = () => synced || welcome.open;
    await ui.browse(params().get("l"), saved);
    receiving ??= Promise.all([api, import("./receive.ts")]).then(([[, codec], ui]) =>
      ui.setupReceive(codec, saved));
    await (await receiving)(bundle);
  } catch (error) { fail(error); }
}
versions.onclick = () => void browse();
const lesson=new URLSearchParams(location.search).get("tutorial");
if (!location.search && !location.hash) {
  // Browsing the catalog should not create an empty revision.
  document.querySelector<HTMLButtonElement>("#welcome-examples")!.onclick = () => exampleButton.click();
  document.querySelector<HTMLButtonElement>("#welcome-history")!.onclick = () => versions.click();
  document.querySelector<HTMLButtonElement>("#welcome-tutorial")!.onclick = () => guide.click();
  document.querySelector<HTMLButtonElement>("#welcome-file")!.onclick = () => file.click();
  welcome.onclose = () => {
    if (welcome.returnValue === "open") return;
    const size = new FormData(document.querySelector<HTMLFormElement>("#welcome-size")!);
    const task = welcome.returnValue === "blank"
      ? start(Number(size.get("width")), Number(size.get("height")), undefined, null)
      : start(8, 5, undefined, undefined, null, null,
          document.querySelector("#wire-demo button")!.getAttribute("aria-pressed")==="true");
    task.catch(fail);
  };
  welcomeScreen(welcome);
} else if (location.hash==="#tutorial") {
  document.querySelector("#tutorial")!.addEventListener("close",()=>{
    if (!refreshLink && location.hash==="#tutorial") start(8,5).catch(fail);
  },{once:true});
  guide.click();
} else if (examplesRequested()) {
  document.querySelector("#examples")!.addEventListener("close", () => {
    if (!refreshLink && examplesRequested()) start(8, 5).catch(fail);
  }, {once:true});
  exampleButton.click();
} else if (lesson) {
  void import("./tutorial/index.ts").then(async m=>{
    const name=m.practice(lesson);
    if (hasProject(params())) await open();
    else {
      persist=workspace(null,report,name);
      await start(8,5);
    }
  }).catch(e=>{
    fail(e);
    if (!refreshLink) void (hasProject(params())?open():start(8,5)).catch(fail);
  });
} else {
  (hasProject(params()) ? open() : start(8, 5, undefined, undefined, params().get("a"))).catch(fail);
}
