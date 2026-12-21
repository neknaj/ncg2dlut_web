import {logicExamples} from "./basic.ts";
import {singleGates} from "./gates.ts";
import {gateVariants} from "./gate-variants.ts";
import {adderVariants} from "./adder-variants.ts";
import {latchExamples} from "./latches.ts";
import {latchGateExamples} from "./latch-gates.ts";

export function logicFixtures() {
  return [...singleGates(), ...gateVariants(), ...logicExamples(), ...adderVariants(),
    ...latchExamples(), ...latchGateExamples()];
}

// Keep alternate implementations of the same function adjacent.
const adders = (id:string) => ["", "-gates", "-aon", "-nand", "-nor"].map(s=>id+s);
export const logicGroups = [
  {title:"基本ゲート", ids:["not","and","or","xor","nand","nor","xnor"]},
  {title:"NAND・NOR の応用", ids:["not","and","or","xor"].flatMap(id=>[id+"-nand",id+"-nor"]),
    hint:"配線と分岐には BUF を使い、論理演算には NAND または NOR の一方だけを使う。"},
  {title:"加算器", ids:[...adders("half-adder"), ...adders("full-adder"), "ripple-adder"],
    hint:"同じ入力で和 S と桁上がり Cout が確定するまでの tick 数を比較できる。"},
  {title:"マルチプレクサ", ids:["mux","mux-gates"]},
  {title:"ラッチ・発振器", ids:["sr-latch","sr-latch-gates","gated-sr-latch","gated-sr-latch-gates",
    "d-latch","d-latch-gates","jk-latch","t-latch","oscillator"],
    hint:"stop で停止し、step で 1 tick ずつ進めて信号の変化を観察する。"},
];
