import init,{Analysis} from "./pkg/analysis.js";
import type {Layout,Reply} from "./board.ts";

let graph:Analysis;
function send(reply:Reply) { postMessage(reply); }

onmessage=async({data}:MessageEvent<Layout|Uint16Array>)=>{
  try {
    if (data instanceof Uint16Array) return send(graph.evaluate(data));
    await init();
    const {width,height,indices,luts,inputs,outputs}=data;
    graph=new Analysis(width,height,indices,luts,inputs,outputs);
    send({feedback:graph.feedback(),affectsOutput:graph.affects_output(),delays:graph.delays(),lut:graph.lut()});
  } catch(error) {
    send({error:String(error)});
  }
};
