import type { Rule } from "./editor.ts";
import { inputColor, outputColor } from "./signals.ts";

const sides = ["上", "右", "下", "左"];
const inputs = [0xaaaa, 0xcccc, 0xf0f0, 0xff00];
const dirs = [0, 1, 2, 3];
export const symbols = {
  BUF: "→", NOT: "¬",
  AND: "∧", OR: "∨", XOR: "⊕", NAND: "⊼", NOR: "⊽", XNOR: "⊙",
  MUX: "?:", MAJ: "≥2", LUT: "ƒ", HIGH: "1", LOW: "0",
};
type Output = {name: Rule["gate"] | "MUX" | "MAJ"; expression: string; mask: number};
const extra = new Map<number, Output>();
for (const a of dirs) for (const b of dirs) for (const c of dirs) {
  if (a === b || a === c || b === c) continue;
  const x = inputs[a], y = inputs[b], z = inputs[c];
  const mask = (1 << a) | (1 << b) | (1 << c);
  extra.set((x & y) | (~x & z), {name:"MUX", expression:"MUX("+sides[a]+" ? "+sides[b]+" : "+sides[c]+")", mask});
  if (a < b && b < c) extra.set((x & y) | (y & z) | (x & z), {
    name:"MAJ", expression:"MAJ("+[sides[a], sides[b], sides[c]].join(", ")+")", mask,
  });
}

// An input is relevant iff flipping it changes at least one output row.
export function inputMask(bits: number) {
  return inputs.reduce((m, src, d) =>
    ((bits ^ (bits >> (1 << d))) & ~src) ? m | (1 << d) : m, 0);
}

function describe(bits: number, known: ReadonlyMap<number, Rule>): Output {
  const rule = known.get(bits);
  if (!rule) {
    const special = extra.get(bits);
    if (special) return special;
    return {name:"LUT", mask:inputMask(bits), expression:"LUT 0b"+bits.toString(2).padStart(16, "0")};
  }
  if (rule.gate === "HIGH" || rule.gate === "LOW") {
    return {name:rule.gate, mask:0, expression:symbols[rule.gate]};
  }
  const args = sides.filter((_, i) => rule.mask & (1 << i)).join(", ");
  return {name:rule.gate, mask:rule.mask,
    expression:rule.gate === "BUF" ? args : rule.gate+"("+args+")"};
}

const isWire = (rule: Output) => rule.name === "BUF" || rule.name === "NOT";

const position = (d: number, radius: number) =>
  [[0,-radius], [radius,0], [0,radius], [-radius,0]][d];
const point = (d: number, radius: number) => position(d, radius).join(" ");
// Outline each shaft and its heads together so the black stroke never cuts the join.
const line = (d: string) => '<path d="'+d+'" stroke="#000" stroke-width="9"/><path d="'+d+'" stroke="#fff"/>';
function arrow(d: number) {
  const [x,y] = position(d,19);
  const [dx,dy] = position((d + 1) % 4,7);
  return ` M${x-dx} ${y-dy} L${point(d,28)} L${x+dx} ${y+dy}`;
}
const text = (name: string, x: number, y: number, size: number) =>
  '<text x="'+x+'" y="'+y+'" dy=".34em" font-size="'+size+'" stroke="#080808" stroke-width="4" paint-order="stroke" fill="white">'+name+'</text>';

function path(src: number, dst: number, reciprocal: boolean) {
  if (src === dst) return '<g transform="rotate('+90*src+')">'+
    line("M-8 -30 V0 A8 8 0 0 0 8 0 V-27 M2 -19 L8 -27 L14 -19")+'</g>';
  const turn = (src ^ dst) === 2 ? " L" : " Q0 0 ";
  return line("M"+point(src,reciprocal ? 28 : 31)+turn+point(dst,28)+arrow(dst)+(reciprocal ? arrow(src) : ""));
}

