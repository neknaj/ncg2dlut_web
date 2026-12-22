import { segmentSize } from "./segments.ts";
import type { Circuit } from "./circuit.ts";
import { fullSizeMap, overviewLayer } from "./overview.ts";
import { signalLayer } from "./paint.ts";
import {
  changePitch, detail, fitPitch, maximum, minimum, normal,
  pitchFromLog, scaleText, trackMax, trackMin, visibleTrack,
} from "./zoom.ts";

type Bind = (button: HTMLButtonElement, index: number) => void;

// Keep logical cell indices stable while mounting only the visible grid.
export class Cells extends Map<number, HTMLButtonElement> {
  private bindings: Bind[] = [];
  bind(fn: Bind) { this.bindings.push(fn); }
  onRemove = (_button: HTMLButtonElement) => {};
  afterMount = () => {};
  onBounds = (_left: number, _top: number, _right: number, _bottom: number, _target: HTMLElement | null, _pitch:number) => {};
  describe = (_button: HTMLButtonElement, _index: number) => {};
  draw = () => {};
  dispose = () => {};
  edit = (_target?: HTMLElement) => {};
  overview = false;
  detailed = false;
  relabel = (_index: number) => {};

  mount(board: HTMLElement, circuit: Circuit, render: () => void) {
    const view = board.parentElement!;
    const { width, height } = circuit;
    view.style.setProperty("--cols", String(width + 2));
    view.style.setProperty("--rows", String(height + 2));
    const fit = document.querySelector<HTMLButtonElement>("#overview")!;
    const smaller = document.querySelector<HTMLButtonElement>("#zoom-out")!;
    const larger = document.querySelector<HTMLButtonElement>("#zoom-in")!;
    const reset = document.querySelector<HTMLButtonElement>("#zoom-value")!;
    const slider = document.querySelector<HTMLInputElement>("#zoom")!;
    const track = slider.parentElement!;
    const cellSize = document.querySelector<HTMLInputElement>("#cell-size")!;
    const exponent = document.querySelector<HTMLInputElement>("#zoom-exponent")!;
    cellSize.min = String(minimum);
    cellSize.max = String(maximum);
    slider.min = String(trackMin);
    slider.max = String(trackMax);
    let requested = normal, pitch = normal, fitting = true;
    const overview = overviewLayer(view, circuit);
    const layer = signalLayer(board, circuit);
    this.describe = layer.describe;
    this.bind(layer.bind);
    let bounds = "";
    this.draw = () => {
      if (!this.overview) layer.paint(this);
      else overview.paint();
    };

    const refresh = () => {
      // A fitted overview contains the entire circuit. Its new CSS size
      // need not be laid out synchronously just to read back these bounds.
      const whole = fitting && this.overview && requested > minimum;
      const left = whole ? 0 : Math.max(0, Math.floor(view.scrollLeft / pitch) - 2);
      const top = whole ? 0 : Math.max(0, Math.floor(view.scrollTop / pitch) - 2);
      const right = whole ? width : Math.min(width, Math.ceil((view.scrollLeft + view.clientWidth) / pitch) + 1);
      const bottom = whole ? height : Math.min(height, Math.ceil((view.scrollTop + view.clientHeight) / pitch) + 1);
      const key = [left, top, right, bottom, pitch, devicePixelRatio].join();
      if (bounds === key) return;
      bounds = key;
      const pins = this.overview && pitch >= 4;
      overview.element.classList.toggle("with-ports", pins);
      this.onBounds(left, top, right, bottom, !this.overview ? board : pins ? overview.element : null, pitch);
      if (this.overview) {
        const size = segmentSize(pitch, devicePixelRatio);
        // Only the 1:1 texture needs the full board. Subpixel views
        // project the visible rectangle to retain isolated signals.
        const texture = size === 1 && fullSizeMap(width,height,pitch,devicePixelRatio);
        overview.resize(texture ? {x:0, y:0, cols:width, rows:height, size} :
          {x:left, y:top, cols:right-left, rows:bottom-top, size}, pitch);
        render();
        return;
      }
      const wasDetailed = this.detailed;
      this.detailed = pitch >= 4 * normal;
      layer.resize(left, top, right - left, bottom - top, pitch, this.detailed);
      for (const [i, button] of this) {
        const x = i % width, y = Math.floor(i / width);
        if (x >= left && x < right && y >= top && y < bottom) {
          if (wasDetailed !== this.detailed) this.relabel(i);
          continue;
        }
        this.onRemove(button);
        button.remove();
        this.delete(i);
      }
      const fragment = document.createDocumentFragment();
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const i = y * width + x;
        if (this.has(i)) continue;
        const button = fragment.appendChild(document.createElement("button"));
        button.style.gridArea = (y + 2) + " / " + (x + 2);
        this.set(i, button);
        for (const bind of this.bindings) bind(button, i);
      }
      board.append(fragment);
      this.afterMount();
      render();
    };

