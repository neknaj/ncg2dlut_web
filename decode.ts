import type {Samples} from "./analyzer.ts";

type Engine = typeof import("./decoder/pkg/decoder.js");
type Line = {key:string; label:string; samples:Samples; decoded?:number};
export type Ps2Pair = {clk:string; data:string};
const roles = {
  auto: [], clock: ["信号"], uart: ["RX / TX"], i2c: ["SCL","SDA"],
  spi: ["SCK","MOSI","MISO","CS"], ps2: ["CLK","DATA"], off: [],
};
type Mode = keyof typeof roles;
const hint = {
  auto: "上から8信号を対象に周期と通信の候補を表示する。通信の詳細は方式を選んで信号線を指定する。",
  clock: "直近の完全な HIGH と LOW の長さを tick で表示する。時間基準を指定すると Hz も表示する。",
  uart: "アイドル HIGH、8N1、LSB first。ビット幅を省略すると最短のパルス幅から推定する。",
  i2c: "START から 7 bit アドレス、R/W、データと ACK を読む。",
  spi: "CS は LOW で選択。CS 省略時は記録の先頭から 8 bit ごとに区切る。片方向の観測には MOSI を使う。",
  ps2: "CLK の立ち下がりで DATA を読む。先頭の 0、下位から 8 bit、奇数パリティ、末尾の 1 が 1 フレーム。",
  off: "",
};
const hex = (n:number) => "0x" + n.toString(16).toUpperCase().padStart(2,"0");
const bytes = (data:Uint8Array | Uint16Array) => Array.from(data,hex).join(" ");
const number = (v:number) => String(+v.toPrecision(6));

function transaction(data:Int16Array) {
  let address = false;
  return Array.from(data,v => {
    if (v === -1) { address = true; return "START"; }
    if (v === -2) return "STOP";
    const value = address ? hex(v >> 2) + (v & 2 ? " R" : " W") : hex(v >> 1);
    address = false;
    return value + (v & 1 ? " NACK" : " ACK");
  }).join(" ");
}

let init: Promise<Engine> | undefined;
export function loadDecoder() {
  return init ??= import("./decoder/pkg/decoder.js").then(async api => {
    await api.default();
    return api;
  });
}