// Draw entirely within the destination's symbol area. In local coordinates
// the output always points up. Rotate the input and head together.
function wireIcon(rule: Output, dst: number, x: number, y: number) {
  const src = (Math.log2(rule.mask) - dst + 4) % 4;
  const shaft = [
    "M-6 -9 V3 A5.5 5.5 0 0 0 5 3 V-9",
    "M10 3 H6 Q0 3 0 -3 V-9",
    "M0 10 V-9",
    "M-10 3 H-6 Q0 3 0 -3 V-9",
  ][src];
  const head = src === 0 ? " M1 -4 L5 -9 L9 -4" : " M-5 -4 L0 -9 L5 -4";
  const [cx,cy] = [[-6,-5],[7,3],[0,6],[-7,3]][src];
  return `<g transform="translate(${x} ${y}) rotate(${dst*90})">
    <path d="${shaft+head}" stroke="black" stroke-width="6"/>
    <path d="${shaft+head}" stroke="white" stroke-width="3"/>
    ${rule.name === "NOT" ? `<circle cx="${cx}" cy="${cy}" r="3.5" fill="#080808" stroke-width="2"/>` : ""}
  </g>`;
}

// A single function can occupy the centre, leaving room for the actual paths.
// Keep outputs centred even when the same edge also supplies an input.
function centralGate(rule: Output, outputs: number[], focus: number) {
  let svg = "";
  for (const d of dirs) {
    const incoming = rule.mask & (1 << d);
    const outgoing = outputs.includes(d);
    if (!incoming && !outgoing) continue;
    let strokes = "";
    if (incoming) {
      const x = outgoing ? -16 : 0;
      strokes += `M${x} -37V-18 M${x-5} -31L${x} -24L${x+5} -31`;
    }
    if (outgoing) strokes += "M0 -16V-33 M-6 -25L0 -33L6 -25";
    svg += `<g transform="rotate(${90*d})">${line(strokes)}</g>`;
  }
  const label = symbols[rule.name];
  svg += `<rect x="-20" y="-18" width="40" height="36" rx="4" stroke-width="1.4" stroke="${outputs.includes(focus) ? "white" : "#a1abb1"}" fill="#080808"/>
    <g fill="white" stroke="none">
      <text y="-1" font-size="17.5">${label}</text>
      <text y="13" font-family="monospace" font-size="14">${rule.name}</text>
    </g>`;
  return svg;
}

// The four inputs use the board axes even on a rotated output.
const inputArrows = [
  "M0 -19V-11 M-3 -14.5L0 -11L3 -14.5",
  "M19 0H11 M14.5 -3L11 0L14.5 3",
  "M0 19V11 M-3 14.5L0 11L3 14.5",
  "M-19 0H-11 M-14.5 -3L-11 0L-14.5 3",
];
const edgeHighlights = ["M-24 -45h48", "M45 -24v48", "M-24 45h48", "M-45 -24v48"];
function pins(mask: number, highlight = false) {
  const parts = highlight ? edgeHighlights : inputArrows;
  const strokes = parts.filter((_,d) => mask & (1 << d)).join(" ");
  if (!strokes) return "";
  return `<path d="${strokes}" stroke="black" stroke-width="${highlight ? 7 : 5}"/>
    <path d="${strokes}" stroke="#84d3ff" stroke-width="${highlight ? 3.5 : 2.4}"/>`;
}

export function outputAt(x: number, y: number) {
  const side = Math.abs(x) > Math.abs(y) ? (x < 0 ? 3 : 1) : (y < 0 ? 0 : 2);
  const [cx,cy] = position(side, 25);
  return Math.max(Math.abs(x-cx), Math.abs(y-cy)) <= 14 ? side : -1;
}

