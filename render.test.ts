import { paintSegments, segmentAtlas, segmentSize } from "./segments.ts";
import { connectedSignals, connections, portConnections, type Port } from "./ports.ts";
import { splitLabels, labelSuffix } from "./analyzer.ts";
import { moved, ProbeWindow, readAnalyzer, triggered, sampleLimit, Samples, WaveView } from "./analyzer.ts";
import { runFrame, speedPosition, speedValue, workerBudget } from "./speed.ts";
import { FrameRates } from "./rates.ts";
import { AudioPacer, TickPacer, timebase } from "./timebase.ts";
import { createCircuit } from "./circuit.ts";
import { changePitch, fitPitch, normal, maximum, minimum, pitchFromLog, scaleText, trackMax, trackMin, visibleTrack } from "./zoom.ts";
import { overviewPixels } from "./paint.ts";
import { fullSizeMap, reducedPixels } from "./overview.ts";
import { glyph, inputOffsets, outputAt } from "./glyph.ts";
import { fromLut, update, type Rule } from "./editor.ts";
import { loadLut, U, L, D, R } from "@neknaj/ncg2dlut-wat";

function check(ok: boolean, label: string) {
  if (!ok) throw new Error(label);
}

// A probe can supply several directions. Compare delayed replay with
// immediate recording, including short frames after a full ring wrap.
for (const stride of [0,1,3,64]) {
  const window=new ProbeWindow(new Uint16Array(2*stride));
  const actual=new Samples(), direct=new Samples(), input=new Samples(), held=new Samples();
  let tick=0;
  for (const blocks of [[1],[63,64],[384,128],[256,255,2],[513,9],[1,64,1026],[0],[1]]) {
    window.clear();
    const level=tick%2;
    const slot=stride-1;
    for (const n of blocks) {
      const bytes=new Uint8Array(n*stride);
      for (let i=0;i<n;i++,tick++) {
        const high=Number(tick%7===2 || tick%11===7);
        if (stride) bytes[i*stride+slot]=high ? 13 : 9;
        direct.record(high);
        held.record(level);
      }
      window.append(n,bytes);
    }
    if (stride) {
      window.replay(actual,slot,4);
      check(actual.length===direct.length && actual.snapshot().every((v,i)=>v===direct.at(i)),
        "capture retains every sampled tick");
    }
    window.replay(input,undefined,level);
    check(input.length===held.length && input.snapshot().every((v,i)=>v===held.at(i)),
      "held inputs with or without output probes");
  }
}

// Repeating the same complete window should preserve the rendered trace.
// A paused edit and a short frame must still use the most recent tick.
{
  const window=new ProbeWindow(Uint16Array.of(1,1));
  const samples=new Samples();
  const values=Uint8Array.from({length:sampleLimit},(_,i)=>i%2 ? 8 : 0);
  window.append(sampleLimit,values);
  window.replay(samples,0,8);
  const revision=samples.revision;
  window.replay(samples,0,8);
  check(samples.revision===revision && samples.at(0)===0 && samples.at(-1)===1,
    "identical probe replay preserves revision");
  window.append(1,Uint8Array.of(0));
  window.replay(samples,0,8);
  check(samples.revision===revision+1 && samples.at(0)===1 && samples.at(-1)===0,
    "rolling a full window by a single tick");
  samples.record(1,true);
  window.clear();
  window.append(1,Uint8Array.of(0));
  window.replay(samples,0,8);
  check(samples.at(0)===0 && samples.at(-2)===1 && samples.at(-1)===0,
    "paused edit and append after complete replay");
  window.append(sampleLimit-1,new Uint8Array(sampleLimit-1));
  window.replay(samples,undefined,1);
  const held=samples.revision;
  window.replay(samples,undefined,1);
  samples.record(1);
  check(samples.revision===held && samples.snapshot().every(bit=>bit===1),
    "repeated held input over a complete window");
  window.replay(samples,0,8);
  check(samples.revision===held+1 && samples.snapshot().every(bit=>bit===0),
    "switch from a held input to a sampled constant");
}

// The first matching edge can precede the final 512 simulation ticks.
// Compare both the watched channel and an unrelated channel against
// a tick-by-tick capture. The watched cell is not the first probe.
for (const edge of ["r","f","b"]) for (const after of [0,1,63,64,320,511]) {
  for (const transition of [0,1,63,64,511,512,517,1530,2048]) {
    const window=new ProbeWindow(Uint16Array.of(1,1,2,1,3,1));
    const initial=edge==="f" ? 1 : 0;
    const watch={slot:1,mask:8,edge,previous:initial,after};
    window.clear(watch);
    const expected=[new Samples(),new Samples()];
    let t=0;
    for (const count of [1,63,64,390,1,516,507]) {
      const bytes=new Uint8Array(3*count);
      for (let i=0;i<count;i++,t++) {
        const sample=initial ^ Number(t>=transition && (t-transition)%3===0);
        bytes[3*i+1]=sample ? 15 : 7;
        bytes[3*i+2]=t%7;
        if (t<=transition+after) {
          expected[0].record(sample);
          expected[1].record(Number((t%7 & 4)!==0));
        }
      }
      window.append(count,bytes);
    }
    const age=transition<t ? t-transition-1 : undefined;
    check(window.trigger?.age===age,"trigger time across probe blocks");
    for (let c=0;c<2;c++) {
      const actual=new Samples();
      window.replay(actual,c+1,c ? 4 : 8);
      check(actual.length===expected[c].length &&
        actual.snapshot().every((value,i)=>value===expected[c].at(i)),"post-trigger history");
    }
    window.clear();
    check(!window.trigger,"capture clears its trigger");
  }
}
// Falling before the first block ends must arm the next rising edge.
{
  const capture=new ProbeWindow(Uint16Array.of(1,1));
  capture.clear({slot:0,mask:1,edge:"r",previous:1,after:0});
  capture.append(2,Uint8Array.of(1,0));
  check(capture.trigger?.previous===0 && capture.trigger.age===undefined,"opposite edge");
  capture.append(3,Uint8Array.of(1,0,1));
  check(capture.trigger?.age===2,"first edge at block boundary");
}

