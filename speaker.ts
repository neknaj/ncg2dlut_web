import type {Speaker} from "./decoder/pkg/decoder.js";
import {AudioPacer, type Timebase} from "./timebase.ts";

type Control = { name: string; state(): boolean; toggle(): void };
type Channel = {
  view: HTMLElement; sample(): number; create(ctx:AudioContext): Speaker;
  cutoff: number; level():number; device?: Speaker; gain?: GainNode;
};
export type Speakers = ReturnType<typeof setupSpeakers>;

// The whole circuit has one audio clock. The DAC, volume and filter belong
// to each speaker; all PCM blocks use the same tempo and start time.
export function setupSpeakers(onPlaying:(on:boolean, speed?:number)=>void) {
  const channels=new Set<Channel>();
  let leader:Channel|undefined;
  let hz=0;
  const transport=document.createElement("div");
  const row=transport.appendChild(document.createElement("div"));
  row.className="speaker-controls";
  const play=row.appendChild(document.createElement("button"));
  play.textContent="音を出す";
  const playback = transport.appendChild(document.createElement("label"));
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
  const status = transport.appendChild(document.createElement("small"));
  function message(text: string) {
    if (status.textContent !== text) status.textContent = text;
  }
  function mount() {
    leader=channels.values().next().value;
    if (leader) leader.view.append(transport);
    else transport.remove();
    playback.firstChild!.textContent=channels.size>1 ? "全 SPK の再生速度" : "再生速度";
  }

  let context: AudioContext | undefined;
  let queuedUntil = 0, pending = 0, consumed = 0;
  const pacer = new AudioPacer();
  let fixed = 0;
  tempo.onchange = () => {
    fixed = Number(tempo.value);
    if (context && leader?.device) {
      pacer.reset(context.currentTime, (consumed + pending) / hz);
      onPlaying(true, fixed || 1);
    }
  };
  function detach(channel:Channel) {
    channel.device?.free();
    channel.device=undefined;
    channel.gain?.disconnect();
    channel.gain=undefined;
  }
  function silence() {
    const wasPlaying=!!leader?.device;
    for (const channel of channels) detach(channel);
    if (context && context.state !== "closed") void context.close();
    context = undefined;
    queuedUntil = pending = consumed = 0;
    play.textContent = "音を出す";
    play.setAttribute("aria-pressed", "false");
    message("");
    if (wasPlaying) onPlaying(false);
  }
  function connect(ctx:AudioContext, channel:Channel) {
    channel.device=channel.create(ctx);
    const gain=channel.gain=ctx.createGain();
    gain.gain.value=channel.level();
    // AC coupling suppresses steady HIGH and the DC offset of a resistor DAC.
    const dc = ctx.createBiquadFilter();
    dc.type = "highpass";
    dc.frequency.value = 20;
    let output = gain.connect(dc);
    if (channel.cutoff) {
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = Math.min(channel.cutoff, ctx.sampleRate / 2);
      filter.Q.value = -3;
      output = output.connect(filter);
    }
    output.connect(ctx.destination);
  }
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
      for (const channel of channels) connect(ctx,channel);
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

  function flush() {
    if (!leader?.device || !context || !pending) return;
    const now = context.currentTime;
    const speed = fixed || pacer.rate(now, (consumed + pending) / hz, Math.max(0, queuedUntil - now));
    if (now >= queuedUntil && pending < hz * (.03 + .05 * speed)) {
      message(queuedUntil ? "再生に必要な波形を蓄積中" : "波形を蓄積中");
      return;
    }
    consumed += pending;
    pending = 0;
    const when=now>=queuedUntil ? now+.025 : queuedUntil;
    let duration=0;
    for (const channel of channels) {
      const pcm=channel.device!.render(speed);
      if (!pcm.length) continue;
      const buffer=context.createBuffer(1,pcm.length,context.sampleRate);
      buffer.getChannelData(0).set(pcm);
      const source=context.createBufferSource();
      source.buffer=buffer;
      source.connect(channel.gain!);
      source.start(when);
      duration=buffer.duration;
    }
    if (!duration) return;
    queuedUntil=when+duration;
    message("再生中　" + (fixed ? "" : "自動 ") + Number(speed.toFixed(2)) + " 倍");
  }

  return function speaker(view:HTMLElement,Dac:typeof Speaker,read:()=>number,pins:number,
      clock:Timebase,binary:boolean,cutoff:number,controls:Control[]) {
    // Restart together on a change in DAC topology or simulation frequency.
    if (context) silence();
    hz=clock.hz;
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
    const label = row.appendChild(document.createElement("label"));
    label.textContent = "音量 ";
    const volume = label.appendChild(document.createElement("input"));
    volume.type = "range";
    volume.value = "20";
    const channel:Channel={
      view,cutoff,sample:read,level:()=>volume.valueAsNumber/400,
      create:ctx=>clock.ps ? Dac.fromPeriod(BigInt(clock.ps),ctx.sampleRate,pins,binary) :
        new Dac(clock.hz,ctx.sampleRate,pins,binary),
    };
    volume.oninput=()=>{
      const {gain}=channel;
      if (gain) gain.gain.setTargetAtTime(channel.level(),gain.context.currentTime,0.01);
    };
    if (!channels.size) document.addEventListener("visibilitychange",hidden);
    channels.add(channel);
    mount();
    return {
      limit() {
        if (channel!==leader || !channel.device || !context) return;
        const lead = Math.max(0, queuedUntil - context.currentTime);
        // Leave room for the WSOLA analysis window even at 0.25× startup.
        const budget = Math.max((fixed || 1) * (.145 - lead), lead ? 0 : .05);
        return Math.max(0, Math.ceil(hz * budget) - pending);
      },
      sample() {
        if (!channel.device) return;
        channel.device.sample(channel.sample());
        if (channel===leader) pending++;
      },
      samples(values:Uint8Array,stride:number,pins:Uint16Array) {
        if (!channel.device) return;
        channel.device.samples(values,stride,pins);
        if (channel===leader) pending+=values.length/stride;
      },
      draw() {
        for (const {button,control} of switches) {
          const value = String(control.state());
          if (button.getAttribute("aria-pressed") !== value) button.setAttribute("aria-pressed",value);
        }
        if (channel===leader) flush();
      },
      silence,
      free() {
        if (channels.size===1) {
          silence();
          document.removeEventListener("visibilitychange",hidden);
        } else detach(channel);
        channels.delete(channel);
        mount();
      },
    };
  };
}
