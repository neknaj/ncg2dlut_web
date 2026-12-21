import {U, L} from "@neknaj/ncg2dlut-wat";
import {cell, example} from "./basic.ts";

export function singleGates() {
  const two = (id:string, rule:number, note:string) =>
    example(id,id.toUpperCase(),note,{A:"iL1",B:"iU1",Y:"oR1"},[[cell({right:rule})]]);
  return [
    example("not","NOT","A を反転して Y に出力する。",{A:"iL1",Y:"oR1"},[[cell({right:~L})]]),
    two("and",L&U,"A と B がともに 1 のとき、Y が 1 になる。"),
    two("or",L|U,"A と B の少なくとも一方が 1 のとき、Y が 1 になる。"),
    two("xor",L^U,"A と B の値が異なるとき、Y が 1 になる。"),
    two("nand",~(L&U),"A と B がともに 1 のとき、Y が 0 になる。"),
    two("nor",~(L|U),"A と B がともに 0 のとき、Y が 1 になる。"),
    two("xnor",~(L^U),"A と B の値が等しいとき、Y が 1 になる。"),
  ];
}
