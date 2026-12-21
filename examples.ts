import type {Design} from "./binary.ts";
import {keyboardLcd,mouseLcd,ps2Lcd} from "./ps2-lcd.ts";
import {audioPins, scaleCircuit} from "./scale.ts";
import {dviAnimation, gradient, stripAnimation, vgaAnimation} from "./animation.ts";
import {logicFixtures, logicGroups} from "./examples/logic/index.ts";

type Example = {id:string; name:string; io:string; signals:string[]; samples:number[]; design?:Design; delay?:number; note?:string;
  pins?:string[]; switches?:string[]; loop?:boolean; frame?:number; window?:number};
const hello = "Hello, world!";

function ps2(id:"keyboard"|"mouse"|"ps2"):Example {
  const both=id==="ps2", height=both?4:2;
  const names=both ? ["K CLK","K DATA","M CLK","M DATA"] : ["CLK","DATA"];
  const keys="ps2key.clk-L1.data-L2.bit-8", mouse="ps2mouse.clk-L1.data-L2.bit-8";
  return {
    id,name:"PS/2　"+(both?"キーボードとマウス":id==="keyboard"?"キーボード":"マウス"),
    io:"clock.hz-100000.sync-0~"+(both?keys+"~ps2mouse.clk-L3.data-L4.bit-8":id==="keyboard"?keys:mouse),
    signals:[...names,...names.map(k=>k+" out")],samples:[],
    pins:["iL","oR"].flatMap(side=>names.map((_,i)=>side+(i+1))),
    design:{width:8,height,luts:Array(8*height).fill(0x2222222200000000n)},
    note:"各 12.5 kHz　波形を低速表示",delay:2,window:512
  };
}

// Each row sends a waveform to its left boundary. The composition of
// the first t buffers/inverters applied to LOW equals sample t.
export function pattern(samples:number[], height:number):Design {
  const width=samples.length, luts:bigint[]=[];
  for(let row=0;row<height;row++) {
    let prev=0;
    for(const [x,sample] of samples.entries()){
      const bit=(sample>>row)&1;
      // right input (2) -> left output (8)
      // Terminate the row at LOW so the opposite boundary stays unused.
      if (x===width-1) luts.push(bit===prev ? 0n : 0x8888888888888888n);
      else luts.push(bit===prev ? 0x8800880088008800n : 0x0088008800880088n);
      prev=bit;
    }
  }
  return {width,height,luts};
}

// Fold the return path into the same row. Each directed hop toggles
// exactly when successive samples differ. The last sample restores LOW.
export function repeat(samples:number[], gate=false):Design {
  if (samples.length<2 || samples.length%2 || samples.at(-1)!==0) throw new Error("Invalid loop");
  const width=samples.length/2+1, luts:bigint[]=[];
  const flip=(n:number)=>samples[n]^(samples[n-1]??0);
  for (let x=0;x<width;x++) {
    let lut=0n;
    for (let pins=0;pins<16;pins++){
      const west=((pins>>1)&1)^flip(x), east=((pins>>3)&1)^flip(samples.length-x);
      const out=x===0 ? west*(!gate || (pins&8) ? 10 : 2) : x===width-1 ? east*8 : west*8+east*2;
      lut|=BigInt(out)<<BigInt(4*pins);
    }
    luts.push(lut);
  }
  return {width,height:1,luts};
}

function stack(rows:Design[]):Design {
  return {width:rows[0].width,height:rows.reduce((sum,r)=>sum+r.height,0),luts:rows.flatMap(r=>r.luts)};
}

function scale():Example {
  return {id:"scale",name:"SPK　ドレミファソラシド",io:"spk.d0-U13.d1-U15.d2-U17.d3-U19.hz-8192.dac-1.lp-1800",
    signals:["D0","D1","D2","D3"],pins:audioPins.map(x=>"oU"+x),
    samples:[],design:scaleCircuit(),note:"4 bit 三角波　2 秒周期"};
}

// A one-bit pulse-density stream for each partial. Gating the external tap
// leaves each ring running, so switching a voice never resets the phase.
function harmonics():Example {
  const voices=[1,2,3,4].map(n=>{
    const period=120/n;
    let error=0.5;
    const half=Array.from({length:period/2},(_,i)=>{
      error+=0.5+0.46*Math.sin(2*Math.PI*i/period);
      const bit=Math.floor(error);
      error-=bit;
      return bit;
    });
    const wave=[...half,...half.map(b=>1-b)];
    while (wave.at(-1)) wave.unshift(wave.pop()!);
    return Array.from({length:120},(_,i)=>wave[i%period]);
  });
  const design=stack(voices.map((wave,i)=>repeat(wave,i!==0)));
  return {id:"harmonics",name:"SPK　倍音を重ねる",io:"spk.d0-L1.d1-L2.d2-L3.d3-L4.hz-52800.dac-0.lp-2200",
    signals:["440 Hz","880 Hz","1320 Hz","1760 Hz"],switches:["","2倍音","3倍音","4倍音"],
    samples:voices[0],loop:true,design,note:"ラ 440 Hz ＋ 倍音"};
}