const meter = new FrameRates();
const baseline = 2 ** 32 + 12;
meter.reset(baseline, 100);
meter.present(baseline, 101);
meter.present(baseline + 5, 120);
meter.present(baseline + 7, 120);
meter.present(baseline + 7, 130);
meter.present(baseline + 11, 200);
const measured = meter.sample(1350)!;
check(measured.fps === 1.6 && measured.tps === 8.8 && measured.perFrame === 5.5,
  "coalesce presented ticks, exclude redraws and divide by wall time");
const idle = meter.sample(2350)!;
check(idle.fps === 0 && idle.tps === 0 && idle.perFrame === undefined, "no frames during idle window");
meter.present(baseline + 17, 2500);
meter.reset(0, 2700);
meter.present(1, 3200);
meter.present(2, 3700);
const slow = meter.sample(3700)!;
check(slow.fps === 2 && slow.tps === 2 && slow.perFrame === 1, "fresh sample after reset at 500 ms/tick");

for (const [interval, expected] of [[6,4],[10,5],[12,6],[16,8],[33,8]]) {
  const budget=workerBudget();
  check(budget(0,false)===4,"worker starts with the short allowance");
  let ms=0;
  for (let n=1;n<=20;n++) ms=budget(n*interval,false);
  check(ms===expected,"automatic worker allowance respects the display cadence");
  check(budget(21*interval,true)===Math.max(4,expected-2),"back off after a late frame");
  check(budget(22*interval,true)===4,"a busy worker returns to the short allowance");
  for (let n=23;n<=42;n++) ms=budget(n*interval,false);
  check(ms===expected,"recover after a transient slowdown");
  check(budget(42*interval+1000,false)===4,"restart after a hidden-tab pause");
}
const period = timebase(62.5, "ns");
for (const limit of [0,1,2,7,32,128,513,65535]) {
  const blocks:number[]=[];
  const done=runFrame(limit,64,4,n=>blocks.push(n),()=>0);
  check(done===limit && blocks.reduce((a,b)=>a+b,0)===limit &&
    blocks.every(n=>Number.isInteger(n) && n>=1 && n<=64), "bounded event batch");
}
for (const cost of [0.25,0.5,1,3,12]) {
  let elapsed=0;
  const done=runFrame(4096,16,4,n=>{elapsed+=cost*n;},()=>elapsed);
  check(done===Math.max(1,Math.floor(4/cost)), "restart time estimate at frame boundary");
}
check(period.ps === 62500 && period.hz === 16000000 && period.key === "ns-62_5", "decimal period");
check(timebase(125, "us").hz === timebase(8000, "hz").hz, "period units");
for (const [value, unit] of [[-1,"ns"],[0,"ms"],[1001,"ms"],[0.9,"ns"],[1.5,"hz"],[NaN,"us"]] as const) {
  let rejected = false;
  try { timebase(value, unit); } catch { rejected = true; }
  check(rejected, "bad timebase");
}
const paced = new TickPacer(8192);
let total = 0;
for (let i=0; i<=600; i++) {
  const ticks = paced.limit(i * 1000 / 60);
  total += ticks;
  paced.consume(ticks);
}
check(Math.abs(total - 81920) <= 1 && paced.limit(16000) <= 820, "fractional ticks and bounded catch-up");
paced.reset();
check(paced.limit(17000) === 0, "reset tick credit");
const audio = new AudioPacer();
audio.reset(0);
const slowed = audio.rate(0.1, 0.05, 0);
check(slowed >= 0.45 && slowed <= 0.5, "audio slows under load");
check(audio.rate(0.4, 0.21, 0.12) > slowed, "audio speed recovers");
check(audio.rate(0.5, 0.22, 0) === 0.25 && audio.rate(1.5, 0.22, 0) === 1, "pitch compensation limits and resume");
// Compare the exact visible suffix across wrap, zoom, paused edits, and reset.
{
  const history = new Samples();
  const view = new WaveView();
  let last = "";
  function checkView(count:number) {
    const expected = history.snapshot().slice(-count).join("");
    check(view.update(history,count)===(last!==expected),"visible waveform revision");
    check(view.values.subarray(0,view.length).join("")===expected,"visible waveform samples");
    last=expected;
  }
  checkView(32);
  for (let i=0;i<sampleLimit+37;i++) {
    history.record(i&1);
    checkView(32);
  }
  history.record(1);
  history.record(0);
  checkView(32); // Same phase after one period.
  history.record(1);
  checkView(32);
  history.record(0,true);
  checkView(32);
  for (const n of [4,8,17,511,512,16]) checkView(n);
  history.clear();
  checkView(16);
  history.record(0);
  checkView(16);
}

