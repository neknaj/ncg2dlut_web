import {U, R, D, L, loadLut} from "@neknaj/ncg2dlut-wat";
import type {Design} from "../../binary.ts";

export const {composeLut:cell} = await loadLut();

export function example(id:string, name:string, note:string, pins:Record<string,string>, rows:bigint[][], delay=100) {
  const design:Design = {width:rows[0].length, height:rows.length, luts:rows.flat()};
  return {id, name, note, io:"", samples:[] as number[], design, delay, window:32,
    signals:Object.keys(pins), pins:Object.values(pins)};
}

const halfNote = "A と B の和を S、桁上がりを Cout に出力する。";
const fullNote = "A、B、Cin の和を S、桁上がりを Cout に出力する。";
const muxNote = "Sel が 0 のときは A、1 のときは B を Y に出力する。";

export function combinationalExamples() {
  // The low bit is on the right. Each cell reads B and emits S on its
  // bottom edge, leaving the horizontal edges free for the carry chain.
  const full = cell({down:U^D^R, left:(U&D) | (R&(U^D))});
  return [
    example("half-adder", "半加算器　LUT", halfNote,
      {A:"iU1", B:"iD1", S:"oR1", Cout:"oL1"},
      [[cell({right:U^D, left:U&D})]]),
    example("full-adder", "全加算器　LUT", fullNote,
      {A:"iU1", B:"iD1", Cin:"iR1", S:"oD1", Cout:"oL1"}, [[full]]),
    example("ripple-adder", "4 bit リップルキャリー加算器",
      "A0〜A3 をすべて 1 にしてから Cin を 1 にすると、4 tick 後に Cout が 1 になる。",
      {A3:"iU1", A2:"iU2", A1:"iU3", A0:"iU4", B3:"iD1", B2:"iD2", B1:"iD3", B0:"iD4",
        Cin:"iR1", Cout:"oL1", S3:"oD1", S2:"oD2", S1:"oD3", S0:"oD4"},
      [[full, full, full, full]], 150),
    example("mux", "2 入力マルチプレクサ　LUT", muxNote,
      {A:"iL1", B:"iU1", Sel:"iD1", Y:"oR1"},
      [[cell({right:(~D & L) | (D & U)})]]),
  ];
}

export function gateExamples() {
  // In each 2 x 2 half adder the opposite corners fan out the two inputs.
  const xor = cell({right:L^D}), and = cell({down:U&R});
  const a = cell({right:U, down:U}), b = cell({up:D, left:D});
  return [
    example("half-adder-gates", "半加算器　XOR・AND", "XOR が和、AND が桁上がりを求める。",
      {A:"iU1", B:"iD2", S:"oR1", Cout:"oD1"}, [
        [a,   xor],
        [and, b],
      ]),
    // Two half adders feed an OR. The top corners delay A and Cin so
    // every path from an input to either output takes exactly six ticks.
    example("full-adder-gates", "全加算器　XOR・AND・OR", "半加算器を 2 段接続し、各段の桁上がりの論理和を Cout に出力する。",
      {A:"iL1", B:"iD2", Cin:"iR1", S:"oR2", Cout:"oD3"}, [
        [cell({down:L}), 0n, 0n, 0n, cell({down:R})],
        [a, xor, cell({right:L, down:L}), xor, cell({down:U, right:L})],
        [and, b, and, cell({up:R, left:R}), cell({left:U})],
        [cell({right:U}), cell({up:D, right:L}), cell({down:L|U}), 0n, 0n],
      ]),
    // Sel splits into an inverter and a matching buffer above the ANDs.
    example("mux-gates", "2 入力マルチプレクサ　AND・OR・NOT", "Sel とその反転信号で 2 個の AND を制御する。",
      {A:"iU1", B:"iU5", Sel:"iU3", Y:"oD3"}, [
        [cell({down:U}), cell({down:~R}), cell({left:U, right:U}), cell({down:L}), cell({down:U})],
        [cell({right:U}), cell({down:L&U}), 0n, and, cell({left:U})],
        [0n, cell({right:U}), cell({down:L|R}), cell({left:U}), 0n],
      ]),
  ];
}

export function sequentialExamples() {
  // With reset low the two-cell feedback path gives Q(t+2) = !Q(t).
  const nor = ~(U|R);
  return [
    example("oscillator", "リング発振器",
      "RST が 0 の間は 4 tick 周期で発振し、1 にすると Q が 0 で停止する。",
      {RST:"iU1", Q:"oL1"}, [[cell({left:nor, right:nor}), cell({left:L})]], 250),
  ];
}

export function logicExamples() {
  return [...combinationalExamples(), ...gateExamples(), ...sequentialExamples()];
}