// Rotate each source edge to the top. A positive offset points clockwise.
// Only a real output reserves the centre. Straight and return routes stay
// inside the turns, and reciprocal through routes keep separate lanes.
export function inputOffsets(targets: number, output: boolean, reciprocal: boolean) {
  const turnLeft = !!(targets & 8), turnRight = !!(targets & 2);
  const back = !!(targets & 1), straight = !!(targets & 4);
  const offsets = [0, 0, 0, 0];
  if (output) {
    if (straight) offsets[2] = turnRight && !turnLeft && !back && !reciprocal ? -13 : 13;
    if (back) offsets[0] = turnLeft && !turnRight && !straight ? 13 : -13;
  }
  const inner = output || straight;
  if (turnLeft) offsets[3] = offsets.includes(-13) ? -26 : inner || turnRight ? -18 : 0;
  if (turnRight) offsets[1] = offsets.includes(13) ? 26 : inner || turnLeft ? 18 : 0;
  return offsets;
}

function inputPath(x: number, turn: number, buffer: boolean) {
  const start = "M" + x + " -48 ";
  if (turn === 0) {
    return start + (buffer ? `V-33 C${x} -22 0 -22 0 -33` : `V-38 Q${x} -34 ${Math.sign(x)*4} -30`);
  }
  if (turn === 2) {
    if (!x) return start + "V" + (buffer ? 33 : 20);
    return start + (buffer ? `V10 C${x} 20 0 20 0 33` : `V10 Q${x} 17 ${Math.sign(x)*4} 20`);
  }
  const side = turn === 1 ? 1 : -1;
  if (buffer) {
    const radius = 33 - Math.abs(x);
    return start + `V-${radius} Q${x} 0 ${33*side} 0`;
  }
  return start + `V-22 Q${x} -12 ${25*side} -5`;
}

function detailDiagram(tables: number[], rules: Output[], outputs: number[], focus: number) {
  const active = outputs.includes(focus);
  const order = active ? [...outputs.filter(d => d !== focus), focus] : outputs;
  const lanes = dirs.map(src => {
    let targets = 0;
    for (const dst of outputs) {
      if (rules[dst].mask & (1 << src)) targets |= 1 << ((dst - src + 4) % 4);
    }
    return inputOffsets(targets, outputs.includes(src), !!(rules[src].mask & (1 << (src ^ 2))));
  });
  const custom = [...new Set(outputs.filter(d => rules[d].name === "LUT").map(d => tables[d]))];
  let routes = "", gates = "";
  for (const d of order) {
    const rule = rules[d];
    const buffer = rule.name === "BUF";
    const opacity = active && focus !== d ? .23 : 1;
    for (const src of dirs) {
      if (!(rule.mask & (1 << src))) continue;
      const turn = (d - src + 4) % 4;
      const x = lanes[src][turn];
      const path = inputPath(x, turn, buffer);
      routes += `<g data-input="${src}" data-target="${d}" transform="rotate(${90*src})" opacity="${opacity}" color="var(--in${src},${inputColor.wireOff})">
        <path d="${path}" stroke="#080808" stroke-width="4.2"/>
        <path d="${path}" stroke="currentColor"/>
        <path d="M${x-3} -42h6l-3 6Z" fill="currentColor"/></g>`;
    }
    const [x,y] = position(d, 25);
    const index = custom.indexOf(tables[d]);
    const suffix = index >= 0 && custom.length > 1 ? "₁₂₃₄"[index] : "";
    const label = symbols[rule.name] + suffix;
    gates += `<g data-output="${d}" opacity="${opacity}">
      <g transform="rotate(${90*d})" color="var(--out${d},${outputColor.wireOff})">
        <path d="M-6 -48H6V-43H-6Z" fill="#080808"/>
        <path d="M0 -31V-44" stroke="currentColor" stroke-width="2.4"/>
        <path d="M-4 -41H4L0 -48Z" fill="currentColor"/>
      </g>`;
    if (!buffer) gates += `<g transform="translate(${x} ${y})">
        <rect x="-10" y="-9" width="20" height="18" rx="2.5" fill="#080808" stroke="${focus === d ? "white" : "#9ca6ab"}" stroke-width=".8"/>
        ${rule.name === "NOT" ? `<g transform="translate(0 -3.2) rotate(${90*d}) scale(.77)" stroke="white" stroke-width="1.2">
          <path d="M-4 3H4L0 -4Z"/><circle cy="-5.5" r="1.5"/></g>`
          : `<text y="-1" font-size="8.5" fill="white">${label}</text>`}
        <text y="6.6" font-family="monospace" font-size="6" fill="#e1e6eb">${rule.name}</text>
      </g>`;
    gates += "</g>";
  }
  return `<svg aria-hidden="true" viewBox="-50 -50 100 100" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" font-family="sans-serif" font-weight="bold" text-anchor="middle">${routes}${gates}</svg>`;
}