const samples = new Samples();
const aliases = new Map([["iL3","TX!!:a+b&1"],["o1-3R","信号!"]]);
const parsed = splitLabels("1.32" + labelSuffix(aliases));
check(parsed.base === "1.32" && [...aliases].every(([k,v])=>parsed.labels.get(k)===v),"signal label round trip");
for (let d=0;d<4;d++) {
  const wire = connections(0x2222222200000000n,d);
  check(wire.input === (d===3) && wire.output === (d===1),"left input, right output");
  const high = connections(0xffffffffffffffffn,d);
  check(!high.input && high.output, "constant output");
  for (let n=0;n<65536;n++) {
    // All Boolean functions of four inputs projected onto one output.
    const bit=n%4;
    let lut=0n;
    for(let row=0;row<16;row++) if(n&(1<<row)) lut|=1n<<BigInt(4*row+bit);
    const mask=1<<d;
    let used=false;
    for(let row=0;row<16;row++) if(((n>>row)^(n>>(row^mask)))&1) used=true;
    const got=connections(lut,d);
    check(got.input===used && got.output===(n!==0 && bit===d),"port dependency "+d+"/"+n);
  }
}
// Check incremental edits against an independent scan in physical pin
// order. Thin boards, corners and skipped edits have multiple affected pins.
for (const [width,height] of [[1,1],[1,15],[16,1],[18,29],[2049,513]]) {
  const board=await createCircuit(width,height);
  const ports: Pick<Port,"side"|"index">[]=[];
  for (let x=1;x<=width;x++) ports.push({side:"up",index:x});
  for (let y=1;y<=height;y++) ports.push({side:"left",index:y},{side:"right",index:y});
  for (let x=1;x<=width;x++) ports.push({side:"down",index:x});
  const signals=connectedSignals(board,ports);
  const values=[0xfedcba9876543210n,0n,0xffffffffffffffffn,0x2222222200000000n,0x1248421881248421n];
  let previous="";
  for (let i=0;i<80;i++) {
    const x=[1,width,1,width,1+i%width,1,1+i%width][i%7];
    const y=[1,1,height,height,1,1+i%height,1+i%height][i%7];
    board.setLut(x,y,values[i%values.length]);
    if (i%9===0) continue;
    const expected:number[]=[];
    ports.forEach(({side,index},pin)=>{
      const {input,output}=portConnections(board,side,index);
      if(input) expected.push(2*pin);
      if(output) expected.push(2*pin+1);
    });
    check(signals.sync()===(expected.join()!==previous),"detect changed boundary signals");
    check(!signals.sync() && signals.slots.join()===expected.join(),"maintain I/O page order");
    previous=expected.join();
  }
  board.dispose();
}

const reference: number[] = [];
for (let tick = 0; tick < 3 * sampleLimit; tick++) {
  const value = Number(tick % 7 < 2);
  samples.record(value);
  reference.push(value);
  if (reference.length > sampleLimit) reference.shift();
  if (tick % 5 === 0) {
    samples.record(1 - value, true);
    reference[reference.length - 1] = 1 - value;
  }
  check(samples.length === reference.length && samples.at(-1) === reference.at(-1) &&
    reference.every((v, i) => samples.at(i) === v), "wave history tick " + tick);
  if (tick % 37 === 0) check(samples.snapshot().every((v,i)=>v===reference[i]), "wave snapshot ring wrap");
}
samples.clear();
check(samples.at(0) === undefined && samples.at(-1) === undefined, "clear wave history");
samples.record(1, true);
check(samples.length === 1 && samples.at(-1) === 1 && samples.at(-2) === undefined, "first paused sample");
for (let i=1; i<sampleLimit; i++) samples.record(1);
const steady = samples.revision;
samples.record(1);
samples.record(1, true);
check(steady===samples.revision && samples.snapshot().length===sampleLimit, "steady window stays valid");
samples.record(0, true);
check(samples.revision!==steady && samples.at(-1)===0 && samples.at(-2)===1, "paused edit of steady window");
for (let i=1; i<sampleLimit; i++) samples.record(1);
check(samples.at(0)===0, "last tick of a pulse before it leaves the window");
samples.record(1);
check(samples.snapshot().every(v=>v===1), "last pulse left the window");
samples.clear();
samples.record(1);
check(samples.snapshot().length===1, "reset a steady window");

for (const n of [-65535, -256, -3, -1, 0, 1, 20, 500]) {
  check(speedValue(speedPosition(n)) === n, "speed round trip " + n);
}
check(speedValue(10) === 500 && speedValue(-20) === -65535, "speed bounds");
const analyzer = readAnalyzer("1.46.2-3.1.fsR.sR.sL.sD.o1-3R.sU.iL3", 8, 5);
check(analyzer.initial === 17 && analyzer.count === 46 && analyzer.follow && !analyzer.collapsed,
  "analyzer settings");
check(analyzer.edge === "f" && analyzer.source === "sR", "falling trigger");
check(moved(analyzer.order,"sU","sR").join() === "sU,sR,sL,sD,o1-3R,iL3", "move across columns");
const resized = readAnalyzer("1.46.2-3.0.riL3.sL.iL3.iU2.o1-3R.iU2", 8, 2);
check(resized.initial === undefined && !resized.source && resized.order.join() === "sL,iU2,sU,sR,sD",
  "discard out-of-range signals and duplicates");
check(readAnalyzer("bad", 8, 5).follow && readAnalyzer("1.32.1-2.0", 8, 5).follow,
  "malformed config fallback");
check(readAnalyzer("",8,5).followIO, "follow active I/O by default");
const ioSettings = readAnalyzer("1.32.1-1.1.riL2.aoR1.aiL2.iL3.p2", 8, 128);
check(ioSettings.followIO && ioSettings.page === 2 && ioSettings.source === "iL2" &&
  ioSettings.order.slice(0,3).join() === "oR1,iL2,iL3" && ioSettings.unpinned.size === 2 &&
  !ioSettings.unpinned.has("iL3"), "automatic I/O order, pins and page");
