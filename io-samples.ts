import {ProbeWindow} from "./analyzer.ts";
import type {Connection} from "./io-config.ts";
import type {Unit} from "./monitor.ts";

type Monitor = {device:Connection; unit:Unit};

// Keep analyzer slots first so the same matrix can feed the history and
// every passive device. A driver can change a boundary input on each tick.
export function outputBatch(active:readonly Monitor[], base?:ProbeWindow) {
  const points=base ? Array.from(base.points) : [];
  const slots=new Map<number,number>();
  for (let i=0;i<points.length;i+=2) slots.set(points[i]<<16 | points[i+1],i/2);
  const buses:Uint16Array[]=[];
  for (const {device,unit} of active) {
    if (device.drivers.size || unit.drive || !unit.samples) return;
    const bus=new Uint16Array(device.pins.length);
    for (let i=0;i<bus.length;i++) {
      const pin=device.pins[i];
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
    buses.push(bus);
  }
  if (!points.length) return;
  const sites=base && points.length===base.points.length ? base.points : Uint16Array.from(points);
  const history=base && (sites===base.points ? base : new ProbeWindow(sites));
  const stride=sites.length/2;
  // A pending Worker reply must keep the original pin order even if a
  // device is removed or replaced while the message is in flight.
  const channels=active.slice();
  function sample(values:Uint8Array, prepared?:ReadonlySet<Unit>) {
    for (let i=0;i<channels.length;i++) {
      const unit=channels[i].unit;
      if (!prepared || prepared.has(unit)) unit.samples!(values,stride,buses[i]);
    }
  }
  return {
    base,history,points:sites,sample,
    append(count:number,values:Uint8Array) {
      // A reset or a clock change can replace the decoder on a connected device.
      sample(values);
      history?.append(count,values);
    }
  };
}
