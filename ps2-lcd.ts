import type {Design} from "./binary.ts";

// The returned design consists entirely of ordinary 4-in/4-out LUTs.
// Coordinates here are zero-based. A signal traverses one cell per tick.
function board(width:number,height:number) {
  const luts=Array<bigint>(width*height).fill(0n);
  function cell(x:number,y:number,fn:(u:number,r:number,d:number,l:number)=>number) {
    if (x<0 || x>=width || y<0 || y>=height) throw new RangeError("Cell outside board");
    let lut=0n;
    for (let v=0;v<16;v++) {
      const bits=fn(v&1,(v>>1)&1,(v>>2)&1,(v>>3)&1);
      lut|=BigInt(bits)<<BigInt(4*v);
    }
    luts[y*width+x]=lut;
  }
  return {width,height,luts,cell};
}
type Board=ReturnType<typeof board>;
const names=["rs","e","d4","d5","d6","d7"];

// A hit travels east through two banks of six columns, high nibble first.
// Each column ORs all hits and carries the result south. Turning west one
// column earlier for every two rows below keeps 2*x+y fixed. E arrives one
// tick before the data, so its falling edge samples a stable nibble.
function lcdBus(b:Board, first:number, bottom:number, bytes:number[], pitch=1) {
  const rows=[8*pitch,10*pitch-1,0,2*pitch,4*pitch,6*pitch];
  const slot=[1,0,5,4,3,2];
  const offsets=[...slot,...slot.map(n=>n+6)].map(x=>x*pitch);
  const columns=Array.from({length:11*pitch+1},(_,i)=>offsets.indexOf(i));
  for (const [i,byte] of bytes.entries()) {
    columns.forEach((channel,j)=>{
      const pin=channel%6;
      const bpos=pin===0 ? 8 : pin-2+(channel<6 ? 4 : 0);
      const on=channel>=0 && (pin===1 || !!(byte&(1<<bpos)));
      b.cell(first+j,bottom-bytes.length+i,(u,_r,_d,l)=>
        (j<columns.length-1 ? 2*l : 0) | 4*(u|(on?l:0)));
    });
  }
  for (let y=0;y<10*pitch;y++) {
    for (let x=0;x<first+columns.length;x++) {
      const col=columns[x-first];
      const turn=rows[col%6];
      const pin=rows.indexOf(y);
      b.cell(x,bottom+y,(u,r)=>4*(y<turn?u:0) |
        8*((pin>=0 && x<first+offsets[pin+6]?r:0)|(y===turn?u:0)));
    }
  }
  const pins=rows.map(y=>"L"+(bottom+y+1));
  return names.map((name,i)=>name+"-"+pins[i]).join(".");
}

function example(id:string,name:string,note:string,b:Board,output:string) {
  const {width,height,luts}=b;
  const ports=output.split(".").map(part=>"o"+part.split("-")[1]);
  const [clk,data]=id==="keylcd"?["R2","R1"]:["R3","R2"];
  return {id,name,note,design:{width,height,luts} satisfies Design,
    io:"clock.hz-50000~ps2"+(id==="keylcd"?"key":"mouse")+".clk-"+clk+".data-"+data+".bit-4~lcd."+output,
    samples:[] as number[],pins:["i"+clk,"i"+data,...ports],signals:["CLK","DATA",...names.map(s=>s.toUpperCase())],
    window:512};
}

function keyTable() {
  // Scan code set 2, mapped to ASCII and two LCD instructions. Bit 8 is RS.
  const chars="ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ,.-/=;'`[]\\";
  const codes=[
    0x1c,0x32,0x21,0x23,0x24,0x2b,0x34,0x33,0x43,0x3b,0x42,0x4b,0x3a,
    0x31,0x44,0x4d,0x15,0x2d,0x1b,0x2c,0x3c,0x2a,0x1d,0x22,0x35,0x1a,
    0x45,0x16,0x1e,0x26,0x25,0x2e,0x36,0x3d,0x3e,0x46,
    0x29,0x41,0x49,0x4e,0x4a,0x55,0x4c,0x52,0x0e,0x54,0x5b,0x5d,0x5a,0x76,
  ];
  const bytes=[...[...chars].map(c=>0x100|c.charCodeAt(0)),0xc0,1];
  return {codes,bytes};
}

