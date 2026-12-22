// Canvas fillText can synchronously resolve styles after the board changes.
// Signal readouts share just three glyphs per color and device pixel ratio.
const glyphs = new Map<string, ImageData>();
let glyphScale = 0;

export function readout(output: HTMLOutputElement, color: string, counter = false) {
  return canvasReadout(output, color, counter ? 16 : 15, counter ? 120 : 10, "right", !counter);
}

// Keep the exact value in the canvas fallback for non-visual clients.
// A changing Text node in the layout tree invalidates layout on every frame.
export function canvasReadout(output: HTMLElement, color: string, font: number, width: number,
    align: "left" | "center" | "right", signal = false) {
  const canvas = document.createElement("canvas");
  const text = document.createTextNode("");
  canvas.append(text);
  if (output.firstChild) output.replaceChildren();
  let ctx: CanvasRenderingContext2D | undefined;
  const height = font * 1.5;
  canvas.style.cssText = "display:block;width:" + width + "px;height:" + height + "px;max-width:100%";
  if (align === "right") canvas.style.marginLeft = "auto";
  let scale = 0;
  return (value: string, plain = false) => {
    if (plain) {
      // Paused counters remain selectable and copyable.
      if (text.parentNode !== output) output.replaceChildren(text);
      if (text.data !== value) text.data = value;
      return;
    }
    if (text.parentNode !== canvas) {
      canvas.append(text);
      scale = 0;
    }
    if (scale === devicePixelRatio && text.data === value) return;
    ctx ??= canvas.getContext("2d")!;
    if (scale !== devicePixelRatio) {
      scale = devicePixelRatio;
      canvas.width = Math.ceil(width * scale);
      canvas.height = Math.ceil(height * scale);
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.font = font + "px monospace";
    }
    if (signal && scale !== glyphScale) {
      glyphs.clear();
      glyphScale = scale;
    }
    const key = signal ? color + value : "";
    const glyph = signal && glyphs.get(key);
    if (glyph) ctx.putImageData(glyph, 0, 0);
    else {
      ctx.clearRect(0,0,width,height);
      ctx.fillText(value, align === "right" ? width : align === "center" ? width / 2 : 0, font * 1.08, width);
      if (signal) glyphs.set(key,ctx.getImageData(0,0,canvas.width,canvas.height));
    }
    text.data = value;
    // Resolve the font before attaching a new readout. Otherwise the
    // first paint can force layout of all newly inserted trace rows.
    if (canvas.parentNode !== output) output.replaceChildren(canvas);
  };
}
