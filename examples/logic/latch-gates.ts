import {U, R, D, L} from "@neknaj/ncg2dlut-wat";
import {cell, example} from "./basic.ts";

const LD=cell({down:L}), LU=cell({up:L}), LR=cell({right:L});
const UR=cell({right:U}), DR=cell({right:D}), not=cell({right:~L});

// Q = set OR (enableFeedback AND previousQ). The two middle rows
// of each latch end with this four-cell loop. One cell per tick means
// the write condition must cover four ticks to replace all four phases.
const output=[cell({right:L|D}), cell({right:L, down:L})];
const feedback=[cell({up:L&R}), cell({left:U})];

// The S path turns twice to match the inverter and AND on the R path.
// With both inputs low the AND passes the stored bit, initially zero.
const sr=[
  [LD,  0n, 0n],
  [UR,  ...output],
  [not, ...feedback],
];

export function latchGateExamples() {
  return [
    example("sr-latch-gates", "SR ラッチ（基本ゲート）",
      "S でセット、R でリセットする（S 優先）。入力は 4 tick 以上固定する。",
      {S:"iL1", R:"iL3", Q:"oR2"}, sr, 50),
    // Both AND gates sample EN and their data at the same tick.
    example("gated-sr-latch-gates", "ゲート付き SR ラッチ（基本ゲート）",
      "EN = 1 で S と R を 4 tick 以上固定し、EN = 0 で値を保持する（S 優先）。",
      {S:"iL1", R:"iL5", EN:"iL3", Q:"oR3"}, [
        [LD, 0n,               0n, 0n, 0n],
        [UR, cell({right:L&D}), ...sr[0]],
        [LR, cell({up:L, down:L}), ...sr[1]],
        [DR, cell({right:L&U}), ...sr[2]],
        [LU, 0n,               0n, 0n, 0n],
      ], 50),
    // EN selects D or the feedback branch. A buffer after the data AND
    // balances the NOT and AND on the feedback branch.
    example("d-latch-gates", "D ラッチ（基本ゲート）",
      "EN = 1 で D を 4 tick 以上固定し、EN = 0 で値を保持する。",
      {D:"iL1", EN:"iL3", Q:"oR2"}, [
        [LD,                    0n,  0n, 0n],
        [cell({right:U&D}),     LR,  ...output],
        [cell({up:L, right:L}), not, ...feedback],
      ], 50),
  ];
}