function receiveKeys(b:Board,codes:number[]) {
  // Westbound DATA and inverted CLK meet eastbound comparisons. A pair
  // of taps two columns apart samples four ticks apart, i.e. one bit.
  const clock=new Set([0,2,24,26]);
  const data=new Set([3,5,7,9,11,15,17,19]);
  for(let i=0;i<11;i++) data.add(27+2*i);
  for (let x=0;x<b.width;x++) {
    b.cell(x,0,(_u,r)=>8*(x>3?r:0)+4*(data.has(x)?r:0));
    b.cell(x,1,(u,r)=>{
      const low=x===b.width-1 ? 1-r : r;
      return 8*(x?low:0)+4*(clock.has(x)?low:u);
    });
  }
  codes.forEach((code,i)=>{
    const parity=Array.from({length:8},(_,i)=>code>>i&1).reduce((a,b)=>a^b,1);
    const frame=code<<1|parity<<9|1<<10;
    for(let x=0;x<48;x++) b.cell(x,2+i,(u,_r,_d,l)=>{
      // The previous frame is exactly 48 ticks earlier. F0 suppresses a
      // release; E0 suppresses the second byte of an extended code.
      const pass=x===0 ? 1-u : x===24 ? (1-l)&(1-u)
        : clock.has(x) ? l&u : !data.has(x) ? l
        : x<24 ? l&Number(u===Number(x>=15))
        : l&Number(u===(frame>>((x-27)/2)&1));
      return 2*pass+4*(i+1<codes.length?u:0);
    });
  });
}

export function keyboardLcd() {
  const {codes,bytes}=keyTable();
  const bottom=2+codes.length;
  const b=board(60,bottom+10);
  receiveKeys(b,codes);
  return example("keylcd","PS/2 キーボード → 文字 LCD","英数・空白・記号　Enter で 2 行目、Esc で消去",
    b,lcdBus(b,48,bottom,bytes));
}

// The three bytes arrive 48 ticks apart. Each falling edge spans two
// ticks. With 4 ticks/bit, westbound data and eastbound carry advance two
// columns per bit. The axes occupy alternate columns and adjacent rows.
function coordinates(b:Board, x0:number) {
  function set(x:number,y:number,f:(u:number,r:number,d:number,l:number)=>number) {
    b.cell(x0+x,y,f);
  }
  for(let x=0;x<b.width-x0;x++) {
    // Keep both sign bits from the first byte until X and Y have arrived.
    // The upper row stores the signs and fans out the Y sign.
    if (x>=10 && x<=26) set(x,0,(_u,_r,d,l)=>{
      const sign=x===12 ? d : l;
      return 4*(x===10||x===12 ? d : x>=20 && x%2===0 ? sign : 0)+
        2*(x>=12 && x<26 ? sign : 0);
    });
    set(x,1,(u,r,d,l)=>{
      const sign=x===10||x===12 ? (d?r:u) : 0;
      const data=x===3 ? d : x<4 || x>=28 ? 0 : x<20 ? r : x%2===0 ? u : l;
      return 8*(x>4?r:0)+4*data+sign+2*(x===10?sign:x>10 && x<27?l:0);
    });
    set(x,2,(u,r,d,l)=>{
      const low=x===b.width-x0-1 ? 1-r : r;
      const first=x===3 ? d&(1-u) : l;
      return 8*(x?low:0)+4*(x===0||x===2?low:x===3?d:u)+
        (x===3 ? d : x===10||x===12 ? first : 0)+2*(x>=3 && x<12?first:0);
    });
  }
  // First low clock after a missing pulse marks a new byte. A modulo-3
  // counter gates the second byte east (X), the third west then east (Y).
  set(0,3,u=>2*u);
  set(1,3,(_u,_r,_d,l)=>2*l);
  set(2,3,(u,r,_d,l)=>2*(u&(1-l))+4*r);
  set(2,4,u=>2*u);
  set(3,3,(u,_r,d,l)=>{
    const phase=u+2*d, next=(phase+l)%3;
    return (next&1)+4*(next>>1)+2*(l&&phase===1?1:0)+8*(l&&phase===2?1:0);
  });
  set(3,4,(u,_r,_d,l)=>u+2*l);
  for(let x=4;x<28;x++) {
    const odd=!!(x&1);
    set(x,3,(u,_r,_d,l)=>2*(x<27?l:0)+4*(odd?u&l:u));
    set(x,4,(u,_r,_d,l)=>2*(x<26?l:0)+4*(odd?u:u&l));
    const add=(u:number,_r:number,d:number,l:number)=>{
      const sum=u+d+(x<6?0:l);
      return 4*(sum&1)+2*(x<26?sum>>1:0);
    };
    set(x,5,odd ? (u,_r,_d,l)=>4*u+2*l : add);
    set(x,6,odd ? add : (u,_r,_d,l)=>5*u+2*l);
    set(x,7,u=>(odd?5:4)*u);
  }
}

