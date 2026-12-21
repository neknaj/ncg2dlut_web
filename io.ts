import type {Circuit} from "./circuit.ts";
import {loadDecoder} from "./decode.ts";
import {portConnections,type Port as Pin} from "./ports.ts";
import {speaker} from "./speaker.ts";
import {setupTiming, timebase, type Timebase} from "./timebase.ts";
type Engine = Awaited<ReturnType<typeof loadDecoder>>;
type Model = {name:string; pins:string[]; options:Record<string,[string,number,number,number]>; hint:string};
const rgb = ["r","g","b"] as const;
const colorPin = (channel:string, bit:number) => bit ? channel+bit : channel;
const models:Record<string,Model> = {
  spk:{name:"SPK スピーカー",pins:["d0","d1?","d2?","d3?","d4?","d5?","d6?","d7?"],
    options:{dac:["方式",0,0,1],lp:["LPF (Hz)",0,0,20000]},
    hint:"D0 から順に指定する。等抵抗は HIGH の本数、R–2R は D0 を最下位とする2進値に比例する。LPF は 0 で無効。再生中は音声に合わせて実行速度を制限する。"},
  uart:{name:"UART 端末",pins:["tx","rx?"],options:{bit:["tick/bit",4,1,1000000]},hint:"8N1。回路の TX から受信し、RX に送信する。RX は接続中に端末が駆動する。"},
  spi:{name:"SPI モニター",pins:["sck","mosi","miso?","cs?"],options:{mode:["モード",0,0,3],lsb:["LSB first",0,0,1]},hint:"8 bit。CS は負論理。LSB first は 1 で有効。"},
  ws2812b:{name:"WS2812B / NeoPixel",pins:["din"],options:{n:["LED 数",8,1,1024],hi:["1 の閾値",2,1,100000],low:["リセット",32,1,1000000]},hint:"GRB、MSB first。HIGH の長さで 0 と 1 を判定し、連続 LOW で色を確定する。単位は tick。"},
  lcd:{name:"文字 LCD 16×2",pins:["rs","e","d4","d5","d6","d7"],options:{},hint:"HD44780 互換の 4 bit 書き込み。E の立ち下がりで上位、下位の順に受信する。"},
  vga:{name:"VGA / RGB",pins:["pclk","hs","vs","de"],options:{dac:["抵抗",1,0,1]},
    hint:"PCLK の立ち上がりで読む。HS・VS は負論理、DE は正論理。画面サイズは自動検出。等抵抗は HIGH の本数、R–2R は各色の 0 番を最下位ビットとする。"},
  dvi:{name:"DVI / TMDS",pins:["b","g","r"],options:{},hint:"3 レーン、各 1 bit/tick、LSB first。制御シンボルから同期と画面サイズを検出する。HS・VS は負論理。"},
  clock:{name:"時間基準のみ",pins:[],options:{},hint:"1 tick の時間または周波数を指定する。"},
};
const title = (key:string) => models[key].name;
const idFor = (p:Pin)=> p.side[0].toUpperCase()+p.index;
type Unit = {sample():void; draw():void; free():void; drive?():void; limit?():number|undefined; silence?():void; period?():number};