export function setupDecoder(saved:string | undefined, changed:()=>void) {
  const get = <T extends HTMLElement = HTMLElement>(id:string) => document.querySelector<T>("#decode-" + id)!;
  const select = get<HTMLSelectElement>("mode"), phase = get<HTMLSelectElement>("phase");
  const order = get<HTMLSelectElement>("order"), hz = get<HTMLInputElement>("hz"), bit = get<HTMLInputElement>("bit");
  const panel = get("options"), output = get("result");
  const [kind, rate, period, mode, endian, ...keys] = (saved?.slice(0,150) ?? "").split(",");
  select.value = Object.hasOwn(roles,kind) ? kind : "auto";
  phase.value = /^[0-3]$/.test(mode) ? mode : "0";
  order.value = endian === "lsb" ? "lsb" : "msb";
  hz.readOnly=false;
  hz.title="";
  get("shared").hidden=true;
  hz.value = +rate > 0 && Number.isFinite(+rate) ? rate : "";
  bit.value = /^([1-9]|[1-4]\d|5[01])$/.test(period) ? period : "";
  let lines:Line[] = [], inputs:HTMLSelectElement[] = [];
  const ps2 = new Map<string,Ps2Pair>();
  let api:Engine | undefined, disposed = false, timer:number | undefined;
  let next = 0;
  const current = () => select.value as Mode;
  const mapping = () => inputs.map(i=>i.value);
  function show(text:string) {
    if (output.textContent !== text) output.textContent = text;
  }

  function configure(values:string[]) {
    const type = current();
    get("open").hidden = type === "off";
    get("title").textContent = "デコード　" + select.selectedOptions[0].text;
    get("hint").textContent = hint[type];
    get("bits").hidden = type !== "uart";
    get("spi").hidden = type !== "spi";
    get("timebase").hidden = type === "spi" || type === "i2c" || type === "ps2";
    const form = get("lines");
    form.replaceChildren();
    inputs = roles[type].map((role,i) => {
      const label = form.appendChild(document.createElement("label"));
      label.textContent = role;
      const field = label.appendChild(document.createElement("select"));
      const optional = type === "spi" && i >= 2;
      field.add(new Option(optional ? "なし" : "選択", ""));
      for (const line of lines) field.add(new Option(line.label,line.key));
      field.value = values[i] ?? (optional ? "" : lines[i]?.key ?? "");
      if (field.selectedIndex < 0) field.value = "";
      return field;
    });
  }

  function analyze(engine:Engine) {
    const type = current(), auto = type === "auto";
    const ids = mapping();
    if (!auto && ids.slice(0,2).some(id=>!id)) return "設定で信号を選択";
    const used = ids.filter(Boolean);
    if (new Set(used).size !== used.length) return "各端子に別の信号を選択";
    const channels = auto ? lines.slice(0,8) : used.map(id=>lines.find(line=>line.key===id)!);
    const data = channels.map(({samples})=>samples.snapshot());
    const common = Math.min(...data.map(s=>s.length));
    if (!data.length || common < 2) return "波形待ち";
    const aligned = data.map(s=>s.subarray(s.length-common));
    const names = channels.map(l=>l.label);
    // Two independent senders can have bit-identical clock traces.
    // For automatic detection, keep known CLK/DATA pairs together.
    const wired = channels.map(l=>auto ? ps2.get(l.key) : undefined);
    const tickHz = hz.valueAsNumber;
    const frequency = (len:number) => tickHz > 0 ? number(tickHz/len)+" Hz" : number(1/len)+" 周期/tick";
    const results:string[] = [], serial = new Map<number,string>();
    for (const [i,s] of data.entries()) {
      const prefix = auto ? names[i]+" " : "";
      if (auto || type==="clock") {
        const [on,off] = engine.clock(s,auto);
        if (on) {
          results.push(prefix+"Clock "+frequency(on+off)+"  ON "+on+" / OFF "+off+" tick");
          continue;
        }
      }
      if (wired[i]) continue;
      if (auto || type==="uart") {
        const packet = engine.uart(s,auto ? 0 : bit.valueAsNumber || 0,auto);
        if (!packet.length) continue;
        const text = Array.from(packet.slice(1),v=>v>=32 && v<127 ? String.fromCharCode(v) : "·").join("");
        const baud = tickHz>0 ? " "+number(tickHz/packet[0])+" baud" : "";
        serial.set(i,prefix+"UART "+packet[0]+" tick/bit"+baud+"  "+bytes(packet.slice(1))+"  "+text);
      }
    }
    if (type==="spi") {
      const cs = ids[3] ? aligned.at(-1)! : new Uint8Array();
      for (const i of ids[2] ? [1,2] : [1]) {
        const packet = engine.spi(aligned[0],aligned[i],cs,+phase.value,order.value==="lsb",false);
        if (packet.length) results.push(roles.spi[i]+" "+bytes(packet));
      }
    }
    if (auto || type==="i2c") {
      for (const [i,clk] of aligned.entries()) for (const [j,line] of aligned.entries()) {
        if (i===j || (!auto && i!==0) || wired[i] || wired[j]) continue;
        const msg = engine.i2c(clk,line,auto);
        if (msg.length) {
          serial.delete(i);
          serial.delete(j);
          results.unshift((auto ? "I²C SCL "+names[i]+" SDA "+names[j]+"  " : "")+transaction(msg));
        }
      }
    }
    if (auto || type==="ps2") {
      for (const [i,clk] of aligned.entries()) for (const [j,line] of aligned.entries()) {
        if (i===j || (!auto && i!==0)) continue;
        const known=wired[i] ?? wired[j];
        if (known && (known.clk!==channels[i].key || known.data!==channels[j].key)) continue;
        const frames=engine.ps2_frames(clk,line,auto);
        if (!frames.length) continue;
        serial.delete(i);
        serial.delete(j);
        const body=Array.from(frames,f=>hex(f&255)+(f&256?"(パリティエラー)":""));
        results.unshift("PS/2 "+(auto ? "("+names[i]+" / "+names[j]+")  " : "")+body.join(" "));
      }
    }
    if (auto && aligned.length>=3) {
      // Auto SPI requires a complete active-low CS frame. Direction and
      // bit order require user knowledge, so show each data line separately.
      for (const [k,cs] of aligned.entries()) {
        if (wired[k] || !engine.chip_select(cs)) continue;
        for (const [i,clk] of aligned.entries()) for (const [j,line] of aligned.entries()) {
          if (wired[i] || wired[j] || i===k || i===j || j===k || !line.includes(1) || !line.includes(0)) continue;
          for (let m=0;m<4;m++) {
            const packet = engine.spi(clk,line,cs,m,false,true);
            if (packet.length) {
              serial.delete(i);
              serial.delete(j);
              serial.delete(k);
              results.unshift("SPI "+m+" MSB  SCK "+names[i]+" DATA "+names[j]+" CS "+names[k]+"  "+bytes(packet));
            }
          }
        }
      }
    }
    results.push(...serial.values());
    if (!results.length) return auto ? "候補なし" : "波形待ち";
    return (auto ? "候補　" : "") + results.join("　│　");
  }

  function refresh() {
    window.clearTimeout(timer);
    timer = undefined;
    if (disposed) return;
    next = performance.now()+150;
    if (current()==="off") return show("");
    if (!api) return show("読込中");
    for (const line of lines) line.decoded = line.samples.revision;
    show(analyze(api));
  }
  select.onchange = () => {
    configure([]);
    refresh();
    if (inputs.length) panel.showPopover();
    changed();
  };
  panel.onchange = () => {
    if (!hz.readOnly && !hz.validity.valid) hz.value = "";
    if (!bit.validity.valid) bit.value = "";
    refresh();
    changed();
  };
  void loadDecoder().then(engine=>{api=engine;refresh();},()=>{
    if (!disposed) show("デコーダー読込失敗");
  });

  return {
    setPs2(pairs:Ps2Pair[]) {
      if (!ps2.size && !pairs.length) return;
      ps2.clear();
      for (const pair of pairs) {
        ps2.set(pair.clk,pair);
        ps2.set(pair.data,pair);
      }
      refresh();
    },
    sharedClock(value:number|undefined) {
      if (value===undefined && !hz.readOnly) return;
      hz.readOnly=value!==undefined;
      hz.value=String(value??"");
      hz.title=hz.readOnly ? "I/O の回路共通の時間基準を使用中" : "";
      get("shared").hidden=!hz.readOnly;
      refresh();
    },
    setLines(values:Line[]) {
      const selected = lines.length ? mapping() : keys;
      lines = values;
      configure(selected);
      refresh();
    },
    update(tick:number, frozen:boolean) {
      if (current()==="off" || lines.every(line=>line.decoded === line.samples.revision)) return;
      const wait = next-performance.now();
      if (frozen || tick<=1 || wait<=0) refresh();
      else if (timer===undefined) timer = window.setTimeout(refresh,wait);
    },
    settings() {
      const independent=hz.readOnly ? "" : hz.value;
      if (current()==="auto" && !independent) return "";
      return "~"+[current(),independent,bit.value,phase.value,order.value,...mapping()].join(",");
    },
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
      panel.hidePopover();
    },
  };
}
