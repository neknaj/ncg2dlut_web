import {createTools} from "./selection.ts";
import type {TransformJob,TransformReply} from "./selection-task.ts";

const tools=createTools();
self.onmessage=async ({data}:MessageEvent<TransformJob>)=>{
  try {
    const {design,rect,op}=data;
    const result=(await tools).perform(design,rect,op);
    self.postMessage(result satisfies TransformReply,{transfer:[result.luts!.buffer]});
  } catch (error) {
    self.postMessage({error} satisfies TransformReply);
  }
};