function monitor(api:Engine, kind:string, opts:Record<string,number>, lines:(Pin|undefined)[],
    circuit:Circuit, view:HTMLElement, labels:Map<string,string>, clock:Timebase|undefined,
    onPlaying:(value:boolean, speed?:number)=>void):Unit {
  view.replaceChildren();
  if (kind==="clock") return {sample(){},draw(){},free(){}};
  const read = (p:Pin) => circuit.getOutput(p.side,p.index);
  function bus() {
    let value=0;
    for (let i=0;i<lines.length;i++) if (lines[i] && read(lines[i]!)) value|=1<<i;
    return value;
  }
  if (kind==="spk") {
    const pins=lines.filter((p):p is Pin=>!!p);
    const controls=[...new Set(pins)].filter(p=>portConnections(circuit,p.side,p.index).input)
      .map(p=>({name:labels.get("i"+idFor(p)) ?? idFor(p),state:()=>p.high,toggle:()=>p.button.click()}));
    return speaker(view,api.Speaker,bus,pins.length,clock!,!!opts.dac,opts.lp,controls,onPlaying);
  }
  if (kind==="uart" || kind==="spi") {
    const log=view.appendChild(document.createElement("pre"));
    const info=view.appendChild(document.createElement("small"));
    const clear=view.appendChild(document.createElement("button"));
    clear.textContent="消去";
    clear.onclick=()=>{log.textContent="";};
    function append(text:string) {
      if (!text) return;
      const end=log.scrollHeight-log.clientHeight-log.scrollTop<4;
      log.textContent=(log.textContent+text).slice(-8192);
      if (end) log.scrollTop=log.scrollHeight;
    }
    if (kind==="spi") {
      const device=new api.SpiMonitor(opts.mode,!!opts.lsb);
      const hex=(v:number)=>v.toString(16).padStart(2,"0").toUpperCase();
      info.textContent=lines[2]?"MOSI / MISO　":"MOSI　";
      return {sample:()=>device.sample(bus()),free:()=>device.free(),period:()=>device.period(),draw(){
        const data=device.take();
        if (data.length) append(Array.from(data,v=>hex(v&255)+(lines[2]?"/"+hex(v>>8):"")).join(" ")+" ");
      }};
    }
    const device=new api.Terminal(opts.bit);
    const [tx,rx]=lines;
    const decoder=new TextDecoder();
    const set=(value:boolean)=>{
      if (rx && rx.high!==value) {rx.high=value;circuit.setInput(rx.side,rx.index,value);}
    };
    if (rx) {
      rx.driven = "UART 端末の RX";
      set(true);
      const form=view.appendChild(document.createElement("form"));
      const text=form.appendChild(document.createElement("input"));
      text.placeholder="UTF-8 送信";
      text.maxLength=2048;
      const suffix=form.appendChild(document.createElement("select"));
      suffix.add(new Option("改行なし",""));suffix.add(new Option("LF","lf"));suffix.add(new Option("CRLF","crlf"));
      form.appendChild(document.createElement("button")).textContent="送信";
      form.onsubmit=e=>{
        e.preventDefault();
        const data=text.value+(suffix.value==="lf"?"\n":suffix.value==="crlf"?"\r\n":"");
        if (device.send(new TextEncoder().encode(data))) text.value="";
        else info.textContent="送信待ちが上限に達した";
      };
    }
    let errors=-1;
    return {
      period:()=>opts.bit,
      drive:rx?()=>set(device.drive()):undefined,
      sample:()=>device.sample(read(tx!)),
      draw(){
        const data=device.take();
        if (data.length) append(decoder.decode(data,{stream:true}));
        if (errors!==device.errors()) {errors=device.errors();info.textContent="8N1　framing error "+errors+"　";}
      },
      free(){if (rx) rx.driven = undefined;set(false);device.free();}
    };
  }
  if (kind==="lcd") {
    const device=new api.TextLcd();
    const pre=view.appendChild(document.createElement("pre"));
    pre.className="lcd";
    return {sample:()=>device.sample(bus()),free:()=>device.free(),draw(){
      const text=device.take();if (text) pre.textContent=text;
    }};
  }
  const canvas=view.appendChild(document.createElement("canvas"));
  const ctx=canvas.getContext("2d")!;
  if (kind==="ws2812b") {
    const device=new api.Strip(opts.n,opts.hi,opts.low);
    const cols=Math.min(16,opts.n);
    canvas.className="strip";
    canvas.style.width=cols*42+"px";
    canvas.width=48*cols;canvas.height=48*Math.ceil(opts.n/cols);
    ctx.scale(2,2);
    function draw(data:Uint8Array){
      if (!data.length) return;
      ctx.clearRect(0,0,canvas.width/2,canvas.height/2);
      for(let i=0;i<data.length;i+=3){
        ctx.fillStyle="rgb("+data[i]+","+data[i+1]+","+data[i+2]+")";
        ctx.strokeStyle="#555";ctx.beginPath();
        ctx.arc((i/3%cols)*24+12,Math.floor(i/3/cols)*24+12,9,0,2*Math.PI);
        ctx.fill();ctx.stroke();
      }
    }
    draw(new Uint8Array(3*opts.n));
    return {sample:()=>device.sample(read(lines[0]!)),draw:()=>draw(device.take()),free:()=>device.free(),period:()=>device.period()};
  }
  canvas.hidden=true;
  const device=new api.Raster();
  const dimensions=view.insertBefore(document.createElement("div"),canvas);
  if (kind==="vga") {
    device.rgb(opts.r,opts.g,opts.b,!!opts.dac);
    const depths=rgb.map(k=>opts.dac ? 2**opts[k] : opts[k]+1);
    const colorInfo=view.insertBefore(document.createElement("small"),canvas);
    colorInfo.textContent=(depths.every(n=>n===2)?"":opts.dac ? "R–2R　" : "等抵抗　")+
      depths.map((n,i)=>rgb[i].toUpperCase()+" "+n).join("　")+" 段階　"+
      (depths[0]*depths[1]*depths[2]).toLocaleString("ja-JP")+" 色";
  }
  let image:ImageData|undefined, status=-1;
  const issues=["","垂直同期を待機中","画面サイズを検出中","行ごとの画素数が一致しない",
    "画像の上限を超過（各辺 8192、合計 8,847,360 画素）","有効画素を待機中"];
  return {sample:kind==="vga"?()=>device.vga(bus()):()=>device.dvi(bus()),free:()=>device.free(),period:()=>device.period(),draw(){
    const pixels=device.take(), state=device.issue();
    if (pixels.length) {
      const width=device.width(), height=pixels.length/(4*width);
      if (!image || width!==image.width || height!==image.height) {
        canvas.width=width;canvas.height=height;
        canvas.hidden=false;
        image=ctx.createImageData(width,height);
        status=-1;
      }
      image.data.set(pixels);ctx.putImageData(image,0,0);
    }
    if (status!==state) {
      status=state;
      dimensions.textContent=issues[state] || (image ? image.width+" × "+image.height+" px" : "");
    }
  }};
}