const phaseBits=10, msb=26;
const weights=[2000,1000,800,400,200,100,80,40,20,10];
const bus=phaseBits+msb+1+weights.length;
const signPin=phaseBits+2;
const digitsTop=12+weights.length*2;

// Each axis has a 1024 tick slot. The 10th bit selects the axis. Capture
// the result once per slot so a mouse event cannot tear the LCD digits.
function snapshot(b:Board) {
  for (let x=0;x<phaseBits;x++) {
    b.cell(x,6,(_u,_r,d,l)=>{
      const carry=x?l:1;
      return 4*(d^carry)+2*(x+1<phaseBits?d&carry:0);
    });
    b.cell(x,7,u=>5*u);
    b.cell(x,8,u=>x===phaseBits-1?6*u:4*u);
    b.cell(x,9,(u,_r,_d,l)=>{
      const sample=x===0 ? u : x===phaseBits-1 ? l : l&Number(u===(3>>x&1));
      return 4*u+2*sample;
    });
    for(let y=10;y<digitsTop;y++) b.cell(x,y,u=>4*u);
  }
  for(let i=0;i<=msb+1;i++) {
    const x=phaseBits+i, bit=i>=4 && !(i%2);
    b.cell(x,8,(u,r,_d,l)=>2*l+(bit ? 4*(l?u:r) : i>4?8*u:0));
    b.cell(x,9,(u,_r,d,l)=>2*l+4*(bit?(l?u:d):0));
    if (i>msb) continue;
    // Propagate the sign west, XOR, then add the sign as the initial carry.
    b.cell(x,10,(u,r)=>{
      const sign=i===msb ? u : r;
      return (bit?u:0)+8*(i>3?sign:0)+4*(bit?u^sign:i===3?sign:0);
    });
    b.cell(x,11,(u,_r,_d,l)=>{
      if (i<3) return 0;
      if (i===3) return 2*u+8*u;
      const sum=l+(bit?u:0);
      return 4*(bit?sum&1:0)+2*(i===msb?0:bit?sum>>1:l);
    });
  }
  b.cell(signPin,11,(_u,r)=>4*r);
}