// Classify the actual truth tables, including values entered as raw bits.
export function glyph(tables: number[], known: ReadonlyMap<number, Rule>, focus = -1, detailed = false) {
  const rules = tables.map(v => describe(v, known));
  const outputs = dirs.filter(d => tables[d] !== 0);
  const description = rules.map((r,d) => sides[d]+"出力 = "+r.expression).join("\n");
  if (!outputs.length) return {image:"", description};
  if (detailed) return {image:"", description, diagram:detailDiagram(tables, rules, outputs, focus)};
  let svg = "";
  const first = outputs[0];
  const shared = rules[first].mask !== 0 && outputs.every(d =>
    tables[d] === tables[first] && !(rules[first].mask & (1 << d)));
  if (outputs.every(d => isWire(rules[d]))) {
    const sources = outputs.map(d => Math.log2(rules[d].mask));
    const fan = sources.length > 1 && sources.every(s => s === sources[0]) && !outputs.includes(sources[0]);
    if (fan) {
      svg += line("M"+point(sources[0],31)+" L0 0 "+outputs.map(d => "M0 0 L"+point(d,28)+arrow(d)).join(" "));
      svg += '<circle r="5" fill="white"/>';
    } else {
      outputs.forEach((d,i) => {
        const src = sources[i];
        const reciprocal = outputs.includes(src) && rules[src].mask === 1 << d;
        if (src > d && reciprocal) return;
        svg += path(src, d, reciprocal);
      });
    }
    outputs.forEach(d => {
      if (rules[d].name === "NOT") {
        svg += '<circle transform="rotate('+90*d+')" cy="-13" r="5" fill="#080808" stroke-width="3"/>';
      }
    });
  } else if (outputs.length === 1 || shared) {
    svg = centralGate(rules[first], outputs, focus);
  } else {
    const custom = [...new Set(outputs.filter(d => rules[d].name === "LUT").map(d => tables[d]))];
    const focused = outputs.includes(focus);
    for (const d of outputs) {
      const [x,y] = position(d,25);
      if (isWire(rules[d])) {
        svg += wireIcon(rules[d], d, x, y);
      } else {
        const index = custom.indexOf(tables[d]);
        const suffix = index >= 0 && custom.length > 1 ? "₁₂₃₄"[index] : "";
        const label = symbols[rules[d].name] + suffix;
        svg += text(label, x, y, label.length === 1 ? 20 : 14);
        if (!focused || d === focus) {
          svg += '<g transform="translate('+x+' '+y+')">'+pins(rules[d].mask)+'</g>';
        }
      }
    }
    if (focused) {
      const [x,y] = position(focus,25);
      svg += '<rect x="'+(x-21)+'" y="'+(y-21)+'" width="42" height="42" stroke-width="1.5"/>';
      if (!isWire(rules[focus])) svg += pins(rules[focus].mask, true);
    }
  }
  const image = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" fill="none" stroke="#eee" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" font-family="sans-serif" font-weight="bold" text-anchor="middle">'+svg+'</svg>';
  return {image:'url("data:image/svg+xml,'+encodeURIComponent(image)+'")', description};
}
