import type { Circuit } from "./circuit.ts";
import type { Rect } from "./selection.ts";
import { paintDiagram } from "./paint.ts";
import { glyph, inputMask, outputAt, symbols as gateSymbols } from "./glyph.ts";
import { showSignals } from "./signals.ts";
import { loadLut, U, R, D, L, HIGH, LOW } from "@neknaj/ncg2dlut-wat";

export function formatBinary(value: number | bigint, width: 16 | 64) {
  return "0b" + value.toString(2).padStart(width, "0").match(/.{4}/g)!.join("_");
}

function parseBinary(text: string, width: 16 | 64) {
  const digits = text.trim().replace(/^0b/i, "");
  if (!/^(?:[01]+|[01]{1,4}(?:_[01]{4})+)$/.test(digits)) return null;
  const bits = digits.replaceAll("_", "");
  return bits.length <= width ? BigInt("0b" + bits) : null;
}

const labels = ["上", "右", "下", "左"];
const inputs = [U, R, D, L];
const gates = ["LOW", "HIGH", "BUF", "NOT", "OR", "AND", "XOR", "NOR", "NAND", "XNOR", "LUT"] as const;
type Gate = typeof gates[number];
const japanese: Record<Gate, string> = {
  LOW: "常時0", HIGH: "常時1", BUF: "バッファ", NOT: "否定",
  OR: "論理和", AND: "論理積", XOR: "排他的論理和",
  NOR: "否定論理和", NAND: "否定論理積", XNOR: "否定排他的論理和", LUT: "真理値表 (任意)",
};
function gateLabel(gate: Gate) {
  return gateSymbols[gate] + " " + gate + " " + japanese[gate];
}
export type Rule = { readonly gate: Gate; readonly mask: number };

function evaluate({ gate, mask }: Rule) {
  if (gate === "LUT") return mask;
  if (gate === "HIGH") return HIGH;
  if (gate === "LOW") return LOW;
  const selected = inputs.filter((_, i) => mask & (1 << i));
  const value = selected.reduce((a, b) => {
    if (gate.endsWith("AND")) return a & b;
    if (gate === "XOR" || gate === "XNOR") return a ^ b;
    return a | b;
  });
  return gate.startsWith("N") || gate === "XNOR" ? ~value & HIGH : value;
}

const empty = (): Rule => ({ gate: "LOW", mask: 0 });
const wire = (output: number): Rule[] => labels.map((_, d) =>
  d === output ? {gate: "BUF", mask: 1 << (d ^ 2)} : empty());

// The file stores truth tables only. Prefer simple gates when several match.
const known = new Map<number, Rule>();
for (const gate of gates) {
  if (gate === "LUT") continue;
  for (let mask = 1; mask <= 15; mask++) {
    if ((gate === "BUF" || gate === "NOT") && (mask & (mask - 1))) continue;
    const rule = { gate, mask };
    const bits = evaluate(rule);
    if (!known.has(bits)) known.set(bits, gate === "LOW" || gate === "HIGH" ? {gate, mask:0} : rule);
  }
}

export function fromLut(value: bigint, api: Awaited<ReturnType<typeof loadLut>>): Rule[] {
  const { up, right, down, left } = api.decomposeLut(value);
  return [up, right, down, left].map(mask => known.get(mask) ?? { gate: "LUT", mask });
}

export function previewGlyph(value:bigint, api:Awaited<ReturnType<typeof loadLut>>) {
  const {up,right,down,left}=api.decomposeLut(value);
  return glyph([up,right,down,left],known);
}

export function wiringOnly(value:bigint, api:Awaited<ReturnType<typeof loadLut>>) {
  return fromLut(value,api).every(rule=>rule.gate==="BUF" || rule.gate==="LOW");
}

type Edit =
  | { type: "replace"; rules: Rule[] }
  | { type: "packed"; value: bigint }
  | { type: "gate"; bit: number; gate: Gate }
  | { type: "source"; bit: number; flag: number }
  | { type: "toggle"; bit: number; input: number }
  | { type: "lut"; bit: number; value: number };