// One conditional subtraction per pair of rows. The eastbound carry gives
// the comparison bit. It returns west and selects the difference or the
// original bit passed through the neighboring column. A separate vertical
// line retains each comparison bit for the decimal digits.
function decimal(b:Board) {
  weights.forEach((weight,index)=>{
    const y=12+2*index, turn=bus-1-index;
    for (let x=phaseBits+3;x<bus;x++) {
      const i=x-phaseBits;
      const bit=i<=msb && !(i%2);
      if (x>turn) {
        b.cell(x,y,u=>4*u);
        b.cell(x,y+1,u=>4*u);
      } else if (x===turn) {
        b.cell(x,y,(_u,_r,_d,l)=>4*l);
        b.cell(x,y+1,u=>12*u);
      } else if (bit) {
        b.cell(x,y,(u,_r,_d,l)=>{
          const sum=u+l+(~weight>>((i-4)/2)&1);
          return 8*u+4*(sum&1)+2*(sum>>1);
        });
        b.cell(x,y+1,(u,r,_d,l)=>8*r+4*(r?u:l));
      } else {
        b.cell(x,y,(_u,r,_d,l)=>2*(i===3?1:l)+4*(i<msb?r:0));
        b.cell(x,y+1,(u,r)=>8*(i>3?r:0)+2*u);
      }
    }
    b.cell(signPin,y,u=>4*u);
    b.cell(signPin,y+1,u=>4*u);
  });
}

function coordinateSlots(combined:boolean) {
  // Refresh at 50,000 / 2048 Hz. Strobe after the carry chains settle.
  // An unconditional row emits ASCII '0'. The four data rows below OR
  // the BCD digit into the low nibble on the very same bus.
  const slots:{byte:number;time:number;condition?:number;value?:number}[]=[];
  function emit(time:number,byte:number,condition?:number,value=1) {
    slots.push({byte,time,condition,value});
  }
  const axis=phaseBits-1;
  if (combined) emit(-1,0x80);
  emit(0,combined?0xc0:0x80,axis,0); emit(0,combined?0xc8:0xc0,axis);
  emit(1,0x158,axis,0); emit(1,0x159,axis);
  emit(2,0x13d);
  emit(3,0x12b,signPin,0); emit(3,0x12d,signPin);
  const digitBits=[
    [bus-2,bus-1],
    [bus-6,bus-5,bus-4,bus-3],
    [bus-10,bus-9,bus-8,bus-7],
    [4,6,8,10].map(i=>phaseBits+i),
  ];
  digitBits.forEach((bits,i)=>{
    emit(4+i,0x130);
    bits.forEach((pin,j)=>emit(4+i,0x100|(1<<j),pin));
  });
  return slots;
}

function writeCoordinates(b:Board,slots:ReturnType<typeof coordinateSlots>,top:number,first:number,pitch:number) {
  slots.forEach(({time,condition,value},i)=>{
    const phase=time<0 ? 32 : 350+time*(pitch===1?12:16);
    for(let x=0;x<first;x++) b.cell(x,i+top,(u,_r,_d,l)=>{
      const expected=x<phaseBits-1 ? phase>>x&1 : x===condition ? value : u;
      return 4*(i+1<slots.length?u:0)+2*((x?l:1)&Number(u===expected));
    });
  });
  return lcdBus(b,first,top+slots.length,slots.map(s=>s.byte),pitch);
}

export function mouseLcd() {
  const slots=coordinateSlots(false);
  const b=board(bus+12,digitsTop+slots.length+10);
  coordinates(b,phaseBits);
  snapshot(b);
  decimal(b);
  return example("mouselcd","PS/2 マウス → 文字 LCD","X・Y を符号付き 10 進表示　各 12 bit",
    b,writeCoordinates(b,slots,digitsTop,bus,1));
}

