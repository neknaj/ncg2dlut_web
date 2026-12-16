import { showSignals } from "./signals.ts";
import { createCircuit, type Side } from "./circuit.ts";
import { setupWaves } from "./waves.ts";
import { setupEditor, layout, type Rule } from "./editor.ts";
import { loadLut } from "@neknaj/ncg2dlut-wat";

const form = document.querySelector<HTMLFormElement>("#size")!;
const message = document.querySelector<HTMLElement>("#error")!;

async function start(width: number, height: number,
    previous?: { width: number; configs: Rule[][]; dispose(): void; running: boolean }) {
  const [circuit, lutApi] = await Promise.all([createCircuit(width, height), loadLut()]);
  const configs = layout(width, height, previous);
  previous?.dispose();
  const board = document.querySelector<HTMLElement>("#cells")!;
  board.replaceChildren();
  board.style.setProperty("--cols", String(width + 2));
  board.style.setProperty("--rows", String(height + 2));
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const step = document.querySelector<HTMLButtonElement>("#step")!;
  const delay = document.querySelector<HTMLInputElement>("#delay")!;
  const tick = document.querySelector("#tick")!;
  const cells: HTMLButtonElement[] = [];
  const ports: { button: HTMLButtonElement; side: Side; index: number; high: boolean }[] = [];
  let ticks = 0;
  let timer: number | undefined;

  for (let y = 0; y <= height + 1; y++) {
    for (let x = 0; x <= width + 1; x++) {
      const edgeX = x === 0 || x === width + 1;
      const edgeY = y === 0 || y === height + 1;
      if (edgeX && edgeY) continue;
      const button = board.appendChild(document.createElement("button"));
      button.style.gridArea = (y + 1) + " / " + (x + 1);
      if (!edgeX && !edgeY) {
        cells.push(button);
        continue;
      }
      const side: Side = x === 0 ? "left" : x > width ? "right" : y === 0 ? "up" : "down";
      const index = edgeX ? y : x;
      const entry = { button, side, index, high: false };
      ports.push(entry);
      button.className = "port";
      button.setAttribute("aria-label", side + " " + index);
      button.onclick = () => {
        entry.high = !entry.high;
        circuit.setInput(side, index, entry.high);
        render();
      };
    }
  }

  const previousSignals = new Int16Array(cells.length).fill(-1);

  const waves = setupWaves(ports, cells, circuit);

  function render() {
    tick.textContent = "tick " + ticks;
    ports.forEach(({ button, side, index, high }) => {
      const output = circuit.getOutput(side, index);
      button.setAttribute("aria-pressed", String(high));
      button.classList.toggle("output", output);
      button.textContent = index.toString();
      button.title = side + " " + index + "  in:" + Number(high) + " out:" + Number(output);
    });
    cells.forEach((cell, i) => {
      const x = i % width + 1;
      const y = Math.floor(i / width) + 1;
      const state = circuit.getState(x, y);
      const inputs = circuit.getInputs(x, y);
      const signals = (inputs << 4) | state;
      if (previousSignals[i] === signals) return;
      previousSignals[i] = signals;
      showSignals(cell, inputs, state);
      cell.title = "(" + x + ", " + y + ") in: " + inputs.toString(2).padStart(4, "0") + " out: " + state.toString(2).padStart(4, "0");
    });
    waves.record(ticks);
  }

  function advance() {
    circuit.step();
    ticks++;
    render();
  }

  function stop() {
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = "run";
    step.disabled = false;
  }

  function run() {
    stop();
    const interval = Math.max(1, Math.min(10000, delay.valueAsNumber || Number(delay.defaultValue)));
    delay.valueAsNumber = interval;
    timer = window.setInterval(advance, interval);
    play.textContent = "stop";
    step.disabled = true;
  }

  const lutAt = setupEditor(cells, width, lutApi, configs, (index, lut) => {
    stop();
    circuit.setLut(index % width + 1, Math.floor(index / width) + 1, lut);
    render();
  });
  cells.forEach((_, i) => circuit.setLut(i % width + 1, Math.floor(i / width) + 1, lutAt(i)));
  step.onclick = advance;
  play.onclick = () => timer === undefined ? run() : stop();
  delay.onchange = () => { if (timer !== undefined) run(); };
  document.querySelector<HTMLButtonElement>("#reset")!.onclick = () => {
    stop();
    circuit.reset();
    for (const port of ports) port.high = false;
    ticks = 0;
    waves.clear();
    render();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const w = form.querySelector<HTMLInputElement>("#width")!;
    const h = form.querySelector<HTMLInputElement>("#height")!;
    const newWidth = w.valueAsNumber;
    const newHeight = h.valueAsNumber;
    message.textContent = "";
    if (width === newWidth && height === newHeight) return;
    if (newWidth * newHeight > 4096) {
      message.textContent = "表示できるのは 4096 セルまで";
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
        width, configs, running: timer !== undefined,
        dispose() { stop(); waves.dispose(); },
      });
    } catch (error) {
      message.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  };
  render();
  if (previous?.running ?? true) run();
}

start(8, 5).catch(error => { message.textContent = String(error); });