check(readAnalyzer("1.32.1-1.1.riL3",8,5).source === "iL3", "trigger on implicit I/O");
check(readAnalyzer("1.512.1-1.0.fext.iR2.iL1.t320",8,5).source === "ext", "trigger on any visible external input");
check(readAnalyzer("1.512.1-1.0.fiL3.t320",8,5).after===320 &&
  readAnalyzer("1.512.1-1.0.fiL3.t999",8,5).after===511, "post-trigger tick count");
const manual = readAnalyzer("1.32.1-1.5.riL3",8,5);
check(manual.follow && !manual.followIO && !manual.source, "independent automatic groups");
check(triggered("r",0,1) && !triggered("f",0,1) && triggered("f",1,0) && !triggered("r",1,0) &&
  triggered("b",0,1) && triggered("b",1,0) && !triggered("b",0,0) && !triggered("b",undefined,1),
  "edge trigger");

check(Math.abs(minimum / normal - 1e-5) < 1e-16 && scaleText(minimum / normal * 100) === "0.001", "zoom minimum");
check(trackMin === -5 && trackMax === 2 && pitchFromLog(-1) === 4.8 && pitchFromLog(1) === 480, "log endpoints");
check(visibleTrack(0).left === -1 && visibleTrack(-1).left === -2 && visibleTrack(-2).left === -3, "extend left");
for (let i = -500; i <= 200; i++) {
  const log = i / 100;
  const {left, right, showPercent} = visibleTrack(log);
  check(showPercent === (log >= -1 && log <= 1), "percent display from 10% through 1000%");
  check(left >= trackMin && right <= trackMax && left <= log && log <= right, "thumb visible");
  check(left <= -1 && right >= 1, "normal range remains visible");
  if (log > -1 && log < 1) check(left === -1 && right === 1, "hide unused decades");
  check(Math.abs(Math.log10(pitchFromLog(log) / normal) - log) < 1e-12, "zoom round trip");
}
const twice = changePitch(changePitch(normal, .5, 1), .5, 1);
check(Math.abs(twice - normal * 2) < 1e-9, "two clicks double the pitch");
check(changePitch(1, -1, 1) === 1 && changePitch(maximum, 1, 1) === maximum, "zoom bounds");
check(fitPitch(200, 100, 20, 40) === 2.45, "height-limited fit");

const known = new Map<number, Rule>([
  [0, {gate:"LOW", mask:0}], [U, {gate:"BUF", mask:1}], [R, {gate:"BUF", mask:2}],
  [D, {gate:"BUF", mask:4}], [L, {gate:"BUF", mask:8}],
]);
const icon = (...tables: number[]) => decodeURIComponent(glyph(tables, known).image);
check(!icon(0,0,0,0), "empty cell");
check(icon(0,0,L,0).includes("Q0 0") && !icon(0,L,0,0).includes("Q0 0"), "turn and straight");
check(icon(0,L,L,0).includes("circle") && !icon(0,L,U,0).includes("circle"), "junction and crossing");
for (const values of [[0,L,0,0], [0,0,L,0], [0,L,L,0], [U,0,0,0], [0,L,0,R]]) {
  const paths = [...icon(...values).matchAll(/<path d="([^"]+)" stroke="([^"]+)"/g)];
  check(paths.length === 2 && paths[0][1] === paths[1][1] &&
    paths[0][2] === "#000" && paths[1][2] === "#fff", "continuous black arrow outline");
}
const bothWays = icon(0,L,0,R);
check(bothWays.includes("L28 0") && bothWays.includes("L-28 0"), "both heads on reciprocal wire");
const mux = (U & L) | (~U & D);
const majority = (U & L) | (U & D) | (L & D);
const examples: [number, string, string][] = [
  [mux, "MUX", "?:"], [majority, "MAJ", "≥2"], [0x9121, "LUT", "ƒ"],
];
for (const [gate, value, label] of [
  ["AND", U & L, "∧"], ["OR", U | L, "∨"], ["XOR", U ^ L, "⊕"],
  ["NAND", ~(U & L) & 65535, "⊼"], ["NOR", ~(U | L) & 65535, "⊽"],
  ["XNOR", ~(U ^ L) & 65535, "⊙"],
] as const) {
  known.set(value, {gate, mask:9});
  examples.push([value, gate, label]);
}
for (const [value, name, symbol] of examples) {
  for (const tables of [[0,value,0,0], [0,value,0,value], [0,value,U,0]]) {
    const image = icon(...tables);
    check(image.includes(">"+symbol+"</text>"), "symbol for " + name);
    check(image.includes(">"+name+"</text>") === (tables.filter(Boolean).length === 1),
      "show gate name for a single result, retain independent labels for conflicting outputs");
    check(glyph(tables, known).description.includes(name), "tooltip for " + name);
  }
}
for (let d = 0; d < 4; d++) {
  const tables = [0,0,0,0];
  tables[d] = U & L;
  const svg = icon(...tables);
  const paths = [...svg.matchAll(/<g transform="rotate\((\d+)\)"><path d="([^"]+)" stroke="#000"/g)];
  const arrows = new Map(paths.map(([,angle,path]) => [Number(angle)/90, path]));
  for (let edge = 0; edge < 4; edge++) {
    const stroke = arrows.get(edge) ?? "";
    check(stroke.includes("-37V-18") === (edge === 0 || edge === 3), "arrows on referenced inputs");
    check(stroke.includes("M0 -16V-33") === (edge === d), "single centred output arrow");
  }
}
const sharedGate = icon(0, U | L, U | L, 0);
check(sharedGate.match(/>OR<\/text>/g)?.length === 1 &&
  sharedGate.match(/M0 -16V-33/g)?.length === 4, "one OR with two outlined output arrows");
check(icon(0x9121,0x1234,0,0x9121).includes("ƒ₂"), "distinct custom functions");