export function update(rules: readonly Rule[], edit: Edit): Rule[] {
  if (edit.type === "replace") return edit.rules;
  return rules.map((rule, bit): Rule => {
    if (edit.type === "packed") {
      let mask = 0;
      for (let n = 0; n < 16; n++) {
        const position = BigInt(4 * n + bit);
        mask |= Number((edit.value >> position) & 1n) << n;
      }
      return mask === evaluate(rule) ? rule : { gate: "LUT", mask };
    }
    if (edit.bit !== bit) return rule;
    switch (edit.type) {
      case "toggle":
        return { gate: "LUT", mask: evaluate(rule) ^ (1 << edit.input) };
      case "lut":
        return { gate: "LUT", mask: edit.value };
      case "gate": {
        const gate = edit.gate;
        if (gate === "LUT") return { gate, mask: evaluate(rule) };
        if (gate === "HIGH" || gate === "LOW") return { gate, mask: 0 };
        const opposite = 1 << (bit ^ 2);
        const mask = (rule.gate === "LUT" ? inputMask(rule.mask) : rule.mask) || opposite;
        if (gate !== "BUF" && gate !== "NOT") return { gate, mask };
        // Prefer straight through, then a turn, then a return on the same edge.
        const candidates = (mask & opposite) || (mask & ~(1 << bit)) || mask;
        return { gate, mask: candidates & -candidates };
      }
      case "source": {
        const single = rule.gate === "BUF" || rule.gate === "NOT";
        return { gate: rule.gate, mask: single ? edit.flag : (rule.mask ^ edit.flag) || edit.flag };
      }
    }
  });
}

