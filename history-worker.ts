import {createBinary, type HistoryJob, type HistoryResult} from "./binary.ts";

const codec = createBinary();
self.onmessage = async ({data}: MessageEvent<HistoryJob>) => {
  try {
    self.postMessage((await codec).historyImage(data) satisfies HistoryResult);
  } catch (error) {
    self.postMessage({error});
  }
};
