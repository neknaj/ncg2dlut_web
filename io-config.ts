import type {Port} from "./ports.ts";
import {timebase, type Timebase} from "./timebase.ts";

type Model = {name:string; pins:string[]; drives?:string[]; options:Record<string,[string,number,number,number]>; hint:string};
export const rgb = ["r","g","b"] as const;
export const colorPin = (channel:string, bit:number) => bit ? channel+bit : channel;
export const models:Record<string,Model> = {
  spk:{name:"SPK スピーカー",pins:["d0","d1?","d2?","d3?","d4?","d5?","d6?","d7?"],
    options:{dac:["方式",0,0,1],lp:["LPF (Hz)",0,0,20000]},
    hint:"D0 から順に指定する。等抵抗は HIGH の本数、R–2R は D0 を最下位とする2進値に比例する。LPF は 0 で無効。再生中は音声に合わせて実行速度を制限する。"},
  uart:{name:"UART 端末",pins:["tx","rx?"],drives:["rx"],options:{bit:["tick/bit",4,1,1000000]},hint:"8N1。回路の TX から受信し、RX に送信する。RX は接続中に端末が駆動する。"},
  spi:{name:"SPI モニター",pins:["sck","mosi","miso?","cs?"],options:{mode:["モード",0,0,3],lsb:["LSB first",0,0,1]},hint:"8 bit。CS は負論理。LSB first は 1 で有効。"},
  ws2812b:{name:"WS2812B / NeoPixel",pins:["din"],options:{n:["LED 数",8,1,1024],hi:["1 の閾値",2,1,100000],low:["リセット",32,1,1000000]},hint:"GRB、MSB first。HIGH の長さで 0 と 1 を判定し、連続 LOW で色を確定する。単位は tick。"},
  lcd:{name:"文字 LCD 16×2",pins:["rs","e","d4","d5","d6","d7"],options:{},hint:"HD44780 互換の 4 bit 書き込み。E の立ち下がりで上位、下位の順に受信する。"},
  vga:{name:"VGA / RGB",pins:["pclk","hs","vs","de"],options:{dac:["抵抗",1,0,1]},
    hint:"PCLK の立ち上がりで読む。HS・VS は負論理、DE は正論理。画面サイズは自動検出。等抵抗は HIGH の本数、R–2R は各色の 0 番を最下位ビットとする。"},
  dvi:{name:"DVI / TMDS",pins:["b","g","r"],options:{},hint:"3 レーン、各 1 bit/tick、LSB first。制御シンボルから同期と画面サイズを検出する。HS・VS は負論理。"},
  ps2key:{name:"PS/2 キーボード",pins:["clk","data"],drives:["clk","data"],options:{bit:["tick/bit",8,4,1000000]},
    hint:"入力欄にフォーカスがある間、キーの押下と解放をスキャンコードセット 2 で送信する。"},
  ps2mouse:{name:"PS/2 マウス",pins:["clk","data"],drives:["clk","data"],options:{bit:["tick/bit",8,4,1000000]},
    hint:"操作領域内の移動量と左右・中央ボタンを 3 バイト単位で送信する。"},
};

export type Connection = {
  kind: string; title: string; values: Record<string,string>; key: string;
  opts: Record<string,number>; pins: (Port|undefined)[]; outputs: (Port|undefined)[];
  drivers: Map<Port,string>; summary: string;
};