export function setupEditor(cells: import("./viewport.ts").Cells, circuit: Circuit,
    lutApi: Awaited<ReturnType<typeof loadLut>>,
    apply: (i: number, lut: bigint) => void) {
  const { width } = circuit;
  const { composeLut, lookup } = lutApi;
  const form = document.querySelector("#rules")!;
  const probe = document.querySelector<HTMLElement>("#probe")!;
  form.replaceChildren();
  probe.replaceChildren();
  let selected = Math.min(width * 2, width * (circuit.height - 1));
  // Preserve explicit editor choices only for edited cells. Decode visible LUTs lazily.
  const edits = new Map<number, Rule[]>();
  const decoded = new Map<bigint, Rule[]>();
  function rulesAt(i: number) {
    const edited = edits.get(i);
    if (edited) return edited;
    const lut = circuit.getLut(i % width + 1, Math.floor(i / width) + 1);
    let rules = decoded.get(lut);
    if (!rules) {
      rules = fromLut(lut, lutApi);
      if (decoded.size >= 512) decoded.clear();
      decoded.set(lut, rules);
    }
    return rules;
  }
  let testInput = 0;

  function currentLut(index = selected) {
    const [up, right, down, left] = rulesAt(index).map(evaluate);
    return composeLut({ up, right, down, left });
  }

  const detail = document.querySelector<HTMLElement>("#selected-detail")!;
  const gatesView = document.querySelector<HTMLElement>("#selected-gates")!;
  const detailTitle = document.querySelector<HTMLElement>("#detail-title")!;
  const ctx = detail.querySelector("canvas")!.getContext("2d", {alpha:false})!;
  let lastSignals = -1;
  function paintSelection() {
    const x = selected % width + 1, y = Math.floor(selected / width) + 1;
    const value = circuit.getInputs(x, y) * 16 + circuit.getState(x, y);
    if (lastSignals === value) return;
    paintDiagram(ctx, detail, 0, 0, ctx.canvas.width, value, lastSignals);
    lastSignals = value;
  }

  const packed = document.querySelector<HTMLInputElement>("#packed")!;
  packed.oninput = () => {
    packed.setCustomValidity(parseBinary(packed.value, 64) === null ? "2進数を1〜64桁入力してください" : "");
  };
  document.querySelector<HTMLFormElement>("#lut-form")!.onsubmit = event => {
    event.preventDefault();
    const value = parseBinary(packed.value, 64);
    if (value === null) return;
    dispatch({ type: "packed", value });
  };

  const tables = document.querySelector("#matrices")!;
  tables.replaceChildren();
  const matrices = labels.map((label, bit) => {
    const table = tables.appendChild(document.createElement("table"));
    table.createCaption().textContent = label + "出力";
    const header = table.createTHead().insertRow();
    const pairs = ["00", "01", "10", "11"];
    for (const pair of ["", ...pairs]) {
      header.appendChild(document.createElement("th")).textContent = pair;
    }
    const body = table.createTBody();
    return pairs.flatMap((pair, y) => {
      const row = body.insertRow();
      row.appendChild(document.createElement("th")).textContent = pair;
      return pairs.map((column, x) => {
        const input = 4 * y + x;
        const button = row.insertCell().appendChild(document.createElement("button"));
        button.title = "左下右上 " + pair + column + " → " + label + "出力";
        button.setAttribute("aria-label", button.title);
        button.onclick = () => {
          testInput = input;
          dispatch({ type: "toggle", bit, input });
        };
        return button;
      });
    });
  });

  const edges = labels.map((label, bit) => {
    const input = document.createElement("button");
    input.className = "in";
    input.title = label + "入力";
    input.setAttribute("aria-label", input.title);
    input.onclick = () => {
      testInput ^= 1 << bit;
      renderProbe(currentLut());
    };
    const output = document.createElement("output");
    output.className = "out";
    output.setAttribute("aria-label", label + "出力");
    probe.append(input, output);
    return { input, output };
  });

  function renderProbe(lut: bigint) {
    const value = lookup(lut, testInput);
    showSignals(probe, testInput, value);
    edges.forEach(({ input, output }, bit) => {
      input.setAttribute("aria-pressed", String(Boolean(testInput & (1 << bit))));
      output.value = String((value >> bit) & 1);
      output.title = labels[bit] + "出力 " + output.value;
      matrices[bit].forEach((button, n) => button.classList.toggle("current", n === testInput));
    });
  }

  function render() {
    const rules = rulesAt(selected);
    const lut = currentLut();
    packed.setCustomValidity("");
    packed.value = formatBinary(lut, 64);
    const coords = "(" + (selected % width + 1) + ", " + (Math.floor(selected / width) + 1) + ")";
    document.querySelector("#selected")!.textContent = coords;
    detailTitle.textContent = "盤面の信号 " + coords;
    updateDetail();
    paintSelection();
    cells.forEach((cell, i) => cell.setAttribute("aria-pressed", String(i === selected)));
    matrices.forEach((buttons, bit) => {
      const mask = evaluate(rules[bit]);
      buttons.forEach((button, n) => {
        const high = Boolean(mask & (1 << n));
        button.textContent = high ? "1" : "0";
        button.setAttribute("aria-pressed", String(high));
      });
    });
    renderProbe(lut);
    labels.forEach((_, i) => {
      const rule = rules[i];
      const row = form.children[i];
      const select = row.querySelector("select")!;
      select.value = rule.gate;
      select.title = gateLabel(rule.gate);
      const field = row.querySelector("input")!;
      field.hidden = rule.gate !== "LUT";
      field.setCustomValidity("");
      field.value = formatBinary(evaluate(rule), 16);
      row.querySelectorAll("button").forEach((button, bit) => {
        button.hidden = rule.gate === "LUT";
        button.disabled = rule.gate === "LUT" || rule.gate === "LOW" || rule.gate === "HIGH";
        button.setAttribute("aria-pressed", String(!button.disabled && Boolean(rule.mask & (1 << bit))));
      });
    });
  }

  function dispatch(edit: Edit) {
    edits.set(selected, update(rulesAt(selected), edit));
    apply(selected, currentLut());
    updateLabel(selected);
    render();
  }

  const symbols = new Map<string, ReturnType<typeof glyph>>();
  const focus = new WeakMap<HTMLButtonElement, number>();
  cells.relabel = updateLabel;
  function symbolFor(i: number, side: number, detailed: boolean) {
    const tables = rulesAt(i).map(evaluate);
    const key = tables.join() + "/" + side + "/" + detailed;
    let symbol = symbols.get(key);
    if (!symbol) {
      symbol = glyph(tables, known, side, detailed);
      if (symbols.size >= 512) symbols.delete(symbols.keys().next().value!);
      symbols.set(key, symbol);
    }
    return symbol;
  }
  function updateLabel(i: number) {
    const cell = cells.get(i);
    if (!cell) return;
    const symbol = symbolFor(i, focus.get(cell) ?? -1, cells.detailed);
    cell.style.backgroundImage = symbol.image;
    // Only fixed glyphs and numeric paths generated from the LUT enter this SVG.
    if (symbol.diagram) cell.innerHTML = symbol.diagram;
    else if (cell.firstChild) cell.replaceChildren();
    cell.setAttribute("aria-description", symbol.description);
    cells.describe(cell, i);
  }

  let detailFocus = -1;
  function updateDetail() {
    const symbol = symbolFor(selected, detailFocus, true);
    gatesView.innerHTML = symbol.diagram ?? "";
    detail.setAttribute("aria-description", symbol.description);
    detail.title = symbol.description;
  }
  detail.onpointermove = event => {
    const next = outputAt(event.offsetX * 100 / detail.clientWidth - 50, event.offsetY * 100 / detail.clientHeight - 50);
    if (next === detailFocus) return;
    detailFocus = next;
    updateDetail();
  };
  detail.onpointerleave = () => { detailFocus = -1; updateDetail(); };

  document.querySelector<HTMLButtonElement>("#empty")!.onclick = () => {
    dispatch({ type: "replace", rules: labels.map(empty) });
  };
  cells.bind((cell, i) => {
    cell.setAttribute("aria-pressed", String(i === selected));
    updateLabel(i);
    cell.setAttribute("aria-label", "セル " + (i + 1));
    function inspect(side: number) {
      if (side === (focus.get(cell) ?? -1)) return;
      focus.set(cell, side);
      updateLabel(i);
    }
    cell.onpointermove = event => {
      if (event.buttons || event.pointerType === "touch") return;
      const x = event.offsetX * 100 / cell.clientWidth - 50;
      const y = event.offsetY * 100 / cell.clientHeight - 50;
      inspect(outputAt(x, y));
    };
    cell.addEventListener("pointerleave", () => inspect(-1));
  });

  labels.forEach((label, i) => {
    const row = document.createElement("div");
    const select = document.createElement("select");
    select.setAttribute("aria-label", label + "出力の演算");
    for (const gate of gates) select.add(new Option(gateLabel(gate), gate));
    select.onchange = () => {
      dispatch({ type: "gate", bit: i, gate: select.value as Gate });
    };
    row.append(label, select);
    labels.forEach((source, bit) => {
      const button = document.createElement("button");
      button.textContent = source;
      button.setAttribute("aria-label", label + "出力に" + source + "入力を使用");
      button.onclick = () => {
        dispatch({ type: "source", bit: i, flag: 1 << bit });
      };
      row.append(button);
    });
    const field = document.createElement("input");
    field.setAttribute("aria-label", label + "出力 LUT 2進数");
    field.oninput = () => {
      field.setCustomValidity(parseBinary(field.value, 16) === null ? "2進数を1〜16桁入力してください" : "");
    };
    field.required = true;
    field.title = "2進数1〜16桁。bit n は入力 n のときの出力";
    field.onchange = () => {
      const value = parseBinary(field.value, 16);
      if (value === null) {
        render();
        return;
      }
      dispatch({ type: "lut", bit: i, value: Number(value) });
    };
    field.onkeydown = event => {
      if (event.key === "Enter" && field.reportValidity()) field.blur();
      if (event.key === "Escape") render();
    };
    row.append(field);
    form.append(row);
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>(".presets [data-wire]")) {
    button.onclick = () => dispatch({ type: "replace", rules: wire(Number(button.dataset.wire)) });
  }
  render();
  return {
    currentLut, initial: selected, paintSelection,
    select(i: number) { selected = i; render(); },
    replace({x,y,w,h}: Rect) {
      const contains = (i:number) => i>=y*width && i<(y+h)*width && i%width>=x && i%width<x+w;
      // Explicit rules survive a transform if their LUT is unchanged.
      for (const i of edits.keys()) {
        if (contains(i) && currentLut(i)!==circuit.getLut(i%width+1, Math.floor(i/width)+1)) edits.delete(i);
      }
      for (const i of cells.keys()) if (contains(i)) updateLabel(i);
    },
  };
}

export function layout(circuit: Circuit, lutApi: Awaited<ReturnType<typeof loadLut>>) {
  if (circuit.height < 3) return;
  const [up,right,down,left] = wire(1).map(evaluate);
  const value = lutApi.composeLut({up,right,down,left});
  for (let x = 1; x <= circuit.width; x++) circuit.setLut(x, 3, value);
}
