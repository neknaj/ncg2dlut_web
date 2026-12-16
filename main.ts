import { createRuntime } from "@neknaj/ncg2dlut-wat";

async function start() {
  const runtime = await createRuntime();
  const circuit = runtime.createCircuit(8, 1);
  const board = document.querySelector("#cells")!;
  const cells = Array.from({ length: circuit.width }, (_, i) => {
    circuit.setLut(i + 1, 1, 0x2222222200000000n);
    return board.appendChild(document.createElement("span"));
  });
  const input = document.querySelector<HTMLButtonElement>("#input")!;
  const output = document.querySelector("#output")!;
  const play = document.querySelector<HTMLButtonElement>("#play")!;
  const step = document.querySelector<HTMLButtonElement>("#step")!;
  const tick = document.querySelector("#tick")!;
  let ticks = 0;
  let high = false;
  let timer: number | undefined;

  function render() {
    tick.textContent = "TICK " + String(ticks).padStart(4, "0");
    input.setAttribute("aria-pressed", String(high));
    input.textContent = high ? "入力\nHIGH" : "入力\nLOW";
    const right = circuit.getOutput("right", 1);
    output.textContent = right ? "出力\nHIGH" : "出力\nLOW";
    output.classList.toggle("on", right);
    cells.forEach((cell, i) => {
      const active = Boolean(circuit.getState(i + 1, 1) & 2);
      cell.classList.toggle("on", active);
      cell.title = "セル " + (i + 1) + (active ? " HIGH" : " LOW");
    });
  }

  function advance() {
    circuit.step();
    ticks++;
    render();
  }

  function stop() {
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = "▶ 実行";
    step.disabled = false;
  }

  input.onclick = () => {
    high = !high;
    circuit.setInput("left", 1, high);
    render();
  };
  step.onclick = advance;
  play.onclick = () => {
    if (timer !== undefined) return stop();
    timer = window.setInterval(advance, 350);
    play.textContent = "Ⅱ 停止";
    step.disabled = true;
  };
  document.querySelector<HTMLButtonElement>("#reset")!.onclick = () => {
    stop();
    circuit.reset();
    high = false;
    ticks = 0;
    render();
  };
  render();
}

start().catch(error => {
  document.querySelector("#error")!.textContent = "初期化に失敗した。 " + error;
});