    const fitSize = () => fitPitch(view.offsetWidth, view.offsetHeight, width + 2, height + 2);
    const anchorAt = (event?: Pick<MouseEvent, "clientX" | "clientY">) => {
      const rect = view.getBoundingClientRect();
      const prev = (this.overview ? overview.element : board).getBoundingClientRect();
      const px = event?.clientX ?? rect.left + view.clientWidth / 2;
      const py = event?.clientY ?? rect.top + view.clientHeight / 2;
      const x = !event && prev.width <= view.clientWidth ? (width + 2) / 2 : Math.max(0, Math.min(width + 2, (px - prev.left) / pitch));
      const y = !event && prev.height <= view.clientHeight ? (height + 2) / 2 : Math.max(0, Math.min(height + 2, (py - prev.top) / pitch));
      return {x, y, dx:px-rect.left, dy:py-rect.top};
    };
    const adjust = (size: number, mode: "fit" | "origin" | "center" | "pointer" = "center",
        event?: Pick<MouseEvent, "clientX" | "clientY">) => {
      if (!size) return;
      const preview = overview.element;
      const anchor = mode === "pointer" || mode === "center" ? anchorAt(event) : undefined;
      fitting = mode === "fit";
      this.overview = size < detail;
      if (this.overview && board.classList.contains("picking")) {
        document.querySelector<HTMLButtonElement>("#cancel-wave")!.click();
      }
      const enteringOverview = !board.hidden && this.overview;
      board.hidden = this.overview;
      preview.hidden = !this.overview;
      if (fitting && enteringOverview) {
        // The overview hint can wrap the toolbar and change the available height.
        const next = fitSize();
        if (next && next < detail) size = next;
      }
      pitch = requested = Math.max(minimum, Math.min(maximum, size));
      if (this.overview) {
        preview.style.setProperty("--pitch", pitch + "px");
        preview.classList.toggle("tiny", pitch < 20);
        preview.style.width = (width + 2) * pitch + "px";
        preview.style.height = (height + 2) * pitch + "px";
      } else {
        board.classList.toggle("compact", pitch < normal);
        board.style.setProperty("--pitch", pitch + "px");
        // Grid track sizing is rounded by the browser.
        pitch = board.getBoundingClientRect().width / (width + 2);
      }
      const scale = requested / normal;
      const percent = scaleText(scale * 100) + "%";
      const log = Math.log10(scale);
      const {left, right, showPercent} = visibleTrack(log);
      exponent.hidden = showPercent;
      reset.textContent = exponent.hidden ? percent : "e^";
      updateNumbers();
      slider.value = String(log);
      track.style.setProperty("--hidden-left", String((left - trackMin) / (trackMax - trackMin)));
      track.style.setProperty("--hidden-right", String((trackMax - right) / (trackMax - trackMin)));
      slider.setAttribute("aria-valuetext", percent + " " + cellSize.value + " px/セル");
      smaller.disabled = requested <= minimum * (1 + 1e-10);
      larger.disabled = pitch >= maximum - .001;
      if (!anchor) {
        // When the whole board fits, the scroll range collapses to zero.
        if (!this.overview || requested === minimum) view.scrollTo(0, 0);
      } else {
        view.scrollTo(anchor.x * pitch - (mode === "pointer" ? anchor.dx : view.clientWidth / 2),
                      anchor.y * pitch - (mode === "pointer" ? anchor.dy : view.clientHeight / 2));
      }
      bounds = "";
      refresh();
    };

