export type Timebase = {hz: number; ps?: number; key: string};
const units: Record<string,number> = {ns:1e3,us:1e6,ms:1e9};

// Store the user's unit in the URL. A decimal point separates I/O fields.
export function timebase(value:number, unit:string): Timebase {
  if (!Number.isFinite(value) || value<=0) throw new Error("時間基準に正の数を指定してください");
  if (unit==="hz") {
    if (value>1e9 || !Number.isInteger(value)) throw new Error("1〜1,000,000,000 tick/s の整数を指定してください");
    return {hz:value,key:"hz-"+value};
  }
  const ps = Math.round(value*units[unit]);
  if (!Number.isSafeInteger(ps) || ps<1e3 || ps>1e12) throw new Error("1 tick は 1 ns〜1,000 ms で指定してください");
  const number = (ps/units[unit]).toFixed(9).replace(/0+$/,"").replace(/\.$/,"");
  return {hz:1e12/ps,ps,key:unit+"-"+number.replace(".","_")};
}

export function timeLabel({hz}: Timebase) {
  const fmt = (value:number) => value.toLocaleString("ja-JP",{maximumSignificantDigits:8});
  const duration = hz>1e6 ? fmt(1e9/hz)+" ns" : hz>1e3 ? fmt(1e6/hz)+" µs" : fmt(1e3/hz)+" ms";
  return "1 tick = "+duration+"　"+fmt(hz)+" tick/s";
}

// Keep the fractional tick across frames. Bound catch-up after a long pause.
// Audio playback has a separate clock (AudioContext.currentTime).
export class TickPacer {
  private last?:number;
  private credit=0;
  private readonly hz:number;

  constructor(hz:number) { this.hz=hz; }

  limit(now:number) {
    const elapsed=Math.max(0,now-(this.last??now));
    this.last=now;
    this.credit=Math.min(Math.max(2,this.hz*.1),this.credit+elapsed*this.hz/1000);
    return Math.floor(this.credit);
  }

  consume(ticks:number) { this.credit=Math.max(0,this.credit-ticks); }
  reset() { this.credit=0; this.last=undefined; }
}

// The audio clock can request extra ticks to fill the queue. Only infer a
// throughput limit when the queue is running low. Probe for recovery once
// there is enough buffered audio to absorb a change of tempo.
export class AudioPacer {
  private since = 0;
  private baseline = 0;
  private previous = 0;
  private speed = 1;

  reset(now: number, seconds = 0) {
    this.previous = this.since = now;
    this.baseline = seconds;
    this.speed = 1;
  }

  rate(now: number, seconds: number, queued: number) {
    if (now - this.previous > 0.5) this.reset(now, seconds);
    this.previous = now;
    const elapsed = now - this.since;
    if (elapsed >= (queued > 0.06 ? 0.2 : 0.08)) {
      const supply = (seconds - this.baseline) / elapsed;
      if (queued < 0.06 && supply < this.speed) {
        this.speed = Math.max(0.25, supply * 0.95);
      } else if (queued > 0.105 && this.speed < 1) {
        this.speed = Math.min(1, this.speed * 1.07);
      }
      this.since = now;
      this.baseline = seconds;
    }
    return this.speed;
  }
}

export function setupTiming(changed:()=>void, reschedule:()=>void) {
  const field = document.querySelector<HTMLInputElement>("#io-period")!;
  const unit = document.querySelector<HTMLSelectElement>("#io-time-unit")!;
  const group = document.querySelector<HTMLElement>("#io-timing")!;
  const caption = document.querySelector<HTMLElement>("#io-time-value")!;
  const sync = document.querySelector<HTMLButtonElement>("#io-sync")!;
  const actual = document.querySelector<HTMLElement>("#io-actual")!;
  const manual = document.querySelector<HTMLElement>(".delay-control")!;
  const mark = document.querySelector<HTMLElement>("#synced-speed")!;
  let clock:Timebase|undefined, pacer:TickPacer|undefined;
  let automatic=false, speaker=false, playing=false;
  let multiplier=1;
  let since=0, steps=0;
  const target = () => clock && automatic && (!speaker || playing) ? clock.hz * multiplier : 0;
  function update() {
    group.hidden = !clock;
    sync.setAttribute("aria-pressed",String(automatic));
    sync.title = speaker ? "再生中は音声時計に合わせる。消音で元の設定に戻る。" : "指定された時間基準に合わせる";
    const hz=target();
    manual.hidden=!!hz;
    mark.hidden=!hz;
    mark.querySelector("span")!.textContent=hz ? "I/O　"+hz.toLocaleString("ja-JP")+" tick/s" : "";
    actual.textContent = speaker && !playing ? "再生時に適用" : "";
    since=performance.now();
    steps=0;
    pacer = hz && !speaker ? new TickPacer(hz) : undefined;
    reschedule();
  }
  sync.onclick=()=>{
    if (!clock) return;
    automatic=!automatic;
    update();
    changed();
  };
  document.querySelector<HTMLButtonElement>("#manual-speed")!.onclick=()=>sync.click();
  const inputLabel=document.querySelector<HTMLLabelElement>("#io-time label")!;
  const showUnit=()=>{
    inputLabel.textContent=unit.value==="hz" ? "周波数" : "1 tick";
    field.placeholder=field.required ? "必須" : "任意";
  };
  unit.onchange=showUnit;
  return {
    edit(kind:string, parts:Record<string,string>) {
      const required=kind==="spk" || kind==="clock";
      const key=["hz","ns","us","ms"].find(k=>Object.hasOwn(parts,k));
      field.required=required;
      unit.value=key??(kind==="spk" ? "hz" : "ns");
      field.value=key ? parts[key].replace("_",".") : kind==="spk" ? "8000" : "";
      showUnit();
    },
    read() {
      if (!field.value && !field.required) return;
      return timebase(field.valueAsNumber,unit.value);
    },
    apply(base?:Timebase, kind="", enabled=true) {
      clock=base;
      automatic=!!base && enabled;
      speaker=kind==="spk";
      playing=false;
      multiplier=1;
      caption.textContent=base?timeLabel(base):"";
      update();
    },
    playback(on:boolean, speed=1) { playing=on; multiplier=speed; update(); },
    suffix:()=>clock ? "."+clock.key+(automatic ? "" : ".sync-0") : "",
    target,
    limit:()=>pacer?.limit(performance.now()),
    consume(n:number) {
      if (!clock) return;
      pacer?.consume(n);
      steps+=n;
      const now=performance.now(), elapsed=now-since;
      if (elapsed<500) return;
      const rate=steps*1000/elapsed;
      actual.textContent=rate.toLocaleString("ja-JP",{maximumFractionDigits:1})+" tick/s　"+
        (rate/clock.hz).toLocaleString("ja-JP",{maximumSignificantDigits:3})+" 倍";
      steps=0;
      since=now;
    },
    reset() { pacer?.reset(); steps=0; since=performance.now(); },
    dispose() { manual.hidden=false; mark.hidden=true; group.hidden=true; },
  };
}