// Repeated functions must keep a separate label at every destination.
const nor = ~(U | L) & 65535, nand = ~(U & L) & 65535;
const positions = [[0,-25],[25,0],[0,25],[-25,0]];
for (const [src, input] of [U,R,D,L].entries()) {
  known.set(65535 ^ input, {gate:"NOT", mask:1 << src});
  for (const [dst, [x,y]] of positions.entries()) {
    for (const invert of [false, true]) {
      const mixed = [0,0,0,0];
      mixed[dst] = invert ? 65535 ^ input : input;
      mixed[(dst + 1) % 4] = nor;
      const svg = icon(...mixed);
      check(svg.includes(`translate(${x} ${y}) rotate(${90*dst})`), "arrow inside its output area");
      const shape = ["A5.5 5.5", "M10 3 H6", "M0 10 V-9", "M-10 3 H-6"][(src - dst + 4) % 4];
      check(svg.includes(shape) && svg.includes("<circle") === invert, "local turn and inversion");
      check(svg.match(/#84d3ff/g)?.length === 1 && svg.includes(">⊽<"), "input pins only on gate");
      const hovered = decodeURIComponent(glyph(mixed, known, dst).image);
      check(!hovered.includes("#84d3ff"), "no duplicate pins on wire hover");
    }
  }
}
for (let pattern = 0; pattern < 16; pattern++) {
  const values = positions.map((_, d) => pattern & (1 << d) ? nor : nand);
  const image = icon(...values);
  const labels = [...image.matchAll(/<text x="(-?\d+)" y="(-?\d+)"[^>]*>([^<]+)<\/text>/g)];
  check(labels.length === 4, "four independent gate labels");
  positions.forEach(([x,y], d) => {
    check(labels.some(([,u,v,name]) => +u === x && +v === y && name === (values[d] === nor ? "⊽" : "⊼")),
      "gate at output " + d);
  });
}

// Right NOR and bottom NAND share only the upper input.
const other = ~(U & R) & 65535;
known.set(other, {gate:"NAND", mask:3});
const shared = [0,nor,other,0];
const right = decodeURIComponent(glyph(shared, known, outputAt(25,0)).image);
const down = decodeURIComponent(glyph(shared, known, outputAt(0,25)).image);
check(right.includes("M-24 -45h48 M-45 -24v48") && !right.includes("M45 -24v48"), "right uses up and left");
check(down.includes("M-24 -45h48 M45 -24v48") && !down.includes("M-45 -24v48"), "bottom uses up and right");
check(right.includes("M0 -19V-11") && right.includes("M-19 0H-11") && !right.includes("M19 0H11"), "inward arrows on upper and left inputs");
check(down.includes("M0 -19V-11") && down.includes("M19 0H11") && !down.includes("M-19 0H-11"), "inward arrows on upper and right inputs");
check(outputAt(0,0) === -1 && outputAt(0,-25) === 0 && outputAt(-25,0) === 3, "output hit areas");

const diagram = (tables: number[], focus = -1) => glyph(tables, known, focus, true).diagram ?? "";
const api = await loadLut();
const xnor = ~(U ^ L) & 65535;
const rules = fromLut(api.composeLut({up:0,right:xnor,down:0,left:0}), api);
check(rules[1].gate === "XNOR" && rules[1].mask === 9, "classify imported XNOR");
check(update(rules, {type:"gate",bit:1,gate:"LUT"})[1].mask === xnor, "XNOR truth table");
for (let bit = 0; bit < 4; bit++) {
  const blank = fromLut(0n, api);
  const opposite = 1 << (bit ^ 2);
  for (const gate of ["BUF","NOT","OR","AND","XNOR"] as const) {
    const next = update(blank, {type:"gate", bit, gate});
    check(next[bit].mask === opposite, "default to the opposite input");
  }
  const custom = update(blank, {type:"lut", bit, value:U ^ L});
  const selected = update(custom, {type:"gate", bit, gate:"OR"});
  check(selected[bit].mask === 9, "retain LUT input dependencies");
  const single = update(selected, {type:"gate", bit, gate:"BUF"});
  check(single[bit].mask === ([8,8,1,1][bit]), "prefer straight or turn to return");
}
for (let targets = 1; targets <= 15; targets++) {
  for (const output of [false, true]) for (const reciprocal of [false, true]) {
    if (!output && ((targets & 1) || reciprocal)) continue;
    const offsets = inputOffsets(targets, output, reciprocal);
    const used = offsets.filter((_, i) => targets & (1 << i));
    if (output) used.push(0);
    if (used.length === 1) check(used[0] === 0, "single arrow centred");
    used.sort((a,b) => a-b);
    check(used.every((x,i) => !i || x - used[i-1] >= 12), "clear arrow spacing");
    if (targets & 8) check(used[0] === offsets[3], "left turn leftmost");
    if (targets & 2) check(used.at(-1) === offsets[1], "right turn rightmost");
    if (reciprocal && (targets & 4)) check(offsets[2] > 0, "separate reciprocal lanes");
  }
}
const branches = (svg: string) => [...svg.matchAll(/data-input="(\d)" data-target="(\d)"/g)]
  .map(([,src,dst]) => src + dst).sort().join();
check(branches(diagram(shared)) === "01,02,12,31", "shared upper input branches to both gates");
check(branches(diagram(shared, 1)) === branches(diagram(shared, 2)), "focus preserves circuit");
check(diagram(shared).includes(">NOR<") && diagram(shared).includes(">NAND<"), "detailed gate names");
const direct = diagram([0,L,U,0]);
check(!direct.includes("<text") && !direct.includes("<rect") && branches(direct) === "02,31",
  "direct routes without buffer labels");
check(!diagram([0,0,0,0]) && !branches(diagram([65535,0,0,0])), "no inputs for constants");
for (let mask = 1; mask <= 15; mask++) {
  const parity = [U,R,D,L].reduce((bits, src, i) => mask & (1 << i) ? bits ^ src : bits, 0);
  const svg = diagram(Array(4).fill(parity));
  const expected: string[] = [];
  for (let src = 0; src < 4; src++) {
    if (mask & (1 << src)) for (let dst = 0; dst < 4; dst++) expected.push(String(src) + dst);
  }
  check(branches(svg) === expected.join(), "exact LUT dependencies for mask " + mask);
  check(svg.match(/data-output=/g)?.length === 4, "one arrow per active output");
}

const circuit = await createCircuit(5, 3);
const pixels = new Uint32Array(15);
const bytes = new Uint8Array(pixels.buffer);
const color = (i: number) => bytes.slice(4*i, 4*i + 4).join();
circuit.setInput("left", 1, true);
circuit.setInput("right", 3, true);
circuit.setLut(5, 3, 0xffffffffffffffffn);
check(circuit.editedCell===14,"edited cell uses the unpadded layout index");
check(overviewPixels(circuit, pixels) && color(0) === "8,8,8,255" && color(14) === "122,122,122,255", "ghost cells and inactive LUT");
check(!overviewPixels(circuit, pixels), "unchanged frame");
circuit.step();
check(overviewPixels(circuit, pixels) && color(14) === "255,160,32,255", "buffer swap");
const revision = circuit.layoutRevision;
circuit.setLut(5, 3, 0n);
circuit.reset();
check(circuit.layoutRevision > revision && overviewPixels(circuit, pixels) && color(14) === "8,8,8,255", "clear LUT and reset");

// Compare the reduced map and the uploaded region to a cell-by-cell projection.
{
  check(!fullSizeMap(2048,2048,.49,2) && fullSizeMap(2048,2048,.5,2), "subpixel map selection at high DPI");
  check(!fullSizeMap(2049,2048,2,1), "limit full-board textures");
  const width = 23, height = 16, stride = width + 2;
  const view = {x:3, y:2, cols:17, rows:11}, w = 7, h = 5;
  const source = {width, states:new Uint8Array(stride*(height+2)), occupied:new Uint8Array(width*height),
    initialLow:false, occupiedSites:undefined as Set<number> | undefined,
    stateRevision:0, layoutRevision:0, editedCell:undefined as number | undefined,
    changes:undefined as Uint32Array | undefined};
  const output = new Uint32Array(w*h), displayed = new Uint32Array(w*h);
  const paint = reducedPixels(source, view, w, h, output);
  const palette = new Uint32Array(Uint8Array.of(8,8,8,255,122,122,122,255,255,160,32,255).buffer);
  const cell = (x:number, y:number) => (y+view.y)*width + x+view.x;
  const state = (i:number) => i + 2*Math.floor(i/width) + stride+1;
  // Two verified phases share a projection only if the visible pixels
  // match. An edit, a new snapshot or a reset invalidates that mapping.
  {
    const a=source.states.slice(), b=a.slice();
    a[state(cell(0,0))]=1;
    b[state(cell(16,10))]=1;
    const model={...source,phaseKey:undefined as object | undefined,occupied:source.occupied.slice()};
    const pixels=new Uint32Array(w*h);
    const render=reducedPixels(model,view,w,h,pixels);
    function display(board:typeof a, paired=true) {
      model.phaseKey=paired ? board : undefined;
      model.states=board;
      model.stateRevision++;
      const expected=new Uint32Array(w*h);
      reducedPixels({...model,phaseKey:undefined},view,w,h,expected)();
      const dirty=render();
      check(pixels.every((value,i)=>value===expected[i]),"reduced phase pixels");
      return !!dirty;
    }
    check(display(a) && display(b) && display(a) && !display(a),"restore a previous projected frame");
    model.occupied[cell(0,0)]=1;
    model.layoutRevision++;
    check(display(b) && display(a) && display(b),"refresh both phases after an edit");
    const c=b.slice();
    c[state(cell(16,10))]=8;
    check(!display(c) && !display(b),"skip identical projected colours");
    b.fill(0);
    check(display(b,false),"resume non-periodic updates");
    model.initialLow=true;
    check(!display(b,false),"reset the phase cache");
  }
  for (const entries of [new Set<number>(), new Set([cell(-1,0),cell(0,0),cell(16,10)]), undefined]) {
    const loaded = {...source, initialLow:true, occupiedSites:entries,
      occupiedCount:entries?.size ?? width*height,
      occupied:source.occupied.slice().fill(entries ? 0 : 1)};
    if (entries) for (const i of entries) loaded.occupied[i]=1;
    const frame=new Uint32Array(w*h);
    const first=reducedPixels(loaded,view,w,h,frame);
    check(first()?.cols===w && !first(), "first LOW projection and stable frame");
    for (let i=0;i<frame.length;i++) {
      const used = !entries || (entries.size>0 && (i===0 || i===frame.length-1));
      check(frame[i]===palette[Number(used)], "full, empty and sparse initial pixels");
    }
    loaded.initialLow=false;
    loaded.states[state(cell(0,0))]=15;
    loaded.stateRevision++;
    loaded.changes=Uint32Array.of(cell(0,0)<<4|15);
    check(first()?.cols===1 && frame[0]===palette[2], "activity over a fast initial projection");
    loaded.states[state(cell(0,0))]=0;
    loaded.stateRevision++;
    loaded.changes=Uint32Array.of(cell(0,0)<<4);
    check(first()?.cols===1 && Number(frame[0])===palette[Number(!entries || entries.size>0)],
      "LOW restores the original projection");
  }
  function verify() {
    const dirty = paint();
    if (dirty) for (let y=dirty.y; y<dirty.y+dirty.rows; y++) {
      const start = y*w + dirty.x;
      displayed.set(output.subarray(start,start+dirty.cols),start);
    }
    const expected = new Uint8Array(w*h);
    for (let y=0; y<view.rows; y++) for (let x=0; x<view.cols; x++) {
      const i = cell(x,y), p = Math.floor(y*h/view.rows)*w + Math.floor(x*w/view.cols);
      expected[p] = Math.max(expected[p], source.states[state(i)] ? 2 : source.occupied[i]);
    }
    check(expected.every((v,i)=>displayed[i]===palette[v] && output[i]===palette[v]), "reduced map and dirty region");
    return dirty;
  }
  function change(...updates: [number,number][]) {
    source.initialLow=false;
    source.stateRevision++;
    source.changes = Uint32Array.from(updates, ([i,value]) => {
      source.states[state(i)] = value;
      return (i << 4) | value;
    });
    return verify();
  }
  source.states.fill(15);
  for (let y=0; y<view.rows; y++) source.states.fill(0,state(cell(0,y)),state(cell(view.cols,y)));
  const a = cell(0,0), b = cell(2,2), end = cell(16,10);
  function edit(i: number, value: number) {
    source.occupied[i]=value;
    source.editedCell=i;
    source.layoutRevision++;
    return verify();
  }
  source.occupied[b] = 1;
  verify();
  check(!verify(), "unchanged reduced map");
  check(!edit(a,1) && !edit(b,0), "another LUT shares the same pixel");
  check(edit(a,0)?.cols===1 && edit(b,1)?.rows===1, "single-pixel LUT update");
  check(!edit(cell(17,0),1), "offscreen LUT change");
  source.occupied[cell(9,5)]=1;
  source.layoutRevision++;
  check(edit(end,1)?.cols===w, "missed edit needs a full projection");
  edit(end,0);
  edit(cell(9,5),0);
  source.editedCell=undefined;
  check(!change([cell(-1,0),0],[cell(17,10),0]), "changes outside the viewport");
  change([a,1],[b,2]);
  check(!change([a,0]), "another active cell keeps the pixel lit");
  check(!change([b,0],[a,8]), "simultaneous falling and rising cells");
  change([a,0]);
  check(!change([a,1],[a,0]), "batched pulse ends LOW");
  check(change([a,0],[a,8])?.cols===1, "batched cell ends HIGH");
  check(change([a,2],[a,0])?.cols===1, "batched cell returns to LOW");
  const corner = change([end,15]);
  check(corner?.x===w-1 && corner.y===h-1 && corner.cols===1 && corner.rows===1, "last reduced pixel");
  source.states[state(end)] = 0;
  source.stateRevision++;
  change([a,1]); // Missed a revision: a partial update would leave the last pixel lit.
  source.occupied[b] = 0;
  source.occupied[cell(12,8)] = 1;
  source.layoutRevision++;
  check(verify()?.cols===w, "layout change without a step");
  source.states.fill(0);
  source.changes = undefined;
  source.stateRevision++;
  verify();
  source.initialLow=true;
  source.occupiedSites=new Set([cell(12,8),a,end,cell(-1,0),cell(17,10)]);
  for (const i of source.occupiedSites) source.occupied[i]=1;
  source.layoutRevision++;
  verify();
  change([end,1]);
  source.occupiedSites.delete(end);
  check(!edit(end,0), "a live output survives a LUT edit until the next tick");
  source.initialLow=true;
  source.states.fill(0);
  source.stateRevision++;
  verify(); // Reset can paint from the layout without reading the state.
  source.occupiedSites=undefined;
  source.editedCell=undefined;
  source.layoutRevision++;
  verify();
  const crop = new Uint32Array(view.cols*view.rows);
  const projectCrop = reducedPixels(source,view,view.cols,view.rows,crop);
  check(!!projectCrop() && crop.every((color,i) =>
    color===palette[source.occupied[cell(i%view.cols,Math.floor(i/view.cols))]]),
    "one-to-one layout projection uses the unpadded row stride and crop offset");
  check(!projectCrop(), "stable one-to-one layout");
  for (let i=0; i<300; i++) change([a,i%2]); // Reuse the per-pass visitation marks.
  for (let i=0; i<source.states.length; i++) source.states[i] = i%19===0 ? 1 : 0;
  source.changes = undefined;
  source.stateRevision++;
  verify();

  // Row summaries must give the same result as a full scan, including
  // boundaries between pixels and a crop that starts partway down the grid.
  {
    const flags=new Uint8Array(height);
    const region={x:0,y:1,cols:width,rows:height-1};
    const hinted={...source,activeRows:flags};
    const fast=new Uint32Array(w*h), slow=new Uint32Array(w*h);
    const renderFast=reducedPixels(hinted,region,w,h,fast);
    const renderSlow=reducedPixels(source,region,w,h,slow);
    for (let j=0;j<=height;j++) {
      flags.fill(0);
      source.states.fill(0);
      source.states[stride*2]=2;
      if (j<height) {
        flags[j]=1;
        source.states[(j+1)*stride+width]=8;
      }
      hinted.stateRevision=++source.stateRevision;
      renderFast(); renderSlow();
      check(fast.every((v,i)=>v===slow[i]), "row activity matches full scan");
    }
  }

  // In each scanline, light one cell per pixel. Then remove the
  // last pixel's only source and move it to the far corner of its
  // footprint. Adjacent HIGH ghosts must have no effect either way.
  for (const w of [3,7,12,23]) {
    const h=3, region={x:0,y:0,cols:width,rows:height};
    const sourceOn={...source,occupied:source.occupied.slice().fill(1),
      occupiedCount:width*height,states:source.states.slice().fill(15)};
    const pixels=new Uint32Array(w*h);
    const project=reducedPixels(sourceOn,region,w,h,pixels);
    const states=sourceOn.states;
    function verifyLine(off=-1,changed=true) {
      sourceOn.stateRevision++;
      check(!!project()===changed, "only repaint changed scanlines");
      check(pixels.every((v,i)=>v===palette[i===off ? 1 : 2]), "one illuminated cell per pixel");
    }
    for (let y=1;y<=height;y++) states.fill(0,y*stride+1,y*stride+width+1);
    for (let v=0;v<h;v++) for (let u=0;u<w;u++) {
      const x=Math.ceil(u*width/w)+1,y=Math.ceil(v*height/h)+1;
      states[y*stride+x]=4;
    }
    verifyLine();
    verifyLine(-1,false);
    states[(Math.ceil((h-1)*height/h)+1)*stride+Math.ceil((w-1)*width/w)+1]=0;
    verifyLine(w*h-1);
    states[height*stride+width]=8;
    verifyLine();
    for (let y=1;y<=height;y++) states.fill(0,y*stride+1,y*stride+width+1);
    sourceOn.stateRevision++;
    check(!!project() && pixels.every(v=>v===palette[1]),"occupied unlit scanlines");
    sourceOn.stateRevision++;
    check(!project(),"unchanged unlit scanlines");
  }

  // Check the last pixel at the physical right/bottom edge. Set all
  // ghosts HIGH to expose a read that bleeds into a neighbouring footprint.
  for (const cols of [1,2,3,4,5,7,8,9,15,16,17,23]) {
    const rows = 5, x = width-cols, y = height-rows;
    const region = {x,y,cols,rows};
    for (let w=1; w<=cols; w++) for (const h of [1,3,rows]) {
      const pixels = new Uint32Array(w*h);
      const project = reducedPixels(source,region,w,h,pixels);
      source.states.fill(15);
      for (let j=0; j<rows; j++) {
        const start=(j+y+1)*stride+x+1;
        source.states.fill(0,start,start+cols);
      }
      source.occupied.fill(0);
      source.layoutRevision++;
      for (let cell=-1; cell<cols*rows; cell++) {
        const i=cell%cols, j=Math.floor(cell/cols);
        const pos=(y+j+1)*stride+x+i+1;
        if (cell>=0) source.states[pos]=1<<(cell%4);
        source.stateRevision++;
        project();
        const lit=cell<0 ? -1 : Math.floor(j*h/rows)*w+Math.floor(i*w/cols);
        check(pixels.every((color,p)=>color===palette[p===lit ? 2 : 0]), "pixel extent with HIGH ghost cells");
        if (cell>=0) source.states[pos]=0;
      }
    }
  }
}

check(segmentSize(3.99, 1) === 1 && segmentSize(2, 2) === 4, "physical pixel threshold");
const rgba = new Uint8Array(segmentAtlas(4).buffer);
const pixel = (x: number, y: number) => rgba.slice((y*64+x)*4, (y*64+x+1)*4).join();
check(pixel(0,0) === "17,30,39,255" && pixel(1,1) === "39,28,7,255", "dim input and output");
check(pixel(0,4) === "82,186,255,255" && pixel(5,1) === "255,165,0,255", "bright input and output");
const area = {x: 2, y: 1, cols: 3, rows: 2, size: 4};
const frame = new Uint32Array(12 * 8);
const atlas4 = segmentAtlas(4);
circuit.setLut(4, 2, 0xaaaaaaaaaaaaaaaan);
circuit.setInput("right", 3, true);
circuit.setInput("down", 4, true);
circuit.step();
paintSegments(circuit, area, atlas4, frame);
for (let y = 0; y < area.rows; y++) for (let x = 0; x < area.cols; x++) {
  const cx = area.x + x + 1, cy = area.y + y + 1;
  const input = circuit.getInputs(cx, cy), output = circuit.getState(cx, cy);
  if (!input && !output) continue;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    check(frame[(4*y+j)*12+4*x+i] === atlas4[(4*input+j)*64+4*output+i], "viewport and ghost signals");
  }
}
for (let size = 4; size <= 48; size++) {
  const atlas = segmentAtlas(size);
  // A palette of 256 distinct bitmaps is necessary, but also check every
  // direction separately so a permutation of two signals cannot pass.
  const expected = [0,1,2,3,0,1,2,3];
  const seen = new Set<string>();
  for (let value = 0; value < 256; value++) {
    const sample: number[] = [];
    const start = ((value >> 4) * size * 16 + (value & 15)) * size;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const pos = y * size * 16 + x;
      if (atlas[start + pos] !== atlas[pos]) sample.push(y * size + x);
    }
    seen.add(sample.join());
    if (!value || value & (value - 1)) continue;
    const bit = Math.log2(value);
    check(sample.length > 0, "missing bit " + bit + " at size " + size);
    if (size === 4) {
      const active = [[5], [6], [10], [9], [0,1,2], [3,7,11], [13,14,15], [4,8,12]];
      check(sample.join() === active[bit].join(), "4px mask " + bit);
    }
    const middle = (size - 1) / 2;
    for (const index of sample) {
      const x = index % size - middle, y = Math.floor(index / size) - middle;
      check([-y,x,y,-x][expected[bit]] === Math.max(Math.abs(x),Math.abs(y)), "direction " + bit);
    }
  }
  check(seen.size === 256, "8 signals distinguishable at " + size);
}
