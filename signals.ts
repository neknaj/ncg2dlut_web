// Opaque OFF bands blend 1/8 of the ON colour into #080808. The thinner
// diagram strokes retain more contrast against the same background.
export const inputColor = {off: "#111e27", on: "#52baff", wireOff: "#284352"};
export const outputColor = {off: "#271c07", on: "#ffa500", wireOff: "#543919", wireOn: "#ffac20"};

function borders(colors: {on: string; off: string}) {
  return Array.from({length: 16}, (_, mask) =>
    [1, 2, 4, 8].map(bit => mask & bit ? colors.on : colors.off).join(" "));
}
const inputBorders = borders(inputColor), outputBorders = borders(outputColor);

export function showSignals(cell: HTMLElement, inputs: number, outputs: number) {
  cell.style.setProperty("--inputs", inputBorders[inputs]);
  cell.style.setProperty("--outputs", outputBorders[outputs]);
}
