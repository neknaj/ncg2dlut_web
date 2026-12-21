import type {Circuit, Side} from "./circuit.ts";

export type Port = {
  button?: HTMLButtonElement;
  side: Side;
  index: number;
  high: boolean;
  toggle(): void;
  output(): number;
  driven?: string;
};

const sides = ["up","right","down","left"] as const;
// Keep just the LUT rows where this input is LOW. The matching HIGH
// rows are one stride above them, with four bits per truth-table row.
const lowRows = [0x0f0f0f0f0f0f0f0fn,0x00ff00ff00ff00ffn,0x0000ffff0000ffffn,0x00000000ffffffffn];
const outputBits = [1n,2n,4n,8n].map(bit => 0x1111111111111111n*bit);
const shifts = [4n,8n,16n,32n];

export function connections(lut:bigint, dir:number) {
  if (!lut) return {input:false,output:false};
  return {
    input: ((lut ^ (lut >> shifts[dir])) & lowRows[dir]) !== 0n,
    output: (lut & outputBits[dir]) !== 0n,
  };
}

function portCell(circuit:Circuit, side:Side, index:number) {
  const x = side==="left" ? 1 : side==="right" ? circuit.width : index;
  const y = side==="up" ? 1 : side==="down" ? circuit.height : index;
  const dir = sides.indexOf(side);
  return {x,y,dir};
}

export function portConnections(circuit:Circuit, side:Side, index:number) {
  const {x,y,dir} = portCell(circuit,side,index);
  return connections(circuit.getLut(x,y),dir);
}

export function describePort(circuit:Circuit, port:Port, aliases:Map<string,string>, watched:boolean) {
  const {side,index,button,high,driven} = port;
  if (!button) return;
  const {x,y,dir} = portCell(circuit,side,index);
  const {input:used,output} = connections(circuit.getLut(x,y),dir);
  const d = "URDL"[dir];
  const label = (type:string) => aliases.get(type+d+index) ?? aliases.get(type+x+"-"+y+d);
  const i = label("i"), o = label("o");
  // A HIGH input must stay reachable even after its consumer is edited away.
  const input = used || !!i || watched || high || !!driven;
  button.tabIndex = input ? 0 : -1;
  button.classList.toggle("driven",!!driven);
  button.classList.toggle("connected-in",input);
  button.classList.toggle("connected-out",output);
  button.dataset.side = side;
  button.classList.toggle("long-index",index>=100);
  button.replaceChildren();
  const add = (parent:HTMLElement, cls:string,text="") => {
    const item = parent.appendChild(document.createElement("span"));
    item.className = cls;
    item.textContent = text;
    return item;
  };
  add(button,"pin-number",String(index));
  if (input || output || i || o) {
    const face = add(button,"pin-face");
    if (i || o) {
      const labels = add(face,"pin-names");
      if (i) add(labels,"in-name",i);
      if (o) add(labels,"out-name",o);
    }
    if (input || output) {
      const icons = add(face,"indicators");
      if (input) icons.appendChild(document.createElement("i"));
      if (output) icons.appendChild(document.createElement("b"));
    }
  }
  button.dataset.description = side + " " + index + "　" +
    (i || (used ? "入力" : "入力未接続")) + " / " + (o || (output ? "出力" : "出力未接続")) +
    (driven ? "　"+driven+" が入力を制御中。押すと接続設定の案内を表示。" : "");
  button.setAttribute("aria-description",button.dataset.description);
}
