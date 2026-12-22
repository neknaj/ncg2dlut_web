import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "./public/rs-simd/events.js";
import decode, {Ps2, Raster, Speaker, SpiMonitor, Strip, Terminal, TextLcd} from "./decoder/pkg/decoder.js";
import {createCircuit} from "./circuit.ts";
import {fixtures, openExample} from "./examples.ts";
import {ProbeWindow, Samples} from "./analyzer.ts";
import {readIO} from "./io-config.ts";
import {outputBatch} from "./io-samples.ts";

for (const [load,path] of [[init,"public/rs-simd/events"],[decode,"decoder/pkg/decoder"]]) {
  await load({module_or_path:await readFile(new URL("./"+path+"_bg.wasm",import.meta.url))});
}

function receiver({kind,opts:o}) {
  switch (kind) {
    case "uart": return new Terminal(o.bit);
    case "spi": return new SpiMonitor(o.mode,!!o.lsb);
    case "lcd": return new TextLcd();
    case "ws2812b": return new Strip(o.n,o.hi,o.low);
    case "spk": return new Speaker(8192,48000,4,!!o.dac);
    case "vga": {
      const screen=new Raster();
      screen.rgb(o.r,o.g,o.b,!!o.dac);
      return screen;
    }
    case "dvi": return new Raster();
    default: throw new Error(kind);
  }
}

function pins(circuit) {
  const ports=new Map();
  for (const side of ["up","right","down","left"]) {
    const n=side==="up" || side==="down" ? circuit.width : circuit.height;
    for (let index=1;index<=n;index++)
      ports.set(side[0].toUpperCase()+index,{side,index,output:circuit.outputReader(side,index)});
  }
  return ports;
}

// Feed the same real examples through WAT one tick at a time and through
// the Rust event engine in varying batches, including hidden instruments.
for (const id of ["uart","spi","lcd","neopixel","scale","vga","rgb565","dvi"]) {
  const {design:{width,height,luts},io}=openExample(id);
  const circuit=await createCircuit(width,height,EventCircuit);
  const wat=await createCircuit(width,height);
  const ports=pins(circuit);
  const device=readIO(io,ports).items[0];
  const method=device.kind==="vga" || device.kind==="dvi" ? device.kind : "sample";
  const bulk=method==="sample" ? "samples" : method+"_samples";
  const actual=receiver(device), expected=receiver(device);
  try {
    for (const b of [wat,circuit]) luts.forEach((lut,i)=>b.setLut(i%width+1,Math.floor(i/width)+1,lut));
    const active=[{device,unit:{samples:actual[bulk].bind(actual)}}];
    const base=new ProbeWindow(Uint16Array.of(1,1));
    const plan=outputBatch(active,base);
    assert(plan && plan.history);
    assert.deepEqual(plan.points.slice(0,2),base.points);
    const signal=new Samples(), observed=new Samples();
    const frame=fixtures().find(x=>x.id===id).frame;
    const end=frame ? 3*frame+200 : 2049;
    let output=false;
    for (let tick=0;tick<end;) {
      const n=Math.min(tick ? 1+tick%64 : 1,end-tick);
      for (let k=0;k<n;k++) {
        wat.step();
        let word=0;
        device.pins.forEach((pin,i)=>{if (pin && wat.getOutput(pin.side,pin.index)) word|=1<<i;});
        expected[method](word);
        signal.record(wat.getState(1,1)&1);
      }
      if (!tick) {
        circuit.step(); // Compile the edited layout on the first tick.
        const values=new Uint8Array(plan.points.length/2);
        for (let i=0;i<values.length;i++) values[i]=circuit.getState(plan.points[i*2],plan.points[i*2+1]);
        plan.append(1,values);
      } else plan.append(n,circuit.stepSamples(n,plan.points));
      const data=actual.take();
      assert.deepEqual(data,expected.take(),id+" at "+(tick+n));
      output ||= !!data.length;
      assert.equal(actual.period?.(),expected.period?.());
      tick+=n;
    }
    assert(output,id);
    plan.history.replay(observed,0,1);
    assert.deepEqual(observed.snapshot(),signal.snapshot(),id);
    assert.deepEqual(circuit.states,wat.states,id);
  } finally {
    actual.free();expected.free();circuit.dispose();wat.dispose();
  }
}

