import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import init, {EventCircuit} from "@neknaj/ncg2dlut-rs";
import {createCircuit} from "./circuit.ts";
import {categories,fixtures,pattern,openExample} from "./examples.ts";
import decoder, {Raster,Strip,Ps2,TextLcd} from "./decoder/pkg/decoder.js";
import {readIO,writeIO} from "./io-config.ts";
import {createBinary,fragment,unpack} from "./binary.ts";
import {portConnections} from "./ports.ts";

await init({module_or_path:await readFile(new URL(import.meta.resolve("@neknaj/ncg2dlut-rs/events.wasm")))});
await decoder({module_or_path:await readFile(new URL("./decoder/pkg/decoder_bg.wasm",import.meta.url))});
const binary=await createBinary();

const pins=new Map(["left","right"].flatMap(side=>Array.from({length:4},(_,i)=>
  [side[0].toUpperCase()+(i+1),{side,index:i+1}])));
const uart="uart.tx-R1.rx-L1.bit-4", serial="uart.tx-R1.bit-8";
for (const invalid of [
  uart+"~"+uart, "ps2key.clk-L1.data-L1", "ps2key.clk-L2.data-L1~"+uart,
  uart+".hz-2000~"+serial+".ms-1", uart+".hz-1000.hz-2000", "clock.hz-1000.sync-0.sync-1",
  "spk.d0-L1", "ps2mouse.clk-L1.data-L9", "uart.tx-R1.bit-0", "__proto__",
]) assert.throws(()=>readIO(invalid,pins),invalid);
for (const valid of [
  uart+"~"+serial, uart+".hz-8000~"+serial+".us-125", "clock.hz-2000.sync-0",
  "spk.d0-L1.hz-8000.dac-1.lp-4000~"+uart, uart+".ns-62_5",
]) {
  const setup=readIO(valid,pins);
  const encoded=writeIO(setup.items,setup.clock,setup.sync);
  assert.deepEqual(readIO(encoded,pins),setup);
  assert.equal((encoded.match(/\.(hz|ms|us|ns)-/g)??[]).length,Number(!!setup.clock));
}

function wireLcd(circuit,fixture) {
  const combined=fixture.id==="ps2lcd", keyboard=fixture.id==="keylcd";
  const connected=[];
  for(const side of ["up","right","down","left"]){
    const n=side==="up"||side==="down"?circuit.width:circuit.height;
    for(let i=1;i<=n;i++){
      const pin=side[0].toUpperCase()+i;
      const {input,output}=portConnections(circuit,side,i);
      if(input) connected.push("i"+pin);
      if(output) connected.push("o"+pin);
    }
  }
  assert.deepEqual(connected.sort(),[...fixture.pins].sort(),"LCD circuit boundary");
  const tx=new Ps2(4), mouse=combined?new Ps2(4):undefined, lcd=new TextLcd();
  let text="";
  const inputs=fixture.pins.slice(0,-6).map(pin=>Number(pin.slice(2)));
  const positions=fixture.pins.slice(-6).map(pin=>Number(pin.slice(2)));
  function send(device,offset) {
    const pair=device.drive();
    circuit.setInput("right",inputs[offset],!!(pair&1));
    circuit.setInput("right",inputs[offset+1],!!(pair&2));
  }
  function run(ticks=0) {
    for(let i=0;i<ticks;i++){
      send(tx,0);
      if (mouse) send(mouse,2);
      circuit.step();
      let data=0;
      for (let j=0;j<6;j++) data|=Number(circuit.getOutput("left",positions[j]))<<j;
      lcd.sample(data);
    }
    text=lcd.take()||text;
    return text.split("\n").map(row=>row.trimEnd()).join("\n");
  }
  function type(code) {assert(tx.key(code,true));assert(tx.key(code,false));}
  try {
    if(combined) {
      assert.equal(run(2600),"\nX=+0000 Y=+0000");
      for (const ch of "ABCDEFGHIJKLMNOPQ") type("Key"+ch);
      assert(mouse.motion(350,-290,1));
      assert.equal(run(6900),"BCDEFGHIJKLMNOPQ\nX=+0350 Y=-0290");
      type("Escape");
      assert.equal(run(2900),"\nX=+0350 Y=-0290");
      type("ArrowUp");
      for (const ch of "NCG") type("Key"+ch);
      type("Digit2");
      assert(mouse.motion(-351,291,0));
      assert.equal(run(5200),"            NCG2\nX=-0001 Y=+0001");
    } else if(keyboard) {
      for(const n of "HELLO") type("Key"+n);
      type("Enter");
      type("Digit1");
      type("Digit2");
      type("Digit3");
      assert.equal(run(144*9+300),"HELLO\n123");
      type("Escape");
      assert.equal(run(350),"\n");
      // Test every printable row, with varying gaps, make/release, E0,
      // and a held key. All data below is decoded from the six LCD pins.
      const abc="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      for (const s of [abc.slice(0,16),abc.slice(16,32),abc.slice(32)]) {
        for(const n of s) {
          type((/[A-Z]/.test(n)?"Key":"Digit")+n);
          run(144+n.charCodeAt(0)%15);
        }
        assert.equal(run(250),s+"\n");
        type("Escape");
      }
      const symbols=["Space","Comma","Period","Minus","Slash","Equal","Semicolon","Quote",
        "Backquote","BracketLeft","BracketRight","Backslash"];
      for (const code of symbols) type(code);
      type("ArrowLeft");
      type("ArrowUp");
      for(let i=0;i<2;i++) assert(tx.key("KeyA",true));
      tx.release();
      assert.equal(run(3000)," ,.-/=;'`[]\\AA\n");
    } else {
      assert.equal(run(2400),"X=+0000\nY=+0000");
      assert(tx.mouse(15,3,1));
      assert.equal(run(4600),"X=+0015\nY=+0003");
      assert(tx.mouse(2,-4,0));
      assert.equal(run(4600),"X=+0017\nY=-0001");
      assert(tx.mouse(-17,1,0));
      assert.equal(run(4600),"X=+0000\nY=+0000");
      const wrap=n=>((n+2048)&4095)-2048;
      const show=n=>(n<0?"-":"+")+String(Math.abs(n)).padStart(4,"0");
      let x=0,y=0;
      for (const [dx,dy,repeats] of [
        // Reach both signed limits, cross them, then return to the origin.
        [-256,255,8],[0,7,1],[-1,1,1],[1,-1,1],[-256,-256,8],[0,1,1],
        [255,-256,1],[173,-201,4],[-127,249,7],[1,-1,1],[0,0,1],
        [244,-115,9],[-256,255,8],[37,-57,3],
      ]) {
        for(let i=0;i<repeats;i++){
          assert(tx.mouse(dx,dy,i&7));
          x=wrap(x+dx);y=wrap(y+dy);
        }
        assert.equal(run(4300+repeats*144),"X="+show(x)+"\nY="+show(y));
      }
    }
  } finally {tx.free();mouse?.free();lcd.free();}
}

