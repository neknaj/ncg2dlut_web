// Negative values encode a per-frame step limit. Positive values are ms/tick.
const low = -16, high = Math.log2(501), span = 12;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export function speedValue(pos: number) {
  const x = clamp(pos, low, high);
  return Math.sign(x) * Math.round(2 ** Math.abs(x) - 1) || 0;
}
export function speedPosition(value: number) {
  return Math.sign(value) * Math.log2(Math.abs(value) + 1);
}

// A worker can compute while the previous board is painted. Increase
// its allowance gradually up to half the frame interval. Back off when
// a request is still outstanding at the next animation callback.
export function workerBudget() {
  let previous: number | undefined, ms=4;
  return (timestamp:number, busy:boolean) => {
    const elapsed=timestamp-(previous ?? timestamp);
    previous=timestamp;
    if (elapsed<=0 || elapsed>100) ms=4;
    else ms=clamp(Math.min(elapsed/2,ms+(busy ? -2 : 0.25)),4,8);
    return ms;
  };
}

// Start each frame with one tick. Estimate the next clock check from
// the measured cost, without exceeding the requested number of ticks.
export function runFrame(limit:number, maxBlock:number, budget:number,
    advance:(ticks:number)=>void, elapsed:()=>number) {
  let done=0, block=1;
  while (done<limit) {
    advance(block);
    done+=block;
    const used=elapsed();
    const remaining=used>0 ? Math.floor((budget-used)*done/used) : Infinity;
    if (remaining<1) break;
    block=Math.min(done+1, maxBlock, remaining, limit-done);
  }
  return done;
}

export function speedControl(onChange: (value: number) => void) {
  const input = document.querySelector<HTMLInputElement>("#delay")!;
  const unit = document.querySelector<HTMLSelectElement>("#delay-unit")!;
  const slider = document.querySelector<HTMLInputElement>("#delay-scale")!;
  const track = document.querySelector<HTMLElement>(".speed-track")!;
  let value = 0, left = high - span;
  let drag: number | undefined, fraction = 0, last = 0, frame = 0;
  function display(position: number) {
    slider.min = String(left);
    slider.max = String(left + span);
    slider.valueAsNumber = position;
    track.style.setProperty("--zero", (-left / span * 100) + "%");
  }
  function set(next: number, pos?: number) {
    const before = value;
    value = Number.isFinite(next) ? clamp(Math.round(next), speedValue(low), 500) : value;
    const batch = value < 0;
    input.valueAsNumber = Math.abs(value);
    input.max = String(batch ? -speedValue(low) : 500);
    input.title = batch ? "1 フレームで進める tick 数の上限。約 8 ms で計算を区切る。" : "実行間隔（ms）。0 で自動実行。";
    unit.value = batch ? "tick/frame" : "ms/tick";
    const label = value ? Math.abs(value) + " " + unit.value : "自動";
    slider.setAttribute("aria-valuetext", batch ? "上限 " + label : label);
    if (pos === undefined) {
      pos = speedPosition(value);
      left = clamp(left, pos - span + 2, pos - 2);
      left = clamp(left, low, high - span);
    }
    display(pos);
    if (before !== value) onChange(value);
  }

  function move(dir: number) {
    const next = speedValue(speedPosition(value) + dir * .5);
    set(next === value ? value + dir : next);
  }
  document.querySelector<HTMLButtonElement>("#delay-less")!.onclick = () => move(-1);
  document.querySelector<HTMLButtonElement>("#delay-more")!.onclick = () => move(1);
  input.onchange = () => set(input.valueAsNumber * (unit.value === "tick/frame" ? -1 : 1));
  input.onkeydown = e => { if (e.key === "Enter") input.blur(); };
  unit.onchange = () => set(unit.value === "tick/frame" ? -Math.max(1,Math.abs(value)) : Math.abs(value));
  slider.oninput = () => set(speedValue(slider.valueAsNumber));
  slider.onkeydown = e => {
    const dir = {ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];
    if (dir) { e.preventDefault(); move(dir); }
  };

  // Pan the logarithmic scale under the pointer, even while held still.
  function slide(now: number) {
    const edge = Math.max(0, Math.abs(fraction - .5) - .32) / .18;
    const speed = Math.sign(fraction - .5) * edge * edge * 9;
    left = clamp(left + speed * clamp(now-last, 0, 50) / 1000, low, high - span);
    last = now;
    const pos = left + fraction * span;
    set(speedValue(pos), pos);
    frame = requestAnimationFrame(slide);
  }
  function locate(e: PointerEvent) {
    const rect = slider.getBoundingClientRect();
    fraction = clamp((e.clientX - rect.left - 8) / Math.max(1,rect.width - 16), 0, 1);
  }
  slider.onpointerdown = e => {
    if (e.button !== 0 || drag !== undefined) return;
    e.preventDefault();
    slider.focus({preventScroll:true});
    drag = e.pointerId;
    slider.setPointerCapture(drag);
    locate(e);
    last = performance.now();
    slide(last);
  };
  slider.onpointermove = e => { if (e.pointerId === drag) locate(e); };
  slider.onlostpointercapture = e => {
    if (e.pointerId !== drag) return;
    cancelAnimationFrame(frame);
    drag = undefined;
    set(value, speedPosition(value));
  };
  set(Number(new URLSearchParams(location.search).get("delay")));
  return set;
}
