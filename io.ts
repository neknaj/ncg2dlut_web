import type {Circuit} from "./circuit.ts";
import {loadDecoder,type Ps2Pair} from "./decode.ts";
import type {Port} from "./ports.ts";
import type {ProbeWindow} from "./analyzer.ts";
import {outputBatch} from "./io-samples.ts";
import {checkConnections,connection,readIO,writeIO,type Connection} from "./io-config.ts";
import {pinEditor} from "./io-pins.ts";
import {monitor,type Unit} from "./monitor.ts";
import {setupSpeakers} from "./speaker.ts";
import {setupTiming,timebase,type Timebase} from "./timebase.ts";

type Active = {
  device:Connection; unit:Unit; period:number;
  section:HTMLElement; view:HTMLElement; speed:HTMLElement;
};
function scale(kind:string) {
  if (kind==="uart") return ["設定 "," tick/bit","baud",9600] as const;
  if (kind==="ps2key" || kind==="ps2mouse") return ["設定 "," tick/bit","Hz",12500] as const;
  if (kind==="spi") return ["実測 "," tick/SCK","Hz",100000] as const;
  return ["実測 "," tick/frame","fps",10] as const;
}

export function setupIO(circuit:Circuit, ports:Port[], initial:string|null, changed:()=>void, repaint:()=>void,
    analyzer:{labels:Map<string,string>;sharedClock:(value:number|undefined)=>void;setPs2:(pairs:Ps2Pair[])=>void},
    reschedule:()=>void) {
  const {labels,sharedClock,setPs2}=analyzer;
  const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>("#io-"+id)!;
  const panel=get("panel"), open=get("open"), form=get<HTMLFormElement>("form");
  const config=get<HTMLDetailsElement>("config"), editor=pinEditor();
  const error=get("error"), container=get("monitor");
  let byName: Map<string,Port> | undefined;
  const lookup=()=>byName??=new Map(ports.map(p=>[p.side[0].toUpperCase()+p.index,p]));
  const active:Active[]=[];
  let batch:ReturnType<typeof outputBatch>;
  // A pending tick may be retried after a live LUT edit. Advance each
  // device's transmitter once and sample only units still connected.
  const prepared=new Set<Unit>();
  let editing:Active|undefined, disposed=false;
  let api:Awaited<ReturnType<typeof loadDecoder>>;
  const timing=setupTiming(changed,()=>{if (!disposed) reschedule();});
  const speakers=setupSpeakers(timing.playback);
  const reference=get<HTMLFormElement>("reference"), rate=get<HTMLInputElement>("rate");
  const source=get<HTMLSelectElement>("source"), base=get<HTMLDetailsElement>("base");
  const clockError=get("clock-error");
  const devices=()=>active.map(item=>item.device);

  const bar=get("bar");
  bar.onpointerdown=e=>{
    if ((e.target as Element).closest("button")) return;
    const rect=panel.getBoundingClientRect(), x=e.clientX-rect.left,y=e.clientY-rect.top;
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove=ev=>{
      if (!bar.hasPointerCapture(ev.pointerId)) return;
      panel.style.left=Math.max(0,Math.min(innerWidth-rect.width,ev.clientX-x))+"px";
      panel.style.top=Math.max(0,Math.min(innerHeight-rect.height,ev.clientY-y))+"px";
    };
  };

  let basis:Active|undefined;
  function showRate(preserve=false) {
    const item=active[source.value==="" ? -1 : Number(source.value)];
    const editingRate=preserve && item===basis && document.activeElement===rate;
    basis=item;
    reference.hidden=!item?.period;
    if (!item?.period) return;
    const [label,periodUnit,rateUnit,def]=scale(item.device.kind);
    get("cycle").textContent=label+item.period+periodUnit;
    get("rate-unit").textContent=rateUnit;
    if (editingRate) return;
    rate.setCustomValidity("");
    rate.value=String(timing.clock ? +(timing.clock.hz/item.period).toPrecision(9) : def);
  }
  function measure(force=false) {
    let rebuild=force, update=force;
    for (const item of active) {
      const period=item.unit.period?.()??0;
      if (!force && period===item.period) continue;
      if (!!item.period!==!!period) rebuild=true;
      if (item===basis) update=true;
      item.period=period;
      const [,,unit]=scale(item.device.kind);
      item.speed.textContent=timing.clock && period ?
        (timing.clock.hz/period).toLocaleString("ja-JP",{maximumSignificantDigits:7})+" "+unit : "";
    }
    if (rebuild) {
      source.replaceChildren();
      active.forEach(({device,period},i)=>{
        if (period) source.add(new Option((i+1)+"　"+device.title,String(i)));
      });
      source.hidden=source.length<2;
      if (basis?.period && active.includes(basis)) source.value=String(active.indexOf(basis));
    }
    if (rebuild || update) showRate(!force);
  }
  source.onchange=()=>showRate();
  rate.oninput=()=>rate.setCustomValidity("");
  function start(device:Connection, view:HTMLElement) {
    return monitor(api,device,circuit,view,labels,timing.clock,speakers);
  }
  function applyTime(clock?:Timebase) {
    checkConnections(devices(),clock);
    const resetAudio=clock?.hz!==timing.clock?.hz;
    timing.apply(clock);
    sharedClock(clock?.hz);
    if (resetAudio) for (const item of active) if (item.device.kind==="spk") {
      item.unit.free();
      item.unit=start(item.device,item.view);
      item.unit.draw();
    }
    measure(true);
    clockError.textContent="";
    base.open=false;
    get("clear-time").hidden=!clock;
    changed();
  }
  get<HTMLFormElement>("clock").onsubmit=e=>{
    e.preventDefault();
    try {applyTime(timing.read());} catch(e) {clockError.textContent=(e as Error).message;}
  };
  get("clear-time").onclick=()=>{
    try {applyTime();} catch(e) {clockError.textContent=(e as Error).message;}
  };
  reference.onsubmit=e=>{
    e.preventDefault();
    const item=basis;
    if (!item?.period || item.unit.period?.()!==item.period) return;
    const hz=item.period*rate.valueAsNumber;
    if (hz<1 || hz>1e9) {
      rate.setCustomValidity("1〜1,000,000,000 tick/s に収まる値を指定してください");
      rate.reportValidity();
      return;
    }
    applyTime(Number.isInteger(hz) ? timebase(hz,"hz") : timebase(1e9/hz,"ns"));
  };
  function edit(item?:Active) {
    editing=item;
    editor.edit(item?.device.kind??"uart",item?.device.values);
    get("action").textContent=item ? item.device.title+"のピン設定" : "機器とピン設定";
    get("apply").textContent=item ? "更新" : "接続";
    get("off").hidden=!item;
  }
  function configure(item?:Active) {
    panel.hidden=false;
    edit(item);
    config.open=true;
    panel.scrollTop=0;
    editor.kind.focus({preventScroll:true});
  }
  function updatePanel() {
    batch=undefined;
    const count=active.length;
    setPs2(active.flatMap(({device:{kind,values}})=>kind==="ps2key" || kind==="ps2mouse" ?
      [{clk:"i"+values.clk,data:"i"+values.data}] : []));
    open.textContent=count ? "I/O "+count : "I/O";
    get("title").textContent=count ? count+" 台" : "";
    get("add").hidden=!count;
    timing.setAudioOnly(!!count && active.every(item=>item.device.kind==="spk"));
    measure(true);
  }
  function remove(item:Active) {
    const i=active.indexOf(item);
    if (i<0) return;
    prepared.delete(item.unit);
    item.unit.free();
    item.section.remove();
    active.splice(i,1);
    if (editing===item) {
      edit(active.at(-1));
      config.open=!active.length;
    }
    updatePanel();
    changed();repaint();
  }
  function attach(device:Connection, previous?:Active) {
    const section=document.createElement("section");
    section.className="io-device";
    section.dataset.kind=device.kind;
    const header=section.appendChild(document.createElement("header"));
    header.appendChild(document.createElement("strong")).textContent=device.title;
    const speed=header.appendChild(document.createElement("span"));
    const settings=header.appendChild(document.createElement("button"));
    settings.textContent="設定";
    const off=header.appendChild(document.createElement("button"));
    off.textContent="切断";
    const pins=section.appendChild(document.createElement("div"));
    pins.className="io-pins";
    pins.textContent=device.summary;
    const view=section.appendChild(document.createElement("div"));
    if (previous) {
      prepared.delete(previous.unit);
      previous.unit.free();
    }
    const item:Active={device,unit:start(device,view),section,view,period:0,speed};
    settings.onclick=()=>configure(item);
    off.onclick=()=>remove(item);
    if (previous) {
      previous.section.replaceWith(section);
      active[active.indexOf(previous)]=item;
    } else {
      container.append(section);
      active.push(item);
    }
    item.unit.draw();
    return item;
  }
  async function connect() {
    const values:Record<string,string>={};
    for (const [k,v] of new FormData(form)) values[k]=String(v);
    const device=connection(editor.kind.value,values,lookup());
    const previous=editing;
    if (device.kind==="spk" && !timing.clock) base.open=true;
    checkConnections([...active.filter(a=>a!==previous).map(a=>a.device),device],timing.clock);
    api??=await loadDecoder();
    if (disposed || previous!==editing) return;
    const item=attach(device,previous);
    edit(item);
    config.open=false;
    updatePanel();
    changed();repaint();
    form.dispatchEvent(new Event("io-connected",{bubbles:true}));
    item.section.scrollIntoView({block:"nearest"});
  }
  form.onsubmit=e=>{
    e.preventDefault();
    void connect().catch(e=>error.textContent=e.message);
  };
  get("off").onclick=()=>{if (editing) remove(editing);};
  get("add").onclick=()=>configure();
  function hide(){
    panel.hidden=true;
    for (const item of active) item.unit.silence?.();
  }
  function draw(){
    if (panel.hidden || !active.length) return;
    for (const item of active) item.unit.draw();
    measure();
  }
  open.onclick=()=>{if (!panel.hidden) hide(); else {panel.hidden=false;draw();}};
  get("hide").onclick=hide;
  panel.hidden=!initial;
  config.open=true;
  base.open=false;
  clockError.textContent="";
  get("clear-time").hidden=true;
  edit();
  timing.apply();
  updatePanel();
  async function restore() {
    if (!initial) return;
    try {
      const {items,clock,sync}=readIO(initial,lookup());
      if (items.length) api=await loadDecoder();
      if (disposed) return;
      timing.apply(clock,sync);
      get("clear-time").hidden=!clock;
      sharedClock(clock?.hz);
      for (const device of items) attach(device);
      edit(active.at(-1));
      config.open=false;
      updatePanel();
    } catch(e) {error.textContent=(e as Error).message;}
  }
  return {
    restore,settings:()=>writeIO(devices(),timing.clock,timing.automatic),timing,
    resize(width:number,height:number) {
      const dropped:string[]=[];
      const kept=devices().filter(device=>{
        const missing=device.pins.filter((p):p is Port=>!!p &&
          p.index>(p.side==="up" || p.side==="down" ? width : height));
        if (!missing.length) return true;
        dropped.push(device.title+"（"+missing.map(p=>p.side[0].toUpperCase()+p.index).join("、")+"）");
        return false;
      });
      return {dropped,settings:writeIO(kept,timing.clock,timing.automatic)};
    },
    showSettings(pin:Port) {
      configure(active.find(item=>item.device.drivers.has(pin)));
      get("off").focus();
      get("off").scrollIntoView({block:"nearest"});
    },
    limit(){
      let due:number|undefined;
      for (const item of active) {
        const ticks=item.unit.limit?.();
        if (ticks!==undefined) due=Math.min(due??Infinity,ticks);
      }
      return due??timing.limit();
    },
    // All devices see the same instant, regardless of their order in the UI.
    get connected() { return active.length > 0; },
    capture(base?:ProbeWindow) {
      if (!batch || batch.base!==base) batch=outputBatch(active,base);
      if (!batch?.ready()) return;
      // An extra monitor pin can widen the matrix. Analyzer slots stay first.
      if (batch.history!==base) batch.history?.clear(base?.trigger);
      return batch;
    },
    prepareTick() {
      for (const {unit} of active) if (!prepared.has(unit)) {
        unit.drive?.();
        prepared.add(unit);
      }
    },
    sampleBatch(batch:NonNullable<ReturnType<typeof outputBatch>>, values:Uint8Array) {
      batch.sample(values,prepared);
    },
    sampleTick() {
      for (const {unit} of active) if (prepared.has(unit)) unit.sample();
      prepared.clear();
    },
    step(){
      for (let i=0;i<active.length;i++) active[i].unit.drive?.();
      circuit.step();
      for (let i=0;i<active.length;i++) active[i].unit.sample();
    },
    draw,
    reset(){
      prepared.clear();
      for (const item of active) {
        item.unit.free();
        item.unit=start(item.device,item.view);
      }
      timing.reset();
      measure(true);
    },
    intercept:editor.intercept,
    dispose(){
      disposed=true;
      prepared.clear();
      editor.dispose();
      for (const item of active) item.unit.free();
      active.length=0;
      container.replaceChildren();
      timing.dispose();
    }
  };
}
