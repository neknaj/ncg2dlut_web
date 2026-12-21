import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {createCircuit} from "./circuit.ts";
import {fixtures,pattern,openExample} from "./examples.ts";
import decoder, {Raster,Strip} from "./decoder/pkg/decoder.js";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
await decoder({module_or_path:await readFile(new URL("./decoder/pkg/decoder_bg.wasm",import.meta.url))});

function video(circuit, fixture) {
  const {id,frame,signals,pins}=fixture;
  const strip=id==="neopixel";
  const [w,h]=id==="vga"?[24,17]:id==="rgb565"?[16,15]:[16,11];
  const device=strip?new Strip(8,2,32):new Raster();
  if (id==="rgb565") device.rgb(5,6,5,true);
  try {
    const port=pins.map(pin=>Number(pin.slice(2)));
    const period=strip||id==="rgb565"?8:6;
    const frames=[];
    for (let k=0;k<=period;k++) {
      const lead=k===0&&!strip?(id==="dvi"?10:1):0;
      for (let t=0;t<frame+lead;t++) {
        circuit.step();
        let bits=0;
        for(let i=0;i<signals.length;i++) bits|=Number(circuit.getOutput("left",port[i]))<<i;
        if (strip) device.sample(!!bits);
        else if (id==="dvi") device.dvi(bits);
        else device.vga(bits);
      }
      const bytes=device.take();
      if(!strip)assert.equal(device.width(),w,id+" measured width");
      if(k>=2)assert.equal(device.period(),frame,id+" measured ticks/frame");
      assert.equal(bytes.length,strip?24:w*h*4,id+" frame "+k);
      const rgb=i=>[bytes[i],bytes[i+1],bytes[i+2]];
      const colors=[0xff0024,0xff8000,0xffe600,0x12dc30,0x00fff2,0x1270ff,0x811aff,0xff20ba];
      if (strip) {
        for(let i=0;i<8;i++) {
          const color=colors[(i+k)%8];
          assert.deepEqual(rgb(i*3),[color>>16,color>>8&255,color&255]);
        }
      } else {
        for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
          if (id==="rgb565") {
            const expected=[31,63,31].map((max,j)=>{
              const angle=2*Math.PI*(x/w+((y+k*h)%8)/8-j/3);
              return Math.round(Math.round((1+Math.cos(angle))*max/2)*255/max);
            });
            assert.deepEqual(rgb(4*(x+y*w)),expected,id+" frame "+k+" at "+x+","+y);
            continue;
          }
          const bright=(Math.floor(x/3)^Math.floor((y+k*h)/3))&1;
          const expected=id==="vga"
            ? bright?[0x00ffff,0xffffff,0xffff00,0xffffff][Math.floor(x/3)%4]:0
            : bright?[0xffab31,0x60ddff,0xf6efba][Math.floor(x/3)%3]:0x11213c;
          assert.deepEqual(rgb(4*(x+y*w)),[expected>>16,expected>>8&255,expected&255],id+" frame "+k+" at "+x+","+y);
        }
      }
      if(k>0)assert.notDeepEqual(bytes,frames.at(-1),id+" movement");
      frames.push(bytes);
    }
    assert.deepEqual(frames.at(-1),frames[0],id+" loop");
  } finally {device.free();}
}

const ids=new Set();
for (const fixture of fixtures()) {
  const {signals,samples,name}=fixture;
  assert(!ids.has(fixture.id));
  ids.add(fixture.id);
  const sample=openExample(fixture.id);
  assert.equal(sample.name,"example: "+name.replaceAll("　"," "));
  assert.equal(sample.io,fixture.io);
  assert(sample.design.width*sample.design.height<=4096,fixture.id+" share size");
  const {width,height,luts}=fixture.design ?? pattern(samples,signals.length);
  for (const engine of [undefined,EventCircuit]) {
    const circuit=await createCircuit(width,height,engine);
    try {
      luts.forEach((lut,i)=>circuit.setLut(i%width+1,Math.floor(i/width)+1,lut));
      if (fixture.frame) {
        video(circuit,fixture);
        continue;
      }
      if (fixture.id==="harmonics") {
        for (let mask=0;mask<8;mask++) {
          for(let i=1;i<=3;i++) circuit.setInput("left",i+1,!!(mask & (1<<(i-1))));
          const out=[];
          for(let t=0;t<120;t++){
            circuit.step();
            out.push(Array.from({length:4},(_,i)=>Number(circuit.getOutput("left",i+1))));
          }
          for(let i=0;i<4;i++){
            const enabled=!i || !!(mask & 1<<(i-1));
            const phase=2*Math.PI*(i+1)/120;
            const mag=Math.hypot(...[Math.sin,Math.cos].map(f=>out.reduce((s,v,t)=>s+v[i]*f(t*phase),0)));
            assert(enabled ? mag>24 : mag===0, "partial "+i+" mask "+mask);
          }
        }
        continue;
      }
      if (fixture.pins?.[0]==="oU13") {
        const notes=[0,2,4,5,7,9,11,12].map(s=>Math.round(440*16*2**((s-9)/12)));
        let phase=0;
        for (let t=1;t<=3*16384+45;t++) {
          circuit.step();
          if(t>=46 && t%2===0) phase=(phase+notes[Math.floor((t-46)/2048)%8])&65535;
          const code=[13,15,17,19].reduce((v,x,i)=>v|(Number(circuit.getOutput("up",x))<<i),0);
          assert.equal(code,((phase>>11)&15)^(phase>>15?15:0),name+" at tick "+t);
        }
        continue;
      }
      const periodic=fixture.delay || fixture.loop;
      const count=periodic ? samples.length+Math.min(500,samples.length*2) : samples.length+12;
      for (let t=0;t<count;t++) {
        if (!samples.length) circuit.setInput("left",1,t===0 || t===2);
        circuit.step();
        if (!samples.length) {
          assert.equal(circuit.getOutput("right",1),t===width-1 || t===width+1,name);
          continue;
        }
        let bits=0;
        for(let y=0;y<signals.length;y++) {
          const pin=fixture.pins ? Number(fixture.pins[y].slice(2)) : y+1;
          bits|=Number(circuit.getOutput("left",pin))<<y;
        }
        const expected=periodic ? samples[t%samples.length] : samples[t] ?? samples.at(-1);
        assert.equal(bits,expected,name+" at tick "+(t+1));
      }
    } finally {circuit.dispose();}
  }
}
