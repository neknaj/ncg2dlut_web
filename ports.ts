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

export function portCell(circuit:Circuit, side:Side, index:number) {
  const x = side==="left" ? 1 : side==="right" ? circuit.width : index;
  const y = side==="up" ? 1 : side==="down" ? circuit.height : index;
  const dir = sides.indexOf(side);
  return {x,y,dir};
}

export function portConnections(circuit:Circuit, side:Side, index:number) {
  const {x,y,dir} = portCell(circuit,side,index);
  return connections(circuit.getLut(x,y),dir);
}

// Port order matches the board: top, alternating left/right, bottom.
// A single cell can own up to four pins on a one-cell-wide board.
export function boundaryPins(width:number, height:number, cell:number) {
  const x=cell%width, y=Math.floor(cell/width), pins:number[]=[];
  if (!y) pins.push(x);
  if (!x) pins.push(width+2*y);
  if (x===width-1) pins.push(width+2*y+1);
  if (y===height-1) pins.push(width+2*height+x);
  return pins;
}

// Slots are sorted in board order, with the input preceding the output.
// Only bulk edits or missed revisions require rebuilding the entire list.
export function connectedSignals(circuit:Circuit, ports:readonly Pick<Port,"side"|"index">[]) {
  let revision=-1;
  let slots:number[]=[];
  function update(pin:number) {
    const port=ports[pin];
    const {input,output}=portConnections(circuit,port.side,port.index);
    const slot=pin*2;
    let lo=0, hi=slots.length;
    while (lo<hi) {
      const mid=(lo+hi)>>1;
      if (slots[mid]<slot) lo=mid+1;
      else hi=mid;
    }
    const hadInput=slots[lo]===slot;
    const hadOutput=slots[lo+Number(hadInput)]===slot+1;
    if (input===hadInput && output===hadOutput) return false;
    const added:number[]=[];
    if (input) added.push(slot);
    if (output) added.push(slot+1);
    slots.splice(lo,Number(hadInput)+Number(hadOutput),...added);
    return true;
  }
  return {
    get slots():readonly number[] { return slots; },
    sync() {
      if (revision===circuit.layoutRevision) return false;
      const edit=revision+1===circuit.layoutRevision ? circuit.editedCell : undefined;
      revision=circuit.layoutRevision;
      if (edit!==undefined) {
        let changed=false;
        for (const pin of boundaryPins(circuit.width,circuit.height,edit)) {
          if (update(pin)) changed=true;
        }
        return changed;
      }
      const next:number[]=[];
      function append(pin:number) {
        const port=ports[pin];
        const {input,output}=portConnections(circuit,port.side,port.index);
        if (input) next.push(2*pin);
        if (output) next.push(2*pin+1);
      }
      const sites=circuit.occupiedSites;
      if (sites && sites.size<ports.length/4) {
        for (const cell of sites) for (const pin of boundaryPins(circuit.width,circuit.height,cell)) append(pin);
        next.sort((a,b)=>a-b);
      } else for (let i=0;i<ports.length;i++) append(i);
      if (next.length===slots.length && next.every((s,i)=>s===slots[i])) return false;
      slots=next;
      return true;
    },
  };
}

export function portLabels(circuit:Circuit, port:Port, aliases:ReadonlyMap<string,string>) {
  const {x,y,dir} = portCell(circuit,port.side,port.index);
  const d = "URDL"[dir];
  const label = (type:string) => aliases.get(type+d+port.index) ?? aliases.get(type+x+"-"+y+d);
  return {input:label("i"),output:label("o")};
}

export function describePort(circuit:Circuit, port:Port, aliases:Map<string,string>, watched:boolean) {
  const {side,index,button,high,driven} = port;
  if (!button) return;
  const {input:used,output} = portConnections(circuit,side,index);
  const {input:i,output:o} = portLabels(circuit,port,aliases);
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
