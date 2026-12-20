import type { createCircuit } from "./circuit.ts";

type Bind = (button: HTMLButtonElement, index: number) => void;

// Keep logical cell indices stable while mounting only the visible grid.
export class Cells extends Map<number, HTMLButtonElement> {
  private bindings: Bind[] = [];
  bind(fn: Bind) { this.bindings.push(fn); }
  onRemove = (_button: HTMLButtonElement) => {};
  draw = () => {};
  dispose = () => {};

  mount(board: HTMLElement, circuit: Awaited<ReturnType<typeof createCircuit>>, render: () => void) {
    const view = board.parentElement!;
    const { width, height } = circuit;
    const toggle = document.querySelector<HTMLButtonElement>("#overview")!;
    const canvas = view.appendChild(document.createElement("canvas"));
    canvas.style.setProperty("--aspect", String(width / height)); canvas.width = width;
    canvas.height = height;
    canvas.title = "クリックで拡大";
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(width, height);
    let overview = width * height > 4096;
    this.draw = () => {
      if (!overview) return;
      let i = 0;
      for (let y = 1; y <= height; y++) for (let x = 1; x <= width; x++) {
        const high = circuit.getState(x, y);
        const shade = high ? 255 : circuit.getLut(x, y) ? 122 : 8;
        image.data[i++] = shade;
        image.data[i++] = high ? 160 : shade;
        image.data[i++] = high ? 32 : shade;
        image.data[i++] = 255;
      }
      ctx.putImageData(image, 0, 0);
    };
    function pitch() { return board.getBoundingClientRect().width / (width + 2); }
    const refresh = () => {
      if (overview) return;
      const size = pitch();
      if (!size) return;
      const left = Math.max(0, Math.floor(view.scrollLeft / size) - 2);
      const top = Math.max(0, Math.floor(view.scrollTop / size) - 2);
      const right = Math.min(width, Math.ceil((view.scrollLeft + view.clientWidth) / size) + 1);
      const bottom = Math.min(height, Math.ceil((view.scrollTop + view.clientHeight) / size) + 1);
      for (const [i, button] of this) {
        const x = i % width, y = Math.floor(i / width);
        if (x >= left && x < right && y >= top && y < bottom) continue;
        this.onRemove(button);
        button.remove();
        this.delete(i);
      }
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const i = y * width + x;
        if (this.has(i)) continue;
        const button = board.appendChild(document.createElement("button"));
        button.style.gridArea = (y + 2) + " / " + (x + 2);
        this.set(i, button);
        for (const bind of this.bindings) bind(button, i);
      }
      render();
    };
    const show = (all: boolean, x = 0, y = 0) => {
      overview = all;
      board.style.display = all ? "none" : "";
      canvas.hidden = !all;
      toggle.textContent = all ? "拡大" : "全体";
      if (all) this.draw();
      else {
        const size = pitch();
        view.scrollTo(x * size - view.clientWidth / 2, y * size - view.clientHeight / 2);
        refresh();
      }
    };
    canvas.onclick = e => show(false, 1 + width * e.offsetX / canvas.clientWidth, 1 + height * e.offsetY / canvas.clientHeight);
    toggle.onclick = () => show(!overview);
    const observer = new ResizeObserver(refresh);
    observer.observe(view);
    view.addEventListener("scroll", refresh);
    this.dispose = () => {
      observer.disconnect();
      view.removeEventListener("scroll", refresh);
      canvas.remove();
    };
    show(overview);
  }
}
