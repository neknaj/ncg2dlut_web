import { canvasReadout } from "./readout.ts";

// Count only frames that present new ticks. Several worker responses can
// arrive during the same browser frame, especially in ms/tick mode.
export class FrameRates {
  private start = 0;
  private base = 0;
  private latest = 0;
  private frames = 0;
  private lastFrame?: number;

  reset(tick: number, now: number) {
    this.start = now;
    this.base = this.latest = tick;
    this.frames = 0;
    this.lastFrame = undefined;
  }

  present(tick: number, frame: number) {
    if (tick <= this.latest) return;
    this.latest = tick;
    if (frame !== this.lastFrame) this.frames++;
    this.lastFrame = frame;
  }

  sample(now: number) {
    const seconds = (now - this.start) / 1000;
    if (seconds <= 0) return;
    const ticks = this.latest - this.base;
    const frames = this.frames;
    this.reset(this.latest, now);
    return {fps: frames / seconds, tps: ticks / seconds, perFrame: frames ? ticks / frames : undefined};
  }
}

export function rateDisplay(currentTick: () => number, measured: (tps: number | undefined, text: string) => void) {
  const output = (id: string) =>
    canvasReadout(document.getElementById(id)!, "#eee", 14, 86, "center");
  const fps = output("frame-rate"), tps = output("tick-rate"), perFrame = output("ticks-per-frame");
  const counter = new FrameRates();
  const decimal = new Intl.NumberFormat("en-US", {maximumFractionDigits: 1});
  const integer = new Intl.NumberFormat("en-US", {maximumFractionDigits: 0});
  let timer: number | undefined;

  function showTicks(rate?: number) {
    const label = rate === undefined ? "—" : (rate >= 1000 ? integer : decimal).format(rate);
    tps(label);
    measured(rate, label);
  }

  function update() {
    const rates = counter.sample(performance.now());
    if (!rates) return;
    fps(rates.fps.toFixed(1));
    showTicks(rates.tps);
    perFrame(rates.perFrame === undefined ? "—" : decimal.format(rates.perFrame));
  }

  function reset() {
    clearInterval(timer);
    timer = undefined;
    fps("—");
    showTicks();
    perFrame("—");
    if (document.hidden) return;
    counter.reset(currentTick(), performance.now());
    timer = window.setInterval(update, 1000);
  }

  function stop() {
    document.removeEventListener("visibilitychange", reset);
    clearInterval(timer);
    timer = undefined;
    fps("0");
    showTicks(0);
    perFrame("—");
  }
  stop();
  return {
    start() {
      document.addEventListener("visibilitychange", reset);
      reset();
    },
    present(tick: number) {
      if (timer !== undefined) counter.present(tick, Number(document.timeline.currentTime));
    },
    stop,
  };
}