// Latch the last 16 characters. While the shift pulse travels east,
// Esc clears the same latches westward. Its longest return to an ASCII
// bit takes 40 ticks, less than one keyboard frame (48 ticks).
const characters=16, stageHeight=3;
function recentKeys(b:Board) {
  for (let i=0;i<characters;i++) {
    const y=digitsTop+stageHeight*i;
    // The read strobe takes two extra ticks via the row above it.
    const phase=32+16*(characters-i)-1;
    for (let k=0;k<stageHeight;k++) for (let x=0;x<=48;x++) {
      b.cell(x,y+k,(u,_r,_d,l)=>{
        const pass=x<phaseBits-1 ? Number(u===(phase>>x&1)) : 1;
        const send=k===0 && x===48 ? u : k===2 ? (x?l:1)&pass : 0;
        return 4*u+2*send;
      });
    }
    for(let k=0;k<stageHeight;k++) b.cell(73,y+k,u=>k===0?12*u:4*u);
    for(let j=0;j<12;j++) {
      const x=49+2*j;
      const pass=j<11?2:0;
      b.cell(x,y,(u,r,d,l)=>2*l+8*r+4*(r?0:l?u:d));
      b.cell(x+1,y,(u,r,_d,l)=>pass*l+8*r+4*u);
      // The eastbound readout returns west in the adjacent cell and
      // continues south. This reuses the two-cell latch for delay.
      b.cell(x,y+1,(u,r)=>3*u+4*r);
      // A blank is encoded as zero in the latches. RS and E are asserted
      // for both nibbles. The high-nibble D5 column carries bit 5.
      b.cell(x+1,y+1,(u,_r,d,l)=>8*l+4*(u|(d&(j%6<2?1:j===4?1-l:l))));
      b.cell(x,y+2,(u,_r,_d,l)=>2*l+4*u);
      b.cell(x+1,y+2,(u,_r,_d,l)=>(1+pass)*l+4*u);
    }
  }
}

export function ps2Lcd() {
  const {codes,bytes}=keyTable(), slots=coordinateSlots(true);
  const rows=2+codes.length, top=digitsTop+characters*stageHeight;
  const b=board(74,rows+top+slots.length+20);
  receiveKeys(b,codes);
  // The mouse, counter, decimal and LCD stages share a local origin.
  const body={...b,cell:(x,y,fn)=>b.cell(x,rows+y,fn)} satisfies Board;
  coordinates(body,phaseBits);
  snapshot(body);
  decimal(body);
  // Stack the downward keyboard wires with the westbound mouse input.
  for(let y=0;y<digitsTop;y++) for(let x=48;x<74;x++) {
    if (x===48 || x%2===1) b.luts[(rows+y)*b.width+x]|=0x4040404040404040n;
  }
  bytes.forEach((byte,i)=>{
    const bits=byte<256 ? 0 : (byte&127)^32;
    for(let x=48;x<b.width;x++) {
      const j=(x-49)/2;
      const bit=(j<6?9:11)-j;
      const hit=x===73 ? byte===1 : x===48 ? byte!==1 : x%2===1 && j%6>=2 && !!(bits&(1<<bit));
      b.cell(x,2+i,(u,_r,_d,l)=>(x<73?2*l:0)+4*(u|(hit?l:0)));
    }
  });
  recentKeys(body);
  const output=writeCoordinates(body,slots,top,50,2).replace(/L(\d+)/g,(_,n)=>"L"+(Number(n)+rows));
  const pins=["iR2","iR1","iR"+(rows+3),"iR"+(rows+2),...output.split(".").map(part=>"o"+part.split("-")[1])];
  return {id:"ps2lcd",name:"PS/2 キーボード＋マウス → 文字 LCD",
    note:"直近 16 文字と X・Y を同時表示　Esc で文字を消去",
    design:{width:b.width,height:b.height,luts:b.luts} satisfies Design,
    io:"clock.hz-50000~ps2key.clk-R2.data-R1.bit-4~ps2mouse.clk-R"+(rows+3)+".data-R"+(rows+2)+".bit-4~lcd."+output,
    samples:[] as number[],pins,signals:["K CLK","K DATA","M CLK","M DATA",...names.map(s=>s.toUpperCase())],
    window:512};
}
