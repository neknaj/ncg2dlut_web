import {lessons} from "./lessons.ts";

const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.querySelector<T>("#"+id)!;
const button=(id:string)=>get<HTMLButtonElement>("lesson-"+id);
const dialog=get<HTMLDialogElement>("tutorial");

export function contents() {
  const list=get("lesson-list");
  if (!list.children.length) lessons.forEach(({name,steps},i)=>{
    const link=list.appendChild(document.createElement("a"));
    link.href=location.pathname+"?tutorial="+(i+1);
    link.target="_blank";
    link.rel="noopener";
    link.textContent="第"+(i+1)+"回　"+name;
    link.appendChild(document.createElement("small")).textContent=steps.length+"ステップ　↗";
  });
  dialog.showModal();
}

export function practice(query:string) {
  const [number,start]=query.split(".").map(Number);
  const lesson=lessons[number-1];
  if (!lesson) throw new Error("指定された回が見つかりません");
  const bar=get("lesson"), title="第"+number+"回　"+lesson.name;
  const prev=button("prev"),next=button("next"),message=get("lesson-text");
  const stack=get<HTMLDialogElement>("history");
  const marker=document.head.appendChild(document.createElement("style"));
  const stop=new AbortController();
  let index=Number.isInteger(start) && lesson.steps[start-1] ? start-1 : 0;
  let frame=0;
  function remember(value?:string) {
    const url=new URL(location.href);
    if (value) url.searchParams.set("tutorial",value);
    else url.searchParams.delete("tutorial");
    history.replaceState(null,"",url);
  }
  function target() {
    if (stop.signal.aborted) return;
    const el=document.querySelector<HTMLElement>(lesson.steps[index].target);
    if (!el || el.closest("dialog:not([open])")) return;
    el.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  function render() {
    const step=lesson.steps[index];
    get("lesson-number").textContent=(index+1)+" / "+lesson.steps.length;
    message.textContent=step.text;
    prev.disabled=index===0;
    next.textContent=index+1===lesson.steps.length?"目次へ":"次へ";
    bar.classList.remove("performed");
    marker.textContent=step.target+" {outline:2px solid #ffcc63 !important; outline-offset:1px; scroll-margin:9rem 8px 1rem}";
    remember(number+(index?"."+(index+1):""));
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(target);
  }
  // Keep the instructions operable inside the modal dialog as well.
  const observer=new MutationObserver(()=>{
    if (stack.open) stack.prepend(bar);
    else document.body.prepend(bar);
    requestAnimationFrame(target);
  });
  observer.observe(stack,{attributes:true,attributeFilter:["open"]});
  // A wrapped instruction must leave the navigation and the I/O panel accessible.
  const panel=get("io-panel");
  const size=new ResizeObserver(()=>{
    if (bar.parentElement===document.body) panel.style.setProperty("--guide-height",bar.offsetHeight+"px");
  });
  size.observe(bar);
  function notice(event:Event) {
    const step=lesson.steps[index];
    if (event.type!==(step.event??"click") || !(event.target instanceof Element) ||
        !event.target.closest(step.target)) return;
    requestAnimationFrame(()=>{
      if (!stop.signal.aborted && step===lesson.steps[index] && (!step.check || step.check()))
        bar.classList.add("performed");
    });
  }
  for (const type of ["click","change","submit","io-connected"])
    document.addEventListener(type,notice,{capture:true,signal:stop.signal});
  prev.onclick=()=>{if (index>0) {index--;render();}};
  next.onclick=()=>{if (index+1<lesson.steps.length) {index++;render();} else contents();};
  button("index").onclick=contents;
  button("exit").onclick=()=>{
    stop.abort();
    observer.disconnect();
    size.disconnect();
    panel.style.removeProperty("--guide-height");
    cancelAnimationFrame(frame);
    marker.remove();
    bar.hidden=true;
    document.body.prepend(bar);
    document.body.classList.remove("learning");
    remember();
  };
  get("lesson-name").textContent=title;
  document.body.classList.add("learning");
  bar.hidden=false;
  render();
  return "チュートリアル "+title;
}
