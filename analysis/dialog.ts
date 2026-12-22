import type {Circuit} from "../circuit.ts";
import {formatBinary} from "../editor.ts";
import {portLabels,type Port} from "../ports.ts";
import {activePins,columns,snapshot,type Reply,type Result} from "./board.ts";

const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>("#analysis-"+id)!;
const status=get("status"), results=get("results");
const pages=get<HTMLFormElement>("pages"), prefix=get<HTMLInputElement>("prefix");
const prev=get<HTMLButtonElement>("prev"), next=get<HTMLButtonElement>("next");
const table=get<HTMLTableElement>("table"), controls=get("columns");
const names={up:"上",right:"右",down:"下",left:"左"};
const group=16;

function element<K extends keyof HTMLElementTagNameMap>(tag:K, text:string, cls="") {
  const el=document.createElement(tag);
  el.textContent=text;
  if (cls) el.className=cls;
  return el;
}

type Pins=ReturnType<typeof activePins>;
type Caption=(pin:number, type:keyof Pins)=>HTMLTableCellElement;

function summary(result:Result,width:number,pins:Pins) {
  const {feedback,affectsOutput,delays}=result;
  const header=element("div","","analysis-bar");
  header.append(element("strong",affectsOutput ? "帰還あり" :
    !pins.outputs.length ? "外部出力なし" :
    feedback===undefined ? "組み合わせ回路" : "外部出力は組み合わせ回路と等価"));
  if (delays.length) {
    const max=delays.reduce((a,b)=>Math.max(a,b));
    header.append(element("strong","最大遅延 "+max+" tick","analysis-delay"));
  }
  header.append(element("span","入力 "+pins.inputs.length+"　出力 "+pins.outputs.length));
  status.replaceChildren(header);
  if (feedback!==undefined) {
    const cell=feedback>>2;
    const where="("+(cell%width+1)+", "+(Math.floor(cell/width)+1)+") の"+"上右下左"[feedback%4]+"出力";
    status.append(element("p",affectsOutput
      ? where+"を通る帰還経路が外部出力に接続されている。"
      : where+"を通る帰還経路は外部出力から独立している。"));
  }
  if (!pins.outputs.length)
    status.append(element("p","盤面の外周に向けて出力するセルを配置すると、遅延と真理値表を確認できる。"));
  else if (!affectsOutput)
    status.append(element("p","遅延は、入力を固定してから出力が確定するまでの上限を示す。"));
}