export function setupIO(circuit:Circuit, ports:Pin[], initial:string|null, changed:()=>void, repaint:()=>void,
    labels:Map<string,string>, reschedule:()=>void) {
  const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>("#io-"+id)!;
  const panel=get("panel"), open=get("open"), form=get<HTMLFormElement>("form");
  const config=get<HTMLDetailsElement>("config"), kind=get<HTMLSelectElement>("kind");
  const fields=get("fields"), error=get("error"), view=get("monitor");
  const lookup=new Map(ports.map(p=>[idFor(p),p]));
  let active="", unit:Unit|undefined, target:HTMLInputElement|undefined, disposed=false;
  let make:(()=>Unit)|undefined;
  const timing=setupTiming(changed,()=>{if (!disposed) reschedule();});
  const reference=get<HTMLFormElement>("reference"), rate=get<HTMLInputElement>("rate");
  const cycle=get("cycle"), units=get("rate-unit");
  let signal="", period=0, baseHz=0;
  function measure() {
    const next=unit?.period?.() ?? 0;
    if (next===period) return;
    period=next;
    reference.hidden=!period;
    if (!period) return;
    const uart=signal==="uart", spi=signal==="spi";
    cycle.textContent=(uart?"設定 ":"実測 ")+period+(uart?" tick/bit":spi?" tick/SCK":" tick/frame");
    units.textContent=uart?"baud":spi?"Hz":"fps";
    if (!rate.value) rate.value=String(baseHz ? +(baseHz/period).toPrecision(8) : uart ? 9600 : spi ? 100000 : 10);
  }
  rate.oninput=()=>rate.setCustomValidity("");
  reference.onsubmit=e=>{
    e.preventDefault();
    if (!period || unit?.period?.()!==period) return;
    const hz=period*rate.valueAsNumber;
    if (hz<1 || hz>1e9) {
      rate.setCustomValidity("1〜1,000,000,000 tick/s に収まる値を指定してください");
      rate.reportValidity();
      return;
    }
    const clock=Number.isInteger(hz) ? timebase(hz,"hz") : timebase(1e9/hz,"ns");
    baseHz=clock.hz;
    const [key,value]=clock.key.split("-");
    if (kind.value===signal) timing.edit(signal,{[key]:value});
    timing.apply(clock,signal);
    changed();
  };
  kind.replaceChildren(...Object.keys(models).map(k=>new Option(title(k),k)));
  function edit(key:string, values:Record<string,string>={}) {
    fields.replaceChildren();
    error.textContent="";
    target=undefined;
    kind.value=key;
    timing.edit(key,values);
    const model=models[key];
    get("help").textContent=model.hint;
    function updateDac() {
      const select=fields.querySelector<HTMLSelectElement>("[name=dac]");
      if (!select) return;
      const multi=key==="vga"
        ? rgb.some(k=>Number(fields.querySelector<HTMLSelectElement>("[name="+k+"-pins]")!.value)>1)
        : !!fields.querySelector<HTMLInputElement>("[name=d1]")?.value.trim();
      select.parentElement!.hidden=!multi;
    }
    fields.oninput=updateDac;
    function add(key:string,caption:string,parent=fields) {
      const label=parent.appendChild(document.createElement("label"));
      label.textContent=caption;
      const input=label.appendChild(document.createElement("input"));
      input.name=key;
      input.required=true;
      return input;
    }
    function addPin(name:string,caption?:string,parent=fields) {
      const k=name.replace("?","");
      const input=add(k,caption??k.toUpperCase()+(name.endsWith("?")?" (任意)":""),parent);
      input.placeholder=k==="rx"?"入力":"出力";
      input.required=!name.endsWith("?");
      input.value=values[k]??"";
      input.onfocus=()=>{target=input;input.select();};
      input.onblur=()=>{target=undefined;};
      return input;
    }
    for (const name of model.pins) addPin(name);
    if (key==="vga") {
      const group=fields.appendChild(document.createElement("div"));
      group.className="rgb-inputs";
      for (const k of rgb) {
        const bank=group.appendChild(document.createElement("div"));
        const label=bank.appendChild(document.createElement("label"));
        label.textContent=k.toUpperCase();
        const width=label.appendChild(document.createElement("select"));
        width.name=k+"-pins";
        width.setAttribute("aria-label",k.toUpperCase()+" のピン数");
        const bits=Array.from({length:8},(_,i)=>{
          width.add(new Option((i+1)+" 本",String(i+1)));
          const field=addPin(colorPin(k,i),k.toUpperCase()+i,bank);
          if (field.value) width.value=String(i+1);
          return field;
        });
        const update=()=>bits.forEach((pin,i)=>{
          pin.disabled=pin.parentElement!.hidden=i>=Number(width.value);
        });
        width.onchange=update;
        update();
      }
    }
    for (const [k,[label,def,min,max]] of Object.entries(model.options)) {
      if (k==="dac") {
        const field=fields.appendChild(document.createElement("label"));
        field.textContent=label;
        const select=field.appendChild(document.createElement("select"));
        select.name=k;
        select.add(new Option("等抵抗","0"));
        select.add(new Option("R–2R","1"));
        select.value=values[k]??String(def);
        continue;
      }
      const input=add(k,label);input.type="number";
      input.min=String(min);input.max=String(max);input.value=values[k]??String(def);
    }
    updateDac();
  }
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
  function assign(e:PointerEvent) {
    swallow=undefined;
    if (!target || panel.hidden || !config.open) return;
    const pin=(e.target as Element).closest<HTMLButtonElement>(".port");
    if (!pin) return;
    const addr=pin.dataset.pin;
    if (!addr) return;
    e.preventDefault();
    target.value=addr;
    target.dispatchEvent(new Event("input",{bubbles:true}));
    target.blur();
    swallow=pin;
  }
  let swallow:HTMLButtonElement|undefined;
  const board=document.querySelector<HTMLElement>(".board")!;
  board.addEventListener("pointerdown",assign,true);
  function disconnect(){
    unit?.free();unit=undefined;make=undefined;
    signal="";period=0;baseHz=0;reference.hidden=true;rate.value="";rate.setCustomValidity("");
    timing.apply();
    active="";open.textContent="I/O";get("title").textContent="";
    view.replaceChildren();config.open=true;
  }
  async function connect(auto=true){
    const value=kind.value, model=models[value], parts=[value];
    const input=(k:string)=> (form.elements.namedItem(k) as HTMLInputElement).value.trim();
    const opts:Record<string,number>={};
    const names=[...model.pins];
    if (value==="vga") for(const k of rgb) {
      opts[k]=Number(input(k+"-pins"));
      for(let bit=0;bit<opts[k];bit++) names.push(colorPin(k,bit));
    }
    const pins=names.map(name=>{
      const k=name.replace("?","");
      const id=input(k).toUpperCase();
      if (!id && name.endsWith("?")) return;
      const p=lookup.get(id);
      if (!p) throw new Error(k.toUpperCase()+" のピンを盤面内で指定してください");
      parts.push(k+"-"+id);
      return p;
    });
    for (const [k,[label,,min,max]] of Object.entries(model.options)){
      const n=input(k)==="" ? NaN : Number(input(k));
      if (!Number.isInteger(n)||n<min||n>max) throw new Error(label+" は "+min+"〜"+max);
      parts.push(k+"-"+n);
      opts[k]=n;
    }
    if (value==="spk" && pins.some((pin,i)=>pin && pins.slice(0,i).includes(undefined))) {
      throw new Error("D0 から順にピンを指定してください");
    }
    const clock=timing.read();
    const api=await loadDecoder();
    if (disposed) return;
    disconnect();
    make=()=>monitor(api,value,opts,pins,circuit,view,labels,clock,timing.playback);
    unit=make();
    signal=value;baseHz=clock?.hz ?? 0;
    measure();
    active=parts.join(".");
    timing.apply(clock,value,auto);
    config.open=false;
    open.textContent="I/O ●";
    get("title").textContent=title(value)+(value==="vga"?rgb.map(k=>opts[k]).join(""):"");
    error.textContent="";
    unit.draw();
  }
  kind.onchange=()=>edit(kind.value);
  form.onsubmit=e=>{
    e.preventDefault();
    void connect().then(()=>{changed();repaint();}).catch(e=>error.textContent=e.message);
  };
  get("off").onclick=()=>{disconnect();changed();repaint();};
  function hide(){panel.hidden=true;unit?.silence?.();}
  open.onclick=()=>{if (!panel.hidden) hide(); else {panel.hidden=false;unit?.draw();measure();}};
  get("hide").onclick=hide;
  panel.hidden=!initial;
  disconnect();
  edit("uart");
  async function restore() {
    if (!initial) return;
    try {
      const [key,...parts]=initial.slice(0,512).split(".");
      if(!Object.hasOwn(models,key)) throw new Error("未対応の機器");
      const settings=Object.fromEntries(parts.map(p=>p.split("-",2)));
      edit(key,settings);
      await connect(settings.sync!=="0");
    } catch(e) {error.textContent=String(e);}
  }
  return {
    restore, settings:()=>active+timing.suffix(), timing,
    showSettings() {
      panel.hidden=false;config.open=true;
      get("off").focus();
      get("off").scrollIntoView({block:"nearest"});
    },
    limit:()=>unit?.limit?.()??timing.limit(),
    step(){
      unit?.drive?.();
      circuit.step();
      unit?.sample();
    },
    draw(){if (!panel.hidden) {unit?.draw();measure();}},
    reset(){unit?.free();unit=make?.();},
    intercept(pin:HTMLButtonElement){
      const blocked=swallow===pin;
      swallow=undefined;return blocked;
    },
    dispose(){disposed=true;board.removeEventListener("pointerdown",assign,true);disconnect();timing.dispose();}
  };
}