// Different outputs on a corner cell, repeated pins and unused MISO.
const one=await createCircuit(1,1);
try {
  const active=readIO("spi.sck-U1.mosi-R1.cs-D1~uart.tx-U1.bit-4",pins(one)).items.map(device=>({
    device,unit:{samples:(_,stride,pins)=>{assert.equal(stride,1);seen.push([...pins]);}}
  }));
  const seen=[];
  const plan=outputBatch(active);
  assert.deepEqual([...plan.points],[1,1]);
  assert.equal(plan.history,undefined);
  plan.append(1,Uint8Array.of(15));
  assert.deepEqual(seen,[[1,2,0,4],[1]]);
  const base=new ProbeWindow(plan.points);
  assert.equal(outputBatch(active,base).history,base);
  // While a Worker computes, the user disconnects SPI and replaces it
  // with a new decoder. Only the original UART receives the old reply.
  const allowed=new Set([active[1].unit]);
  const replacement={device:active[0].device,unit:{samples(){assert.fail("new device replayed old samples");}}};
  const original=active.shift();
  active.push(replacement);
  seen.length=0;
  plan.sample(Uint8Array.of(15,0),allowed);
  assert.deepEqual(seen,[[1]]);
  allowed.clear();
  plan.sample(Uint8Array.of(0),allowed);
  assert.equal(seen.length,1);
  active.pop();
  active.unshift(original);
  active[1].unit.drive=()=>{};
  assert.equal(outputBatch(active),undefined);
  delete active[1].unit.drive;
  active[1].device=readIO("uart.tx-U1.rx-L1.bit-4",pins(one)).items[0];
  assert.equal(outputBatch(active),undefined);
} finally {one.dispose();}

// An input driver may become active between two uses of the same probe plan.
// The circuit uses the same port for UART TX and RX. PS/2 only drives inputs.
const loopback=await createCircuit(3,1);
const terminal=new Terminal(3),keyboard=new Ps2(4);
try {
  const [serial,keys]=readIO("uart.tx-U1.rx-U1.bit-3~ps2key.clk-U2.data-U3.bit-4",pins(loopback)).items;
  assert.deepEqual(serial.outputs,[serial.pins[0]]);
  assert.deepEqual(keys.outputs,[]);
  const tx={
    device:serial,unit:{drive:()=>terminal.drive(),holdsInputs:()=>terminal.rx_idle(),
      samples:terminal.samples.bind(terminal)}
  };
  const ps={
    device:keys,unit:{drive:()=>keyboard.drive(),holdsInputs:()=>keyboard.pending()===0}
  };
  const plan=outputBatch([tx,ps]);
  assert.deepEqual([...plan.points],[1,1]);
  assert.equal(plan.ready(),false);
  for(let i=0;i<3;i++)assert.equal(tx.unit.drive(),true);
  assert.equal(plan.ready(),true);
  assert(keyboard.key("KeyA",true));
  assert.equal(plan.ready(),false);
  for(let i=0;i<48;i++)ps.unit.drive();
  assert.equal(plan.ready(),true);
  // A queued command changes only future requests. The pending reply
  // still carries every TX bit, even after RX has become busy.
  const bits=[1,0,1,0,0,0,0,0,1,0,1];
  assert(terminal.send(Uint8Array.of(0)));
  assert.equal(plan.ready(),false);
  plan.sample(Uint8Array.from(bits.flatMap(bit=>[bit,bit,bit])),new Set([tx.unit]));
  assert.deepEqual(terminal.take(),Uint8Array.of(65));
  assert.equal(terminal.errors(),0);
  for(let i=0;i<30;i++) {
    assert.equal(plan.ready(),false);
    assert.equal(tx.unit.drive(),i>=27);
  }
  assert.equal(plan.ready(),true);
  const inputs=outputBatch([ps],new ProbeWindow(new Uint16Array()));
  assert.equal(inputs.ready(),true);
  assert.equal(inputs.points.length,0);
  inputs.append(64,new Uint8Array());
  const held=new Samples();
  inputs.history.replay(held,undefined,1);
  assert.deepEqual(held.snapshot(),new Uint8Array(64).fill(1));
} finally {terminal.free();keyboard.free();loopback.dispose();}
