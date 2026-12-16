const colors = Array.from({ length: 16 }, (_, mask) => {
  if (!mask) return "var(--idle-ring, transparent)";
  const dim = "color-mix(in srgb, currentColor 25%, transparent)";
  return [1, 2, 4, 8].map(bit => mask & bit ? "currentColor" : dim).join(" ");
});

export function showSignals(cell: HTMLElement, inputs: number, outputs: number) {
  cell.style.setProperty("--inputs", colors[inputs]);
  cell.style.setProperty("--outputs", colors[outputs]);
}
