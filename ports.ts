import type {Circuit, Side} from "./circuit.ts";

const sides = ["up","right","down","left"] as const;

export function connections(lut:bigint, dir:number) {
  const stride = 1<<dir;
  let input = false, output = false;
  for (let row=0;row<16;row++) {
    const bits = Number(lut & 15n);
    if (bits & stride) output = true;
    if (!(row & stride) && bits !== Number((lut >> BigInt(4*stride)) & 15n)) input = true;
    lut >>= 4n;
  }
  return {input,output};
}

export function describePort(circuit:Circuit, side:Side, index:number, button:HTMLButtonElement,
    aliases:Map<string,string>) {
  const x = side==="left" ? 1 : side==="right" ? circuit.width : index;
  const y = side==="up" ? 1 : side==="down" ? circuit.height : index;
  const dir = sides.indexOf(side);
  const {input,output} = connections(circuit.getLut(x,y),dir);
  const d = "URDL"[dir];
  const label = (type:string) => aliases.get(type+d+index) ?? aliases.get(type+x+"-"+y+d);
  const i = label("i"), o = label("o");
  button.classList.toggle("connected-in",input);
  button.classList.toggle("connected-out",output);
  button.replaceChildren();
  const add = (cls:string,text:string) => {
    const item = button.appendChild(document.createElement("span"));
    item.className = cls;
    item.textContent = text;
  };
  if (i) add("in-name",i);
  if (o) add("out-name",o);
  const icons = button.appendChild(document.createElement("span"));
  icons.className = "indicators";
  if (input) icons.appendChild(document.createElement("i"));
  if (output) icons.appendChild(document.createElement("b"));
  if (!i && !o) add("pin-number",String(index));
  button.dataset.description = side + " " + index + "　" +
    (i || (input ? "入力" : "入力未接続")) + " / " + (o || (output ? "出力" : "出力未接続"));
  button.setAttribute("aria-description",button.dataset.description);
}
