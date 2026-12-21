import {U, D, L} from "@neknaj/ncg2dlut-wat";
import {cell, example} from "./basic.ts";

// In wire names the first letter is the input edge, the rest are outputs.
const LR=cell({right:L}), LD=cell({down:L}), LU=cell({up:L});
const UD=cell({down:U}), UR=cell({right:U}), DU=cell({up:D}), DR=cell({right:D});
const LUD=cell({up:L,down:L}), LRD=cell({right:L,down:L}), LRU=cell({right:L,up:L});
const URD=cell({right:U,down:U}), DRU=cell({right:D,up:D}), LURD=cell({up:L,right:L,down:L});
const crossDown=cell({right:L,down:U}), crossUp=cell({right:L,up:D});
const turns=cell({up:L,right:D});
const nand=cell({right:~(U&D)}), nandUL=cell({right:~(U&L)});
const nor=cell({right:~(U|D)}), norUL=cell({right:~(U|L)}), norDL=cell({right:~(D|L)});

// Each group of four gates forms an XOR (NAND) or XNOR (NOR).
// Two consecutive XNORs give odd parity, just like two XORs.
// The first gate in each group feeds the final carry gate.
function fullAdder(kind:"NAND"|"NOR") {
  const gate=kind==="NAND" ? nand : nor;
  const carry=kind==="NAND" ? cell({right:~(L&D)}) : norDL;
  const parity=kind==="NAND" ? "XOR" : "XNOR";
  return example("full-adder-"+kind.toLowerCase(), "全加算器　"+kind,
    kind+" 9個。"+parity+" を2段つなぎ、各段の最初のゲートから桁上がりを求める。",
    {A:"iL2", B:"iL4", Cin:"iL6", S:"oR4", Cout:"oR6"}, [
      [DR,   LD,   0n,        0n,   0n,   0n,   0n,        0n],
      [LUD,  gate, LR,        LD,   DR,   LD,   0n,        0n],
      [gate, LURD, LD,        gate, LUD,  gate, LR,        LD],
      [LUD,  gate, crossDown, LU,   gate, LURD, LD,        gate],
      [UR,   LU,   UD,        DR,   LUD,  gate, crossDown, LU],
      [LD,   DR,   crossDown, LU,   UR,   LU,   UR,        carry],
      [UR,   LU,   UR,        LR,   LR,   LR,   LR,        LU],
    ]);
}

export function adderVariants() {
  // XOR = (A OR B) AND NOT (A AND B). The AND also supplies the carry.
  const and=cell({right:U&D}), or=cell({right:U|D}), not=cell({up:~L});
  const sum=cell({right:L&D});
  return [
    // The last NAND receives the same signal on two different edges.
    example("half-adder-nand", "半加算器　NAND",
      "NAND 5個。最初の NAND の出力を反転して桁上がりを得る。",
      {A:"iL2", B:"iL4", S:"oR2", Cout:"oR6"}, [
        [DR,   LD,   0n,        0n,     0n],
        [LUD,  nand, LR,        LD,     DR],
        [nand, LURD, LD,        nand,   LU],
        [LUD,  nand, crossDown, LU,     0n],
        [UR,   LU,   URD,       LD,     0n],
        [0n,   0n,   UR,        nandUL, LR],
      ]),
    fullAdder("NAND"),
    // NOR(NOR(A,B), A AND B) is high exactly when one input is high.
    example("half-adder-nor", "半加算器　NOR",
      "NOR 5個。A と B をそれぞれ反転し、2つの結果を NOR に通すと桁上がりになる。",
      {A:"iL1", B:"iL5", S:"oR1", Cout:"oR5"}, [
        [LRD, LD,    DR,      LR,  norDL],
        [URD, norUL, crossUp, LD,  DU],
        [nor, LR,    LU,      nor, LUD],
        [DRU, norDL, LR,      LU,  UD],
        [LRU, LU,    0n,      0n,  UR],
      ]),
    fullAdder("NOR"),
    example("half-adder-aon", "半加算器　AND・OR・NOT",
      "A と B の OR が 1 で、桁上がりが 0 のときに和 S が 1 になる。",
      {A:"iL2", B:"iL4", S:"oR1", Cout:"oR5"}, [
        [0n,  0n,        DR,      LR, sum],
        [LRD, LR,        crossUp, LD, DU],
        [and, LRD,       not,     or, LU],
        [LRU, crossDown, LR,      LU, 0n],
        [0n,  UR,        LR,      LR, LR],
      ]),
    // Cin passes under the first half adder, then turns up to meet its
    // sum. The bottom detour aligns both carries at the final OR.
    example("full-adder-aon", "全加算器　AND・OR・NOT",
      "半加算器を2段つなぎ、各段の桁上がりの OR を Cout に出す。",
      {A:"iL3", B:"iL5", Cin:"iL7", S:"oR1", Cout:"oR5"}, [
        [0n,  0n,        0n,      0n, 0n,      0n,  0n,        DR,      LR, sum],
        [0n,  0n,        DR,      LR, sum,     LRD, LR,        crossUp, LD, DU],
        [LRD, LR,        crossUp, LD, DU,      and, LRD,       not,     or, LU],
        [and, LRD,       not,     or, turns,   LRU, crossDown, LR,      LU, 0n],
        [LRU, crossDown, LR,      LU, DU,      0n,  UR,        LR,      LR, cell({right:L|D})],
        [0n,  UR,        LR,      LR, crossUp, LD,  0n,        0n,      0n, DU],
        [LR,  LR,        LR,      LR, LU,      UR,  LR,        LR,      LR, LU],
      ]),
  ];
}
