// Keep the exact value in the output's canvas fallback for non-visual clients.
// A changing Text node in the layout tree invalidates layout on every frame.
export function readout(output: HTMLOutputElement, color: string, counter = false) {
  const canvas = document.createElement("canvas");
  const text = document.createTextNode("");
  canvas.append(text);
  output.replaceChildren(canvas);
  const ctx = canvas.getContext("2d")!;
  const font = counter ? 16 : 15;
  const width = counter ? 120 : 10;
  canvas.style.cssText = "display:block;width:" + width + "px;height:100%;margin-left:auto;max-width:100%";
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
      output.replaceChildren(canvas);
      scale = 0;
    }
    if (scale === devicePixelRatio && text.data === value) return;
    if (scale !== devicePixelRatio) {
      scale = devicePixelRatio;
      canvas.width = Math.ceil(width * scale);
      canvas.height = Math.ceil(font * 1.5 * scale);
      ctx.scale(scale, scale);
      ctx.fillStyle = color;
      ctx.textAlign = "right";
      ctx.font = font + "px monospace";
    }
    text.data = value;
    ctx.clearRect(0,0,width,font * 1.5);
    ctx.fillText(value, width, font * 1.08, width);
  };
}
