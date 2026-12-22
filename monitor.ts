import type {Circuit} from "./circuit.ts";
import type {loadDecoder} from "./decode.ts";
import {portConnections, type Port as Pin} from "./ports.ts";
import type {Speakers} from "./speaker.ts";
import {ps2} from "./ps2.ts";
import type {Timebase} from "./timebase.ts";
import {rgb, type Connection} from "./io-config.ts";
type Engine = Awaited<ReturnType<typeof loadDecoder>>;
const idFor = (p:Pin)=> p.side[0].toUpperCase()+p.index;
export type Unit = {
  sample():void;
  samples?(values:Uint8Array,stride:number,pins:Uint16Array):void;
  // The input driver can be skipped until another browser event arrives.
  holdsInputs?():boolean;
  draw():void; free():void; drive?():void; limit?():number|undefined; silence?():void; period?():number;
};

export function monitor(api:Engine, connection:Connection,
    circuit:Circuit, view:HTMLElement, labels:Map<string,string>, clock:Timebase|undefined,
    speaker:Speakers):Unit {
  view.replaceChildren();
  const {kind,opts,pins:lines,drivers}=connection;
  const set=(pin:Pin, value:boolean)=>{
    if (pin.high!==value) {pin.high=value;circuit.setInput(pin.side,pin.index,value);}
  };
  const unit=create();
  for (const [pin,owner] of drivers) {pin.driven=owner;set(pin,true);}
  return {...unit, free(){
    for (const pin of drivers.keys()) {pin.driven=undefined;set(pin,false);}
    unit.free();
  }};

  function create():Unit {
    if (kind==="ps2key" || kind==="ps2mouse") {
      const clk=lines[0]!, data=lines[1]!;
      return ps2(view,new api.Ps2(opts.bit),kind==="ps2mouse",opts.bit,(c,d)=>{set(clk,c);set(data,d);});
    }
    const read = (p:Pin) => !!p.output();
    function bus() {
      let value=0;
      for (let i=0;i<lines.length;i++) if (lines[i] && read(lines[i]!)) value|=1<<i;
      return value;
    }
    if (kind==="spk") {
      const pins=lines.filter((p):p is Pin=>!!p);
      const controls=[...new Set(pins)].filter(p=>portConnections(circuit,p.side,p.index).input)
        .map(p=>({name:labels.get("i"+idFor(p)) ?? idFor(p),state:()=>p.high,toggle:()=>p.toggle()}));
      return speaker(view,api.Speaker,bus,pins.length,clock!,!!opts.dac,opts.lp,controls);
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
        return {sample:()=>device.sample(bus()),samples:device.samples.bind(device),
          free:()=>device.free(),period:()=>device.period(),draw(){
          const data=device.take();
          if (data.length) append(Array.from(data,v=>hex(v&255)+(lines[2]?"/"+hex(v>>8):"")).join(" ")+" ");
        }};
      }
      const device=new api.Terminal(opts.bit);
      const [tx,rx]=lines;
      const decoder=new TextDecoder();
      if (rx) {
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
        drive:rx?()=>set(rx,device.drive()):undefined,
        holdsInputs:rx?()=>device.rx_idle():undefined,
        sample:()=>device.sample(read(tx!)),
        samples:device.samples.bind(device),
        draw(){
          const data=device.take();
          if (data.length) append(decoder.decode(data,{stream:true}));
          if (errors!==device.errors()) {errors=device.errors();info.textContent="8N1　framing error "+errors+"　";}
        },
        free:()=>device.free()
      };
    }
    if (kind==="lcd") {
      const device=new api.TextLcd();
      const pre=view.appendChild(document.createElement("pre"));
      pre.className="lcd";
      return {sample:()=>device.sample(bus()),samples:device.samples.bind(device),free:()=>device.free(),draw(){
        const text=device.take();if (text && pre.textContent!==text) pre.textContent=text;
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
      return {sample:()=>device.sample(read(lines[0]!)),samples:device.samples.bind(device),
        draw:()=>draw(device.take()),free:()=>device.free(),period:()=>device.period()};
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
    return {sample:kind==="vga"?()=>device.vga(bus()):()=>device.dvi(bus()),
      samples:(kind==="vga"?device.vga_samples:device.dvi_samples).bind(device),
      free:()=>device.free(),period:()=>device.period(),draw(){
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
}
