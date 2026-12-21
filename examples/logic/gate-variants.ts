import {U, D, L} from "@neknaj/ncg2dlut-wat";
import {cell, example} from "./basic.ts";

// Wire names start with the input edge, followed by the output edges.
const LD=cell({down:L}), LU=cell({up:L}), UR=cell({right:U}), DR=cell({right:D});
const LRD=cell({right:L, down:L}), LRU=cell({right:L, up:L}), LUD=cell({up:L, down:L});

function variant(op:"NOT"|"AND"|"OR"|"XOR", kind:"NAND"|"NOR") {
  const nand=kind==="NAND";
  const gate=(a:number,b:number) => nand ? ~(a&b) : ~(a|b);
  const vertical=cell({right:gate(U,D)});
  // Both branches of an inverter reach a genuine two-input gate on the
  // same tick. Keep this 2 x 2 block visible wherever a result is inverted.
  const inverter=[
    [LRD, LD],
    [UR,  cell({right:gate(U,L)})],
  ];
  function build(count:number, note:string, pins:Record<string,string>, rows:bigint[][]) {
    return example((op+"-"+kind).toLowerCase(), kind+" で作る "+op,
      kind+" "+count+"個。"+note, pins, rows);
  }
  if (op==="NOT") {
    return build(1, "A を分岐し、両方の入力に接続する。", {A:"iL1", Y:"oR2"}, inverter);
  }
  if (op==="XOR") {
    // The outer paths delay A and B to match the first gate and its fanout.
    const parity=[
      [DR,       LD,       0n],
      [LUD,      vertical, LD],
      [vertical, LUD,      vertical],
      [LUD,      vertical, LU],
      [UR,       LU,       0n],
    ];
    if (nand) {
      return build(4, "最初の NAND の出力を上下の NAND で共有する。",
        {A:"iL2", B:"iL4", Y:"oR3"}, parity);
    }
    return build(5, "4個の NOR で XNOR を構成し、最後の NOR で出力を反転する。",
      {A:"iL2", B:"iL4", Y:"oR4"}, parity.map((row,y) => row.concat(inverter[y-2] ?? [0n,0n])));
  }
  if (op===(nand ? "AND" : "OR")) {
    return build(2, "1段目の出力を2段目で反転する。", {A:"iL1", B:"iL3", Y:"oR3"}, [
      [LD,       0n, 0n],
      [vertical, ...inverter[0]],
      [LU,       ...inverter[1]],
    ]);
  }
  return build(3, "A と B をそれぞれ反転し、最後の "+kind+" に接続する。",
    {A:"iL1", B:"iL5", Y:"oR3"}, [
      [LRD, LD],
      [UR,  cell({down:gate(U,L)})],
      [0n,  vertical],
      [DR,  cell({up:gate(D,L)})],
      [LRU, LU],
    ]);
}

export function gateVariants() {
  return (["NOT","AND","OR","XOR"] as const).flatMap(op => [variant(op,"NAND"), variant(op,"NOR")]);
}