function ps2(circuit, fixture) {
  const {items,clock}=readIO(fixture.io,pins);
  const devices=items.map(({kind,opts,pins:[clk,data]})=>{
    const tx=new Ps2(opts.bit);
    assert.equal(clock.hz/opts.bit,12500);
    if (kind==="ps2key") {
      assert(tx.key("KeyA",true));
      assert(tx.key("KeyA",false));
    } else assert(tx.mouse(12,-6,1));
    return {tx,clk,data,last:false,bits:[],expected:kind==="ps2key"?[0x1c,0xf0,0x1c]:[0x29,12,250]};
  });
  try {
    for (let t=0;t<300;t++) {
      for (const {tx,clk,data} of devices) {
        const word=tx.drive();
        circuit.setInput(clk.side,clk.index,!!(word&1));
        circuit.setInput(data.side,data.index,!!(word&2));
      }
      circuit.step();
      for (const d of devices) {
        const high=circuit.getOutput("right",d.clk.index);
        if (d.last && !high) d.bits.push(+circuit.getOutput("right",d.data.index));
        d.last=high;
      }
    }
    for (const {tx,bits,expected} of devices) {
      assert.equal(tx.pending(),0);
      assert.equal(bits.length,33);
      for (const byte of expected) {
        const frame=bits.splice(0,11);
        assert.equal(frame[0],0);
        assert.equal(frame[10],1);
        assert.equal(frame.slice(1,10).reduce((a,b)=>a^b,0),1);
        assert.equal(frame.slice(1,9).reduce((v,b,i)=>v|(b<<i),0),byte);
      }
    }
  } finally { for (const {tx} of devices) tx.free(); }
}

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
  const bytes=binary.encode(sample.design);
  const link=await fragment(bytes);
  assert(link,fixture.id+" share size");
  assert.deepEqual(await unpack(link),bytes,fixture.id+" share round trip");
  if (!fixture.io) {
    // Gate inventories, timing and truth tables run in examples/logic/*.test.mjs.
    fixture.pins.forEach((pin,i)=>assert(sample.analyzer.includes("!"+pin+":"+signals[i]),fixture.id));
    continue;
  }
  const {width,height,luts}=fixture.design ?? pattern(samples,signals.length);
  for (const engine of [undefined,EventCircuit]) {
    const circuit=await createCircuit(width,height,engine);
    try {
      luts.forEach((lut,i)=>circuit.setLut(i%width+1,Math.floor(i/width)+1,lut));
      if (["ps2lcd","keylcd","mouselcd"].includes(fixture.id)) {
        wireLcd(circuit,fixture);
        continue;
      }
      if (fixture.io.includes("ps2")) {
        ps2(circuit,fixture);
        continue;
      }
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
assert.deepEqual(categories.flatMap(c=>c.groups.flatMap(g=>g.ids)).sort(), [...ids].sort());
