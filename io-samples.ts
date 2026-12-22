import {ProbeWindow} from "./analyzer.ts";
import type {Connection} from "./io-config.ts";
import type {Unit} from "./monitor.ts";

type Monitor = {device:Connection; unit:Unit};

// Keep analyzer slots first so the same matrix can feed the history and
// every output decoder. Recheck the input drivers before each batch.
export function outputBatch(active:readonly Monitor[], base?:ProbeWindow) {
  const points=base ? Array.from(base.points) : [];
  const slots=new Map<number,number>();
  for (let i=0;i<points.length;i+=2) slots.set(points[i]<<16 | points[i+1],i/2);
  const drivers:Monitor[]=[];
  const channels:{item:Monitor;bus:Uint16Array}[]=[];
  for (const item of active) {
    const {device,unit}=item;
    if (unit.drive || device.drivers.size) {
      if (!unit.holdsInputs) return;
      drivers.push(item);
    }
    if (!device.outputs.length) continue;
    if (!unit.samples) return;
    const bus=new Uint16Array(device.outputs.length);
    for (let i=0;i<bus.length;i++) {
      const pin=device.outputs[i];
      if (!pin) continue;
      const probe=pin.output.probe;
      if (!probe) return;
      const {x,y,mask}=probe, key=x<<16 | y;
      let slot=slots.get(key);
      if (slot===undefined) {
        slot=points.length/2;
        if (slot>=1024) return; // stepSamples accepts 65,536 values per 64-tick block.
        slots.set(key,slot);
        points.push(x,y);
      }
      bus[i]=slot<<4 | mask;
    }
    channels.push({item,bus});
  }
  if (!points.length && channels.length) return;
  const sites=base && points.length===base.points.length ? base.points : Uint16Array.from(points);
  const history=base && (sites===base.points ? base : new ProbeWindow(sites));
  const stride=sites.length/2;
  // A pending Worker reply must keep the original pin order even if a
  // device is removed or replaced while the message is in flight.
  function sample(values:Uint8Array, prepared?:ReadonlySet<Unit>) {
    for (let i=0;i<channels.length;i++) {
      const {item:{unit},bus}=channels[i];
      if (!prepared || prepared.has(unit)) unit.samples!(values,stride,bus);
    }
  }
  return {
    base,history,points:sites,sample,
    ready:()=>drivers.every(({unit})=>unit.holdsInputs?.()),
    append(count:number,values:Uint8Array) {
      // A reset or a clock change can replace the decoder on a connected device.
      sample(values);
      history?.append(count,values);
    }
  };
}
