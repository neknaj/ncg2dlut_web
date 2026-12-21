import type {Speaker} from "./decoder/pkg/decoder.js";
import {AudioPacer, type Timebase} from "./timebase.ts";

type Control = { name: string; state(): boolean; toggle(): void };

// The audio clock bounds the number of real simulation ticks. Only the
// resulting mono PCM is stretched. The analyzer sees every original tick.
export function speaker(view: HTMLElement, Dac: typeof Speaker, read: () => number, pins: number,
    clock: Timebase, binary: boolean, cutoff: number, controls: Control[], onPlaying:(on:boolean, speed?:number)=>void) {
  const {hz,ps} = clock;
  const title = view.appendChild(document.createElement("div"));
  const levels = binary ? 2 ** pins : pins + 1;
  title.textContent = (pins === 1 ? "1 bit" : binary ? "R–2R" : "等抵抗") +
    "　" + levels + " 段階";
  const buttons = view.appendChild(document.createElement("div"));
  buttons.className = "speaker-controls";
  const switches = controls.map(control => {
    const button = buttons.appendChild(document.createElement("button"));
    button.textContent = control.name;
    button.onclick = control.toggle;
    return {button, control};
  });
  const row = view.appendChild(document.createElement("div"));
  row.className = "speaker-controls";
  const play = row.appendChild(document.createElement("button"));
  play.textContent = "音を出す";
  const label = row.appendChild(document.createElement("label"));
  label.textContent = "音量 ";
  const volume = label.appendChild(document.createElement("input"));
  volume.type = "range";
  volume.value = "20";
  const playback = view.appendChild(document.createElement("label"));
  playback.className = "speaker-controls";
  playback.textContent = "再生速度";
  const tempo = playback.appendChild(document.createElement("select"));
  tempo.id = "io-tempo";
  tempo.add(new Option("自動", "0"));
  for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]) {
    tempo.add(new Option(rate + " 倍", String(rate)));
  }
  playback.append("音程を保つ");
  tempo.title = "自動では計算が追いつかないときに最大 1/4 倍まで再生を遅くする";
  const status = view.appendChild(document.createElement("small"));
  function message(text: string) {
    if (status.textContent !== text) status.textContent = text;
  }

  let context: AudioContext | undefined;
  let device: Speaker | undefined;
  let gain: GainNode | undefined;
  let queuedUntil = 0, pending = 0, consumed = 0;
  const pacer = new AudioPacer();
  let fixed = 0;
  tempo.onchange = () => {
    fixed = Number(tempo.value);
    if (context && device) {
      pacer.reset(context.currentTime, (consumed + pending) / hz);
      onPlaying(true, fixed || 1);
    }
  };
  function silence() {
    const wasPlaying = !!device;
    device?.free();
    device = undefined;
    gain?.disconnect();
    gain = undefined;
    if (context && context.state !== "closed") void context.close();
    context = undefined;
    queuedUntil = pending = consumed = 0;
    play.textContent = "音を出す";
    play.setAttribute("aria-pressed", "false");
    message("");
    if (wasPlaying) onPlaying(false);
  }
  function level() { return volume.valueAsNumber / 400; }
  volume.oninput = () => {
    if (gain) gain.gain.setTargetAtTime(level(), gain.context.currentTime, 0.01);
  };
  play.onclick = async () => {
    if (context) return silence();
    let ctx: AudioContext | undefined;
    try {
      ctx = context = new AudioContext();
      play.textContent = "消音";
      play.setAttribute("aria-pressed", "true");
      message("再生準備中");
      await ctx.resume();
      if (ctx !== context) return;
      device = ps ? Dac.fromPeriod(BigInt(ps), ctx.sampleRate, pins, binary) :
        new Dac(hz, ctx.sampleRate, pins, binary);
      gain = ctx.createGain();
      gain.gain.value = level();
      // AC coupling suppresses steady HIGH and the DC offset of a resistor DAC.
      const dc = ctx.createBiquadFilter();
      dc.type = "highpass";
      dc.frequency.value = 20;
      let output = gain.connect(dc);
      if (cutoff) {
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = Math.min(cutoff, ctx.sampleRate / 2);
        filter.Q.value = -3;
        output = output.connect(filter);
      }
      output.connect(ctx.destination);
      message("波形を待機中");
      pacer.reset(ctx.currentTime);
      onPlaying(true, fixed || 1);
    } catch (error) {
      if (ctx !== context) return;
      silence();
      message("音声の初期化に失敗　" + String(error));
    }
  };
  function hidden() { if (document.hidden) silence(); }
  document.addEventListener("visibilitychange", hidden);

  function flush() {
    if (!device || !context || !gain || !pending) return;
    const now = context.currentTime;
    const speed = fixed || pacer.rate(now, (consumed + pending) / hz, Math.max(0, queuedUntil - now));
    if (now >= queuedUntil && pending < hz * (.03 + .05 * speed)) {
      message(queuedUntil ? "再生に必要な波形を蓄積中" : "波形を蓄積中");
      return;
    }
    const pcm = device.render(speed);
    consumed += pending;
    pending = 0;
    if (!pcm.length) return;
    if (now >= queuedUntil) queuedUntil = now + .025;
    const buffer = context.createBuffer(1, pcm.length, context.sampleRate);
    buffer.getChannelData(0).set(pcm);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.start(queuedUntil);
    queuedUntil += buffer.duration;
    message("再生中　" + (fixed ? "" : "自動 ") + Number(speed.toFixed(2)) + " 倍");
  }

  return {
    limit() {
      if (!device || !context) return;
      const lead = Math.max(0, queuedUntil - context.currentTime);
      // Leave room for the WSOLA analysis window even at 0.25× startup.
      const budget = Math.max((fixed || 1) * (.145 - lead), lead ? 0 : .05);
      return Math.max(0, Math.ceil(hz * budget) - pending);
    },
    sample() {
      if (!device) return;
      device.sample(read());
      pending++;
    },
    draw() {
      for (const {button,control} of switches) {
        const value = String(control.state());
        if (button.getAttribute("aria-pressed") !== value) button.setAttribute("aria-pressed", value);
      }
      flush();
    },
    silence,
    free() {
      document.removeEventListener("visibilitychange", hidden);
      silence();
    },
  };
}
