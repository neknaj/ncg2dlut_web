import {colorPin, models, rgb} from "./io-config.ts";

export function pinEditor() {
  const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>("#io-"+id)!;
  const config=get<HTMLDetailsElement>("config"), panel=get("panel"), kind=get<HTMLSelectElement>("kind");
  const fields=get("fields"), error=get("error");
  let target:HTMLInputElement|undefined;
  kind.replaceChildren(...Object.keys(models).map(k=>new Option(models[k].name,k)));
  function edit(key:string, values:Record<string,string>={}) {
    fields.replaceChildren();
    error.textContent="";
    target=undefined;
    kind.value=key;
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
      input.placeholder=model.drives?.includes(k)?"入力":"出力";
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
    target.dispatchEvent(new Event("change",{bubbles:true}));
    target.blur();
    swallow=pin;
  }
  let swallow:HTMLButtonElement|undefined;
  const board=document.querySelector<HTMLElement>(".board")!;
  board.addEventListener("pointerdown",assign,true);
  kind.onchange=()=>edit(kind.value);
  return {
    edit,
    kind,
    intercept(pin:HTMLButtonElement){
      const blocked=swallow===pin;
      swallow=undefined;return blocked;
    },
    dispose(){board.removeEventListener("pointerdown",assign,true);}
  };
}
