import type {Design} from "./binary.ts";

// Four input bits in clockwise order. Coefficients for C4 ... C5, rounded
// to the nearest 1/16 Hz at 8192 ticks/s and 2 ticks per phase update.
export const increments = [4186,4699,5274,5588,6272,7040,7902,8372];
export const audioPins = [13,15,17,19];

// Factor each bit of the note table into five 2-input functions. At each
// stage the bit coming from below meets a horizontal note-counter bit.
const addressBits = [0,1,2,1,0];
function selectors() {
  let paths = new Map<number, number[]>([[0,[]]]);
  for (const bit of addressBits) {
    const next = new Map<number, number[]>();
    for (const [pattern,path] of paths) for (let f=0; f<16; f++) {
      let output = 0;
      for (let note=0; note<8; note++) {
        const index = ((pattern>>note)&1) | (((note>>bit)&1)<<1);
        output |= ((f>>index)&1)<<note;
      }
      if (!next.has(output)) next.set(output,[...path,f]);
    }
    paths = next;
  }
  return Array.from({length:16},(_,i)=>{
    const word = increments.reduce((result,note,j)=>result|(((note>>i)&1)<<j),0);
    const path = paths.get(word);
    if (!path) throw new Error("Unrepresentable pitch table");
    return path;
  });
}

export function scaleCircuit(): Design {
  const width = 23, height = 22, luts = Array<bigint>(width*height).fill(0n);
  function cell(x:number, y:number, outputs:(u:number,r:number,d:number,l:number)=>number) {
    let lut = 0n;
    for (let i=0; i<16; i++) {
      const value = outputs(i&1,(i>>1)&1,(i>>2)&1,(i>>3)&1);
      lut |= BigInt(value) << BigInt(4*i);
    }
    luts[y*width+x] = lut;
  }

  // Vertical counter. Sum bits return over the same edge two ticks later.
  // A carry travels one row up per tick. Bits 10..12 select the note.
  for (let i=0; i<13; i++) {
    const y = 21-i;
    cell(0,y,(_u,r,d)=>{
      const carry = i ? d : 1;
      return (i<12 ? r&carry : 0) | ((r^carry)<<1);
    });
    cell(1,y,(_u,_r,_d,l)=>l*(i<10 ? 8 : 10));
  }
  // Fan out b0, b1, b2, b1, b0 without changing their relative phase.
  cell(2,11,(_u,_r,_d,l)=>3*l);
  cell(3,11,(_u,_r,_d,l)=>2*l);
  for (const y of [10,9]) cell(2,y,(_u,_r,d,l)=>d|2*l);
  cell(2,8,(_u,_r,d)=>d);
  cell(2,7,(_u,_r,d)=>2*d);
  cell(3,10,(_u,_r,_d,l)=>3*l);
  cell(3,9,(_u,_r,d,l)=>d|2*l);
  cell(3,8,(_u,_r,d)=>2*d);
  cell(3,7,(_u,_r,_d,l)=>2*l);

  // Hold the accumulator at zero during startup, then release its stages
  // one tick apart, in the same order as the carry and note signals.
  for (let x=0; x<=4; x++) {
    cell(x,1,(_u,_r,_d,l)=>(x===4 ? 4 : 2)*(x ? l : 1));
    cell(x,2,(u,r)=>(x ? 8 : 4)*(x===4 ? u : r));
  }
  for (let y=3; y<=5; y++) cell(0,y,u=>4*u);
  cell(0,6,u=>2*u);
  for (let x=1; x<=3; x++) cell(x,6,(_u,_r,_d,l)=>2*l);

  const table = selectors();
  for (let i=0; i<16; i++) {
    const x = 4+i;
    const forward = i===15 ? 0 : 2;
    table[i].forEach((f,j)=>{
      cell(x,11-j,(_u,_r,d,l)=>forward*l | ((f>>(d+2*l))&1));
    });
    cell(x,6,(_u,_r,d,l)=>forward*l | (l&d));
    // One full adder per bit. The opposite edge carries the stored phase.
    cell(x,5,(u,_r,d,l)=>{
      const n = u+d+l;
      return (n&1) | forward*(n>>1);
    });
    cell(x,4,(_u,_r,d)=>d*(i>=11 ? 5 : 4));
  }

  // Fold the phase at bit 15 to form a triangle wave. Route the 4 lower
  // taps through the sign column and back on the opposite edges. Moving
  // each turn one cell farther compensates for two cells of pin spacing.
  for (let k=0; k<4; k++) {
    const y = 3-k, tap = 15+k, end = 19+k, pin = audioPins[k]-1;
    for (let x=pin; x<=end; x++) {
      cell(x,y,(_u,r,d,l)=>{
        const wave = x===tap ? d : x===19 ? l^d : l;
        const right = x>=tap && x<end ? wave : 0;
        const left = x===end ? wave : x>pin ? r : 0;
        const up = x===pin ? r : x>tap && x<=19 && y ? d : 0;
        return up | right*2 | left*8;
      });
    }
    for (let row=0; row<y; row++) cell(pin,row,(_u,_r,d)=>d);
  }
  return {width,height,luts};
}