function ioFixtures():Example[] {
  const uart=[1,1,1,1];
  for (const c of hello) {
    for(let i=-1;i<=8;i++){
      const bit=i===-1?0:i===8?1:(c.charCodeAt(0)>>i)&1;
      uart.push(bit,bit,bit);
    }
  }
  const lcd:number[]=[];
  for(const c of [1,128,...Array.from(hello,c=>c.charCodeAt(0))]){
    for(const nibble of [c>>4,c&15]){
      const v=nibble<<2|Number(c!==1 && c!==128);
      lcd.push(v,v|2,v);
    }
  }
  const spi=[8,0];
  for (const [tx,rx] of [[0x48,0x4f],[0x69,0x4b]]){
    for(let i=7;i>=0;i--){
      const data=((tx>>i&1)<<1)|((rx>>i&1)<<2);
      spi.push(data,data|1,data);
    }
  }
  spi.push(8);
  const blink:number[]=[];
  for (const color of [0x22ff55,0]) {
    for(let i=23;i>=0;i--) blink.push(1,color>>i&1,0);
    blink.push(...Array(32).fill(0));
  }
  return [
    {id:"lcd",name:"文字 LCD　Hello, world!",io:"lcd.rs-L1.e-L2.d4-L3.d5-L4.d6-L5.d7-L6",signals:["RS","E","D4","D5","D6","D7"],samples:lcd},
    {id:"uart",name:"UART　Hello, world!",io:"uart.tx-L1.bit-3",signals:["TX"],samples:uart},
    {id:"spi",name:"SPI　Hi / OK",io:"spi.sck-L1.mosi-L2.miso-L3.cs-L4.mode-0.lsb-0",signals:["SCK","MOSI","MISO","CS"],samples:spi},
    {id:"neopixel", ...stripAnimation()},
    {id:"vga", ...vgaAnimation()},
    {id:"rgb565", ...gradient()},
    {id:"dvi", ...dviAnimation()},
    {id:"echo",name:"UART　オウム返し",io:"uart.tx-R1.rx-L1.bit-4",signals:["RX","TX"],samples:[],
      design:{width:8,height:1,luts:Array(8).fill(0x2222222200000000n)},note:"入力欄から送信"},
    {id:"blink",name:"NeoPixel　点滅",io:"ws2812b.din-L1.n-1.hi-2.low-32.hz-208",signals:["DIN"],samples:blink,
      design:repeat(blink),loop:true,note:"208 tick　1 秒周期"},
    ps2Lcd(),keyboardLcd(),mouseLcd(),ps2("ps2"),ps2("keyboard"),ps2("mouse"),scale(),harmonics(),
  ];
}

export function fixtures():Example[] {
  return [...logicFixtures(),...ioFixtures()];
}

export const categories = [
  {title:"論理回路", groups:logicGroups},
  {title:"I/O 機器", groups:[
    {title:"シリアル通信", ids:["uart","echo","spi"]},
    {title:"文字 LCD・PS/2", ids:["lcd","ps2lcd","keylcd","mouselcd","keyboard","mouse","ps2"]},
    {title:"LED・映像", ids:["blink","neopixel","vga","rgb565","dvi"]},
    {title:"音声", ids:["scale","harmonics"]},
  ]},
];

function circuitOf(sample: Example): Design {
  return sample.design ?? pattern(sample.samples, sample.signals.length);
}

export function openExample(id: string) {
  const sample:Example|undefined = logicFixtures().find(s=>s.id===id) ?? ioFixtures().find(s=>s.id===id);
  if (!sample) throw new Error("指定された作例が見つかりません");
  const {name, io, signals, samples, switches} = sample;
  const pins = sample.pins ?? (samples.length ? signals.map((_, i) => "oL" + (i + 1)) : ["iL1", "oR1"]);
  const labels = pins.map((pin, i) => "!" + pin + ":" + signals[i] +
    (switches?.[i] ? "!i" + pin.slice(1) + ":" + switches[i] : "")).join("");
  const ps2 = id==="keylcd" || id==="mouselcd" || id==="keyboard" || id==="mouse";
  const edge = id==="ps2lcd" ? "fext" : ps2 ? "f"+pins[0] : "r";
  const decode = id==="ps2lcd" ? ".t320" : ps2 ? ".t320~ps2,,,0,msb,"+pins.slice(0,2).join(",") : "";
  return {
    design: circuitOf(sample),
    delay: sample.delay,
    name: "example: " + name.replaceAll("　", " "),
    io,
    analyzer: "1."+(sample.window??128)+".1-1.0."+edge+"." + pins.join(".") + decode + labels,
  };
}

function exampleLink(sample:Example) {
  const {id, name, delay, note, samples} = sample;
  const {width,height} = circuitOf(sample);
  const link = document.createElement("a");
  link.href = location.pathname + (delay ? "?delay=" + delay : "") + "#example=" + id;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = name;
  link.appendChild(document.createElement("span")).textContent = width + " × " + height;
  link.appendChild(document.createElement("small")).textContent = note ?? samples.length + " tick";
  return link;
}

export function examples() {
  const dialog = document.querySelector<HTMLDialogElement>("#examples")!;
  const menu = dialog.querySelector("nav")!;
  const list = dialog.querySelector<HTMLElement>("#example-list")!;
  if (!menu.children.length) {
    const links = new Map(fixtures().map(sample=>[sample.id,exampleLink(sample)]));
    let selected: HTMLButtonElement | undefined;
    for (const category of categories) {
      const section = menu.appendChild(document.createElement("div"));
      section.appendChild(document.createElement("h3")).textContent = category.title;
      for (const group of category.groups) {
        const button = section.appendChild(document.createElement("button"));
        button.textContent = group.title;
        button.setAttribute("aria-controls",list.id);
        button.setAttribute("aria-pressed","false");
        button.onclick = () => {
          selected?.setAttribute("aria-pressed","false");
          selected = button;
          button.setAttribute("aria-pressed","true");
          list.replaceChildren();
          list.setAttribute("aria-label", group.title);
          if ("hint" in group && group.hint) list.appendChild(document.createElement("p")).textContent = group.hint;
          for (const id of group.ids) list.append(links.get(id)!);
          list.scrollTop = 0;
        };
        if (!selected) button.click();
      }
    }
  }
  dialog.showModal();
}
