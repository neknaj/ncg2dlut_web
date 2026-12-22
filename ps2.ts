import type {Ps2} from "./decoder/pkg/decoder.js";

// This surface owns events only while focused (keyboard) or pointed at
// (mouse). Never hook document-wide keyboard or pointer input.
export function ps2(view:HTMLElement, device:Ps2, mouse:boolean, period:number,
    drive:(clk:boolean,data:boolean)=>void) {
  const area=view.appendChild(document.createElement("div"));
  area.className="ps2-pad";
  area.tabIndex=0;
  area.setAttribute("aria-label",mouse ? "PS/2 マウス操作領域" : "PS/2 キーボード入力");
  const state=view.appendChild(document.createElement("small"));
  const prompt=mouse ? "ここでマウスを操作" : "ここを選択してキーを入力";
  area.textContent=prompt;
  let previous:{x:number;y:number}|undefined, buttons=0, message="", disposed=false;
  let pending=0;
  function draw() {
    pending=device.pending();
    const status=message+"　送信待ち "+pending+" B";
    if (state.textContent!==status) state.textContent=status;
  }
  function release() {
    if (disposed) return;
    device.release();
    previous=undefined;
    buttons=0;
    area.textContent=prompt;
    draw();
  }
  window.addEventListener("blur",release);
  area.onblur=release;
  if (mouse) {
    area.classList.add("mouse");
    const update=(e:PointerEvent)=>{
      if (disposed || !e.isPrimary) return;
      const x=Math.round(e.clientX), y=Math.round(e.clientY);
      const dx=previous ? x-previous.x : 0, dy=previous ? previous.y-y : 0;
      previous={x,y};
      buttons=e.buttons&7;
      if (!device.motion(dx,dy,buttons)) message="送信待ちが上限に達した";
      else message="ΔX "+dx+"　ΔY "+dy+"　"+(["左","右","中"].filter((_,i)=>buttons&(1<<i)).join("＋")||"解放");
      draw();
    };
    area.onpointerenter=e=>{previous={x:Math.round(e.clientX),y:Math.round(e.clientY)};};
    area.onpointerdown=e=>{
      if (!e.isPrimary) return;
      e.preventDefault();
      // Mouse buttons must not synthesize key-up events on another device.
      if (!document.activeElement?.matches(".ps2-pad:not(.mouse)")) area.focus({preventScroll:true});
      area.setPointerCapture(e.pointerId);
      update(e);
    };
    area.onpointermove=area.onpointerup=update;
    area.onpointercancel=area.onpointerleave=release;
    area.oncontextmenu=area.onauxclick=e=>e.preventDefault();
  } else {
    area.setAttribute("role","application");
    area.onfocus=()=>{area.textContent="入力中　Tab で終了";};
    function key(code:string, down:boolean) {
      const sent=device.key(code,down);
      message=sent ? code+(down?" 押下":" 解放") : device.pending()>=512 ? "送信待ちが上限に達した" : "未対応のキー";
      draw();
      return sent;
    }
    area.onkeydown=area.onkeyup=e=>{
      if (e.code==="Tab") return;
      e.stopPropagation();
      if (key(e.code,e.type==="keydown")) e.preventDefault();
    };
    const row=view.appendChild(document.createElement("div"));
    row.className="ps2-keys";
    for (const [label,code] of [["A","KeyA"],["Esc","Escape"],["Enter","Enter"],["空白","Space"],["←","ArrowLeft"],
                                ["↑","ArrowUp"],["↓","ArrowDown"],["→","ArrowRight"]]) {
      const b=row.appendChild(document.createElement("button"));
      b.textContent=label;
      b.onclick=()=>{if(key(code,true)) key(code,false);};
    }
  }
  return {
    draw, period:()=>period, sample(){},
    holdsInputs:()=>device.pending()===0,
    silence:release,
    drive(){
      if (!pending) return;
      if (!device.pending()) {pending=0;return;}
      const pair=device.drive();
      drive(!!(pair&1),!!(pair&2));
    },
    free(){
      disposed=true;
      window.removeEventListener("blur",release);
      area.onblur=null;
      device.free();
    }
  };
}