function showTable(pins:Pins,caption:Caption,delays:Uint32Array,initial:string,
    request:(inputs:Uint16Array)=>void,signal:AbortSignal) {
  const count=pins.inputs.length;
  const fixed=Math.max(0,count-4);
  const offsets={inputs:0,outputs:0};
  // Keep all varying bits visible when paging through wide buses.
  const sizes={inputs:fixed,outputs:pins.outputs.length};
  const step={inputs:group-4,outputs:group};
  let bits=initial.slice(0,fixed);
  let inputs:Uint16Array, outputs:Uint16Array;
  const rows=2**Math.min(4,count);
  const submit=pages.querySelector<HTMLButtonElement>("button:not([type])")!;
  let pending=false;

  function draw() {
    const head=document.createElement("thead"),body=document.createElement("tbody");
    const groups=head.insertRow(),labels=head.insertRow();
    const lines=Array.from({length:rows},(_,k)=>{
      const row=body.insertRow();
      if (initial===bits+k.toString(2).padStart(count-fixed,"0") && count) {
        row.className="analysis-current";
        row.title="解析開始時の入力";
        row.setAttribute("aria-current","true");
      }
      return row;
    });
    for (const type of ["inputs","outputs"] as const) {
      const values=type==="inputs" ? inputs : outputs;
      const from=offsets[type],end=Math.min(from+step[type],sizes[type]);
      const visible=Array.from({length:end-from},(_,i)=>i+from);
      if (type==="inputs") for (let i=fixed;i<count;i++) visible.push(i);
      if (!visible.length) continue;
      const title=element("th",type==="inputs" ? "入力" : "出力",type);
      title.colSpan=visible.length;
      title.scope="colgroup";
      groups.append(title);
      for (const i of visible) {
        const th=caption(pins[type][i],type);
        th.scope="col";
        if (type==="outputs") th.append(element("small",delays[i]+" tick","analysis-delay"));
        labels.append(th);
        for (let k=0;k<rows;k++) {
          const high=!!(values[i]&(1<<k));
          lines[k].append(element("td",high?"1":"0",type+(high?" high":"")));
        }
      }
    }
    table.replaceChildren(head,body);
    table.removeAttribute("aria-busy");
    results.hidden=false;
  }

  // Limit the DOM even if every pin of an 8192 x 8192 board is in use.
  controls.replaceChildren();
  for (const type of ["inputs","outputs"] as const) {
    const size=sizes[type],limit=step[type];
    if (size<=limit) continue;
    const name=type==="inputs"?"固定入力":"出力";
    const range=element("span","");
    const previous=element("button","‹"),following=element("button","›");
    function move(by:number) {
      const pos=offsets[type]+=by;
      range.textContent=name+" "+(pos+1)+"–"+Math.min(pos+limit,size)+" / "+size;
      previous.disabled=!pos;
      following.disabled=pos+limit>=size;
      if (outputs && !pending) draw();
    }
    previous.setAttribute("aria-label","前の"+name+"端子");
    following.setAttribute("aria-label","次の"+name+"端子");
    previous.addEventListener("click",()=>move(-limit),{signal});
    following.addEventListener("click",()=>move(limit),{signal});
    controls.append(previous,range,following);
    move(0);
  }
  pages.hidden=!fixed;
  if (fixed) {
    get("fixed").textContent="先頭 "+fixed+" bit";
    prefix.pattern="[01]{"+fixed+"}";
    prefix.maxLength=fixed;
    prefix.title="左から "+fixed+" 個の入力を 0 または 1 で指定";
    prefix.style.width=Math.min(24,fixed+3)+"ch";
    pages.addEventListener("submit",e=>{
      e.preventDefault();
      change(prefix.value);
    },{signal});
    const shift=(by:bigint)=>change((BigInt("0b"+bits)+by).toString(2).padStart(fixed,"0"));
    prev.addEventListener("click",()=>shift(-1n),{signal});
    next.addEventListener("click",()=>shift(1n),{signal});
  }
  function change(value:string) {
    if (pending) return;
    pending=submit.disabled=prefix.readOnly=true;
    bits=prefix.value=value;
    inputs=columns(count,bits);
    table.setAttribute("aria-busy","true");
    prev.disabled=next.disabled=true;
    request(inputs);
  }
  change(bits);
  return (values:Uint16Array)=>{
    outputs=values;
    pending=submit.disabled=prefix.readOnly=false;
    prev.disabled=!bits.includes("1");
    next.disabled=!bits.includes("0");
    draw();
  };
}

export async function analyze(circuit:Circuit,ports:Port[],labels:ReadonlyMap<string,string>,signal:AbortSignal) {
  const pins=activePins(circuit,ports);
  const initial=pins.inputs.map(k=>Number(ports[k].high)).join("");
  const caption:Caption=(pin,type)=>{
    const port=ports[pin];
    const position=names[port.side]+port.index;
    const aliases=portLabels(circuit,port,labels);
    const name=type==="inputs" ? aliases.input : aliases.output;
    const th=element("th",name || position,type);
    if (name) th.append(element("small",position));
    return th;
  };
  const layout=await snapshot(circuit,ports,pins,signal);
  if (signal.aborted) return;
  const worker=new Worker(new URL("./worker.ts",import.meta.url),{type:"module"});
  signal.addEventListener("abort",()=>{
    worker.terminate();
    table.replaceChildren();
    controls.replaceChildren();
  },{once:true});
  const fail=(reason:string)=>{
    status.textContent="解析に失敗した。"+reason;
    results.hidden=true;
    worker.terminate();
  };
  let update:(values:Uint16Array)=>void;
  worker.onmessage=({data}:MessageEvent<Reply>)=>{
    if (signal.aborted) return;
    if (data instanceof Uint16Array) {
      update(data);
      if (pins.inputs.length<=4) worker.terminate();
      return;
    }
    if ("error" in data) return fail(data.error);
    summary(data,circuit.width,pins);
    if (!data.delays.length) return worker.terminate();
    const cell=get<HTMLDetailsElement>("cell"),lut=get<HTMLInputElement>("lut");
    cell.open=false;
    cell.hidden=data.lut===undefined;
    lut.value=data.lut===undefined?"":formatBinary(data.lut,64);
    lut.onclick=()=>lut.select();
    update=showTable(pins,caption,data.delays,initial,values=>worker.postMessage(values),signal);
  };
  worker.onerror=e=>{e.preventDefault();fail(e.message);};
  worker.onmessageerror=()=>fail("解析結果の転送に失敗した。");
  worker.postMessage(layout,[layout.luts.buffer,layout.indices.buffer,layout.inputs.buffer,layout.outputs.buffer]);
}
