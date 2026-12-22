import { loadEdit, Transform } from "@neknaj/ncg2dlut-wat";
import { historyLimit as maxCells } from "./binary.ts";

export type Rect = { x: number; y: number; w: number; h: number };
type Selection = { width: number; height: number; luts: bigint[] | BigUint64Array };
export type Operation = "copy" | "cut" | "paste" | "clear" | "fill" | "rotate90" | "rotate270" | "flipX" | "flipY";

export async function createTools() {
  // Three disjoint equal areas for the grid, clipboard and transformed selection.
  const memory = new WebAssembly.Memory({ initial: 24 * maxCells / 65536 });
  const edit = await loadEdit(memory);
  const words = new BigUint64Array(memory.buffer);
  const clip = maxCells * 8, scratch = clip * 2;
  let cw = 0, ch = 0;
  function perform(design: Selection, rect: Rect, op: Operation) {
    const { width, height, luts } = design;
    const { x, y, w, h } = rect;
    const start = y * width + x;
    const ptr = start * 8;
    const swap = op === "rotate90" || op === "rotate270";
    const dw = op === "paste" ? cw : swap ? h : w;
    const dh = op === "paste" ? ch : swap ? w : h;
    if (!dw || !dh) throw new Error("先に範囲をコピーしてください");
    if (width*height > maxCells || luts.length !== width*height)
      throw new RangeError("Invalid editing buffer");
    if (x < 0 || y < 0 || w < 1 || h < 1 || x + Math.max(w, dw) > width || y + Math.max(h, dh) > height)
      throw new Error("範囲が盤面からはみ出すため中止");
    const result = { x, y, w: dw, h: dh };
    // A full overwrite does not need to copy the previous contents into
    // the working grid. Partial edits must preserve the surrounding cells.
    const all = dw===width && dh===height;
    if (!all || (op!=="paste" && op!=="clear" && op!=="fill")) words.set(luts);
    if (op === "copy" || op === "cut") {
      edit.copyRect(ptr, width, clip, w, w, h);
      cw = w;
      ch = h;
      if (op === "copy") return { result, luts: null };
    }
    if (op === "paste") edit.copyRect(clip, cw, ptr, width, cw, ch);
    else if (op === "clear" || op === "cut") edit.clearRect(ptr, width, w, h);
    else if (op === "fill") edit.fillRect(ptr, width, w, h, luts[start]);
    else {
      edit.transformRect(ptr, width, scratch, dw, w, h, Transform[op]);
      edit.clearRect(ptr, width, w, h);
      edit.copyRect(scratch, dw, ptr, width, dw, dh);
    }
    return { result, luts: words.slice(0, luts.length) };
  }
  return { perform, clipboard: () => ({ w: cw, h: ch }) };
}

export function selectRange(cells: import("./viewport.ts").Cells, width: number, initial: number,
    select: (index: number) => void, perform: (rect: Rect, op: Operation) => Rect | Promise<Rect | undefined>) {
  let anchor = initial;
  let rect: Rect;
  const status = document.querySelector("#range")!;
  const extend = document.querySelector<HTMLButtonElement>("#extend")!;
  extend.setAttribute("aria-pressed", "false");
  extend.onclick = () => extend.setAttribute("aria-pressed", String(extend.getAttribute("aria-pressed") !== "true"));
  function mark(first: number, last = first) {
    anchor = first;
    const x1 = first % width, x2 = last % width;
    const y1 = Math.floor(first / width), y2 = Math.floor(last / width);
    rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x1 - x2) + 1, h: Math.abs(y1 - y2) + 1 };
    status.textContent = rect.w + "×" + rect.h;
    cells.forEach(highlight);
  }
  function highlight(cell: HTMLButtonElement, i: number) {
      const x = i % width - rect.x, y = Math.floor(i / width) - rect.y;
      cell.classList.toggle("range", (rect.w > 1 || rect.h > 1) && x >= 0 && x < rect.w && y >= 0 && y < rect.h);
  }
  mark(initial);
  let dragging = false;
  cells.bind((cell, i) => {
    highlight(cell, i);
    cell.onmousedown = e => {
      if (e.button !== 0) return;
      dragging = true;
      mark(e.shiftKey || extend.getAttribute("aria-pressed") === "true" ? anchor : i, i);
      extend.setAttribute("aria-pressed", "false");
      select(anchor);
    };
    cell.onmouseenter = e => {
      if (!(e.buttons & 1)) dragging = false;
      if (dragging) mark(anchor, i);
    };
    cell.onclick = e => {
      if (!e.detail) { mark(i); select(i); }
    };
  });
  document.onmouseup = () => { dragging = false; };
  const buttons=document.querySelectorAll<HTMLButtonElement>("[data-op]");
  let busy=false, disposed=false;
  let progress:number|undefined;
  function setBusy(value:boolean) {
    busy=value;
    for (const button of buttons) button.disabled=value;
    if (value) {
      status.setAttribute("aria-busy","true");
      // Avoid reflowing the toolbar for operations shorter than a glance.
      progress=window.setTimeout(()=>{ status.textContent=rect.w+"×"+rect.h+" 処理中…"; },150);
    } else {
      clearTimeout(progress);
      status.removeAttribute("aria-busy");
      status.textContent=rect.w+"×"+rect.h;
    }
  }
  async function execute(op: Operation) {
    if (busy || disposed) return;
    const original=rect;
    const pending=perform(original,op);
    let result:Rect|undefined;
    if (pending instanceof Promise) {
      setBusy(true);
      try { result=await pending; }
      finally { if (!disposed) setBusy(false); }
    } else result=pending;
    if (disposed || !result) return;
    // A click while waiting selects a different cell. Keep that selection.
    if (rect!==original) { select(anchor); return; }
    const first = result.y * width + result.x;
    mark(first, first + (result.h - 1) * width + result.w - 1);
    select(first);
  }
  buttons.forEach(b => {
    b.onclick = () => execute(b.dataset.op as Operation);
  });
  document.onkeydown = event => {
    if (event.target instanceof Element && event.target.closest("dialog, [popover], #io-panel, input, textarea, select, [contenteditable]")) return;
    if (event.altKey || event.shiftKey || event.repeat || document.querySelector(".picking")) return;
    const shortcuts: Record<string, Operation> = { c: "copy", x: "cut", v: "paste" };
    const op = event.ctrlKey || event.metaKey ? shortcuts[event.key.toLowerCase()] :
      event.key === "Delete" ? "clear" : undefined;
    if (op && !window.getSelection()?.toString()) {
      event.preventDefault();
      execute(op);
    }
  };
  return () => {
    disposed=true;
    if (busy) setBusy(false);
  };
}