export function connection(kind:string, raw:Record<string,string>, lookup:Map<string,Port>):Connection {
  if (!Object.hasOwn(models,kind)) throw new Error("未対応の機器");
  const model=models[kind], names=[...model.pins], parts=[kind];
  const opts:Record<string,number>={}, values:Record<string,string>={};
  if (kind==="vga") for (const k of rgb) {
    let n=8;
    while (n>1 && !raw[colorPin(k,n-1)]) n--;
    opts[k]=n;
    for (let bit=0;bit<n;bit++) names.push(colorPin(k,bit));
  }
  const drivers=new Map<Port,string>(), summary:string[]=[];
  const pins=names.map(name=>{
    const k=name.replace("?",""), id=raw[k]?.trim().toUpperCase(), label=k.toUpperCase();
    if (!id && name.endsWith("?")) return;
    const pin=lookup.get(id);
    if (!pin) throw new Error(label+" のピンを盤面内で指定してください");
    if (model.drives?.includes(k)) {
      if (drivers.has(pin)) throw new Error("CLK と DATA には別の入力ピンを指定してください");
      drivers.set(pin,model.name+"の "+label);
    }
    values[k]=id;
    parts.push(k+"-"+id);
    summary.push(label+" "+id);
    return pin;
  });
  for (const [k,[label,def,min,max]] of Object.entries(model.options)) {
    const n=raw[k]===undefined ? def : raw[k].trim()==="" ? NaN : Number(raw[k]);
    if (!Number.isInteger(n)||n<min||n>max) throw new Error(label+" は "+min+"〜"+max);
    opts[k]=n;
    values[k]=String(n);
    parts.push(k+"-"+n);
  }
  if (kind==="spk" && pins.some((pin,i)=>pin && pins.slice(0,i).includes(undefined))) {
    throw new Error("D0 から順にピンを指定してください");
  }
  const title=model.name+(kind==="vga"?rgb.map(k=>opts[k]).join(""):"");
  // Pin roles are directional. UART TX and RX can share a physical port.
  const {drives}=model;
  const outputs=drives ? pins.filter((_,i)=>!drives.includes(names[i].replace("?",""))) : pins;
  return {kind,title,opts,values,key:parts.join("."),pins,outputs,drivers,summary:summary.join("　")};
}

// All readers sample the same circuit state. Only drivers contend for a pin.
export function checkConnections(items:Connection[], clock?:Timebase) {
  const owners=new Map<Port,string>();
  for (const item of items) {
    if (item.kind==="spk" && !clock) throw new Error("SPK の使用には回路の時間基準を設定してください");
    for (const [pin,name] of item.drivers) {
      const owner=owners.get(pin);
      if (owner) throw new Error(pin.side[0].toUpperCase()+pin.index+" の入力は "+owner+" が制御中です");
      owners.set(pin,name);
    }
  }
}

// A single timebase applies to the entire list. Accept legacy single-device
// links, including clock fields interspersed with pin and decoder options.
export function readIO(text:string, lookup:Map<string,Port>) {
  const items:Connection[]=[];
  let clock:Timebase|undefined, sync:boolean|undefined;
  for (const entry of text.split("~")) {
    const [kind,...fields]=entry.split(".");
    const values:Record<string,string>={};
    for (const field of fields) {
      const part=/^([a-z][a-z0-9]*)-([A-Za-z0-9_]+)$/.exec(field);
      if (!part) throw new Error("I/O 設定の形式が不正です");
      const [,key,value]=part;
      if (["hz","ns","us","ms"].includes(key)) {
        const next=timebase(Number(value.replace("_",".")),key);
        if (clock && clock.hz!==next.hz) throw new Error("時間基準が競合しています。回路全体で 1 つの値を指定してください");
        clock??=next;
      } else if (key==="sync") {
        if (!/^[01]$/.test(value) || sync!==undefined && sync!==(value==="1"))
          throw new Error("速度の自動調整の設定が不正です");
        sync=value==="1";
      } else {
        if (Object.hasOwn(values,key)) throw new Error("I/O の端子または設定が重複しています");
        values[key]=value;
      }
    }
    if (kind!=="clock") items.push(connection(kind,values,lookup));
  }
  checkConnections(items,clock);
  return {items,clock,sync:sync??true};
}

export function writeIO(items:Connection[], clock?:Timebase, sync=true) {
  const parts=items.map(item=>item.key);
  if (clock) {
    const base=clock.key+(sync ? "" : ".sync-0");
    if (parts.length===1) return parts[0]+"."+base;
    parts.unshift("clock."+base);
  }
  return parts.join("~");
}