    // The tutorial targets individual cell buttons. Overview mode has only a
    // canvas, so keep those buttons until the user explicitly fits the board.
    let guided = document.body.classList.contains("learning");
    const resize = () => {
      const size = fitSize();
      if (!size) return;
      if (fitting) {
        guided &&= document.body.classList.contains("learning");
        // Keep small circuits editable at the normal pitch on first open.
        if (!bounds && !guided && width * height <= 4096 && size < detail)
          return adjust(normal, "origin");
        const target = guided ? Math.max(detail, size) : size;
        // The first ResizeObserver notification often repeats the initial fit.
        if (!bounds || requested !== target) return adjust(target, "fit");
      }
      refresh();
    };
    this.edit = target => {
      if (!this.overview) return;
      const r = target?.getBoundingClientRect();
      adjust(normal, "center", r ? {clientX:r.x+r.width/2,clientY:r.y+r.height/2} : undefined);
    };
    overview.element.onclick = e => {
      if (!(e.target as Element).closest(".port")) adjust(normal, "center", e);
    };
    fit.onclick = () => {
      guided = false;
      adjust(fitSize(), "fit");
    };
    reset.onclick = () => adjust(normal);
    smaller.onclick = () => adjust(changePitch(requested, -.5, minimum));
    larger.onclick = () => adjust(changePitch(requested, .5, minimum));
    function updateNumbers() {
      cellSize.value = String(Number(requested.toPrecision(8)));
      exponent.value = String(Number(Math.log(requested / normal).toFixed(5)));
    }
    for (const field of [cellSize, exponent]) {
      field.onchange = () => {
        if (!field.checkValidity()) return updateNumbers();
        const value = field.valueAsNumber;
        adjust(field === cellSize ? value : normal * Math.exp(Math.max(Math.log(minimum / normal), value)));
      };
      field.onkeydown = event => {
        if (event.key === "Escape") {
          updateNumbers();
          field.blur();
        } else if (event.key === "Enter" && field.reportValidity()) {
          field.blur();
        }
      };
    }
    slider.oninput = () => adjust(pitchFromLog(slider.valueAsNumber));
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? 100 : 1);
      adjust(changePitch(requested, Math.max(-1, Math.min(1, -delta / 200)), minimum), "pointer", event);
    };
    view.addEventListener("wheel", wheel, {passive: false});
    // Let the layout of the new controls and trace rows finish before
    // building the first overview, including its boundary buttons.
    let firstFit: number | undefined;
    const observer = new ResizeObserver(() => {
      if (bounds || width * height <= 4096) return resize();
      firstFit ??= requestAnimationFrame(() => {
        firstFit = undefined;
        if (!bounds) resize();
      });
    });
    observer.observe(view);
    const scroll = () => { if (bounds) refresh(); };
    view.addEventListener("scroll", scroll);
    this.dispose = () => {
      if (firstFit !== undefined) cancelAnimationFrame(firstFit);
      observer.disconnect();
      view.removeEventListener("scroll", scroll);
      view.removeEventListener("wheel", wheel);
      overview.dispose();
    };
    // The tutorial needs buttons immediately. For normal opens the first
    // resize notification already has the post-layout viewport dimensions.
    if (guided) resize();
    else {
      board.hidden = true;
      overview.element.hidden = true;
    }
  }
}
