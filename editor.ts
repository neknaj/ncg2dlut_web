import { showSignals } from "./signals.ts";
import { loadLut, U, R, D, L, HIGH, LOW } from "@neknaj/ncg2dlut-wat";

function formatBinary(value: number | bigint, width: 16 | 64) {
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
export type Rule = { readonly gate: Gate; readonly mask: number };

function evaluate({ gate, mask }: Rule) {
  if (gate === "LUT") return mask;
  if (gate === "HIGH") return HIGH;
  if (gate === "LOW") return LOW;
  const selected = inputs.filter((_, i) => mask & (1 << i));
  const value = selected.reduce((a, b) => {
    if (gate.endsWith("AND")) return a & b;
    if (gate.endsWith("XOR")) return a ^ b;
    return a | b;
  });
  return gate.startsWith("N") ? ~value & HIGH : value;
}

const empty = (): Rule => ({ gate: "LOW", mask: 0 });
const wire = (): Rule[] => [empty(), { gate: "BUF", mask: 8 }, empty(), empty()];

// The file stores truth tables only. Prefer simple gates when several match.
const known = new Map<number, Rule>();
for (const gate of gates) {
  if (gate === "LUT") continue;
  for (let mask = 1; mask <= 15; mask++) {
    if ((gate === "BUF" || gate === "NOT") && (mask & (mask - 1))) continue;
    const rule = { gate, mask };
    const bits = evaluate(rule);
    if (!known.has(bits)) known.set(bits, rule);
  }
}

export function fromLut(value: bigint, api: Awaited<ReturnType<typeof loadLut>>): Rule[] {
  const { up, right, down, left } = api.decomposeLut(value);
  return [up, right, down, left].map(mask => known.get(mask) ?? { gate: "LUT", mask });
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
        const mask = rule.gate === "LUT" ? 1 : rule.mask || 1;
        return { gate, mask: gate === "BUF" || gate === "NOT" ? mask & -mask : mask };
      }
      case "source": {
        const single = rule.gate === "BUF" || rule.gate === "NOT";
        return { gate: rule.gate, mask: single ? edit.flag : (rule.mask ^ edit.flag) || edit.flag };
      }
    }
  });
}

export function setupEditor(cells: import("./viewport.ts").Cells, width: number,
    lutApi: Awaited<ReturnType<typeof loadLut>>, configs: Rule[][],
    apply: (i: number, lut: bigint) => void) {
  const { composeLut, lookup } = lutApi;
  const form = document.querySelector("#rules")!;
  const probe = document.querySelector<HTMLElement>("#probe")!;
  form.replaceChildren();
  probe.replaceChildren();
  let selected = Math.min(width * 2, configs.length - width);
  let testInput = 0;

  function currentLut(index = selected) {
    const [up, right, down, left] = configs[index].map(evaluate);
    return composeLut({ up, right, down, left });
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
    const rules = configs[selected];
    const lut = currentLut();
    packed.setCustomValidity("");
    packed.value = formatBinary(lut, 64);
    document.querySelector("#selected")!.textContent = "(" + (selected % width + 1) + ", " + (Math.floor(selected / width) + 1) + ")";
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
      row.querySelector("select")!.value = rule.gate;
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
    configs[selected] = update(configs[selected], edit);
    apply(selected, currentLut());
    updateLabel(selected);
    render();
  }

  function updateLabel(i: number) {
    const arrows = ["↑", "→", "↓", "←"];
    const rules = configs[i];
    const gates = rules.filter(r => evaluate(r) !== LOW);
    const gateNames = [...new Set(gates.map(r => r.gate))];
    const directions = rules.map((r, d) => evaluate(r) === LOW ? "" : arrows[d]).join("");
    const cell = cells.get(i);
    if (!cell) return;
    cell.textContent = (gateNames.length > 1 ? "LUT" : gateNames[0] ?? "") + "\n" + directions;
  }

  document.querySelector<HTMLButtonElement>("#empty")!.onclick = () => {
    dispatch({ type: "replace", rules: labels.map(empty) });
  };
  cells.bind((cell, i) => {
    cell.setAttribute("aria-pressed", String(i === selected));
    updateLabel(i);
    cell.setAttribute("aria-label", "セル " + (i + 1));
  });

  labels.forEach((label, i) => {
    const row = document.createElement("div");
    const select = document.createElement("select");
    select.setAttribute("aria-label", label + "出力の演算");
    for (const gate of gates) select.add(new Option(gate, gate));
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

  document.querySelector<HTMLButtonElement>("#preset")!.onclick = () => {
    dispatch({ type: "replace", rules: [empty(), { gate: "OR", mask: 9 }, { gate: "OR", mask: 9 }, empty()] });
  };
  document.querySelector<HTMLButtonElement>("#wire")!.onclick = () => {
    dispatch({ type: "replace", rules: wire() });
  };
  render();
  return {
    currentLut, initial: selected,
    select(i: number) { selected = i; render(); },
    replace(i: number, lut: bigint) {
      configs[i] = fromLut(lut, lutApi);
      updateLabel(i);
    },
  };
}

export function layout(width: number, height: number, previous?: { width: number; configs: Rule[][] }) {
  return Array.from({ length: width * height }, (_, i) => {
    const x = i % width;
    const y = Math.floor(i / width);
    if (!previous && y === 2) return wire();
    if (previous && x < previous.width) {
      const existing = previous.configs[y * previous.width + x];
      if (existing) return existing;
    }
    return labels.map(empty);
  });
}
