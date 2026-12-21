import {U, R, D, L} from "@neknaj/ncg2dlut-wat";
import {cell, example} from "./basic.ts";

// Left cell computes f(inputs, Q); the right cell exposes and feeds back Q.
// Both phases of the feedback loop must sample a write for Q to stay stable.
export function latchExamples() {
  const enable = (f:number) => (L & f) | (~L & R);
  const set = U | (R & ~D);
  const toggle = "EN を 2 tick だけ 1 にすると Q が 1 回反転する。";
  function latch(id:string, name:string, note:string, pins:Record<string,string>, f:number) {
    return example(id+"-latch", name+" ラッチ", note, {...pins, Q:"oR1"},
      [[cell({right:f}),cell({right:L,left:L})]], 100);
  }
  return [
    latch("sr","SR","S でセット、R でリセットする（S 優先）。入力は 2 tick 以上固定する。",
      {S:"iU1",R:"iD1"},set),
    latch("gated-sr","ゲート付き SR","EN が 1 の間に S、R を 2 tick 以上固定する（S 優先）。EN を 0 にすると Q を保持する。",
      {S:"iU1",R:"iD1",EN:"iL1"},enable(set)),
    latch("d","D","EN が 1 の間に D を 2 tick 以上固定する。EN を 0 にすると Q を保持する。",
      {D:"iU1",EN:"iL1"},enable(U)),
    latch("jk","JK","EN が 1 の間は J でセット、K でリセットする。J と K がともに 1 のとき、"+toggle,
      {J:"iU1",K:"iD1",EN:"iL1"},enable((U & ~R) | (~D & R))),
    latch("t","T","T が 1 のとき、"+toggle+"EN と T をともに 1 に保つと 2 tick ごとに反転する。",
      {T:"iU1",EN:"iL1"},enable(U ^ R)),
  ];
}
