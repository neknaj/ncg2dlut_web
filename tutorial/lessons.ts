// Each lesson starts in a new, editable 8 × 5 project. Targets are normal
// editor controls. The guide observes the user's actions without replaying them.
export type Step = {
  target:string; text:string; event?:"change"|"submit"|"io-connected";
  check?:()=>boolean;
};
type Lesson = {name:string; steps:Step[]};
const value=(selector:string)=>document.querySelector<HTMLInputElement>(selector)?.value??"";
const cell=(x:number,y:number)=>'#cells button[aria-label="セル '+((y-1)*8+x)+'"]';
const input='.port[data-pin="L3"]';

export const lessons:Lesson[]=[
  {name:"セルの選択と編集",steps:[
    {target:cell(4,3),text:"3 行目の左から 4 マス目を選択する。セルの設定欄に座標 (4, 3) が表示される。"},
    {target:"#empty",text:"「EMPTY」を押す。選択したセルの設定が消え、盤面から矢印が消える。"},
    {target:"#wire",text:"プリセットの「→」を押す。選択したセルに右向きの矢印が戻る。"},
    {target:input,text:"左端の 3 番のスイッチを押す。入力は水色、出力はオレンジで点灯する。もう一度押すと元に戻る。"},
  ]},
  {name:"実行・停止と 1 tick の操作",steps:[
    {target:"#play",text:"「stop」を押す。実行が止まり、ボタンは「run」に変わる。",
      check:()=>document.querySelector("#play")?.textContent==="run"},
    {target:"#reset",text:"「reset」を押す。盤面の配置を維持して、出力と tick が 0 に戻る。"},
    {target:input,text:"左端 3 番の入力をオンにする。停止中の案内が表示される。"},
    {target:"#step",text:"「step」を 1 回ずつ押す。tick の数値と点灯位置が変化する。"},
    {target:"#delay",event:"change",text:"実行速度の数値欄を 150 にして Enter を押す。単位には ms/tick を使う。",
      check:()=>value("#delay")==="150"},
    {target:"#play",text:"「run」で連続実行に戻し、左端の入力を切り替える。実行中も盤面を編集できる。",
      check:()=>document.querySelector("#play")?.textContent==="stop"},
  ]},
  {name:"範囲選択・コピー・回転",steps:[
    {target:cell(1,3),text:"3 行目の一番左の矢印を選ぶ。ここをコピー範囲の始点にする。"},
    {target:"#extend",text:"「範囲」を押す。次に選ぶセルが範囲の終点になる。"},
    {target:cell(3,3),text:"同じ行の左から 3 マス目を選ぶ。「範囲 3×1」を確認する。ドラッグでも範囲を選べる。"},
    {target:'[data-op="copy"]',text:"「コピー」を押す。選択範囲の設定を一時保存する。"},
    {target:cell(4,1),text:"1 行目の左から 4 マス目を選ぶ。貼り付け先はこのセルを左上とする。"},
    {target:'[data-op="paste"]',text:"「貼付」を押す。コピーした 3 マスが 1 行目に並ぶ。"},
    {target:'[data-op="rotate90"]',text:"「↷ 90°」で選択範囲を右へ回転する。矢印が下向きになる。"},
    {target:"#undo",text:"「元に戻す」を押す。直前の回転だけを取り消せる。"},
  ]},
  {name:"ロジアナで信号を追う",steps:[
    {target:"#add-wave",event:"change",text:"波形欄の「＋ 信号」から「メイン画面で選択」を選ぶ。各セルの外側が入力、内側が出力になる。",
      check:()=>!!document.querySelector("#cells.picking")},
    {target:'.signal-pad:has([aria-label="(4,3) 右出力"])',text:"(4, 3) の内側の右辺を押す。波形欄に「(4,3) 右出力」が追加される。",
      check:()=>!!document.querySelector('[data-key="o4-3R"]')},
    {target:'[data-key="o4-3R"] span',text:"追加した波形の名前を押し、ラベルを入力して Enter で確定する。波形名をドラッグすると並べ替えられる。"},
    {target:"#wave-count",event:"change",text:"「表示幅」の数値を 128 にする。波形欄に直近 128 tick が入る。",
      check:()=>value("#wave-count")==="128"},
    {target:"#trigger-source",event:"change",text:"「トリガーなし」から追加した信号を選ぶ。条件は「↑ 立ち上がり」にする。",
      check:()=>value("#trigger-source")==="o4-3R"},
    {target:input,text:"左端の 3 番をオンにする。立ち上がりで波形の記録が止まる。盤面の実行は続く。"},
    {target:"#rearm",text:"「再待機」で記録を再開する。連続表示に戻すには「トリガーなし」を選ぶ。"},
  ]},
  {name:"I/O 機器を接続する",steps:[
    {target:"#io-open",text:"「I/O」を押す。機器の欄に「UART 端末」が表示される。"},
    {target:'#io-fields [name="tx"]',event:"change",text:"TX に R3 を入力する。欄を選んだ状態で盤面右端の 3 番を押しても指定できる。",
      check:()=>value('[name="tx"]').toUpperCase()==="R3"},
    {target:'#io-fields [name="rx"]',event:"change",text:"RX に L3 を入力する。tick/bit は 4 のままにする。",
      check:()=>value('[name="rx"]').toUpperCase()==="L3"},
    {target:"#io-form",event:"io-connected",text:"「接続」を押す。L3 のスイッチが緑に変わり、端末が入力を制御する。",
      check:()=>!!document.querySelector('#io-monitor [data-kind="uart"] form')},
    {target:"#io-monitor form",event:"submit",text:"送信欄に ABC と入力して「送信」を押す。受信欄に ABC が戻る。"},
    {target:"#io-add",text:"「＋ 機器を追加」を押す。もう 1 台の UART 端末を同じ回路につなぐ。"},
    {target:"#io-form",event:"io-connected",text:"TX だけに R3 を指定して「接続」を押す。L3 の入力は最初の端末が制御する。",
      check:()=>document.querySelectorAll('#io-monitor [data-kind="uart"]').length>=2},
    {target:"#io-monitor .io-device:first-child form",event:"submit",text:"最初の端末から XYZ を送信する。両方の受信欄に同じ文字列が現れる。"},
  ]},
  {name:"回路名・履歴・分岐",steps:[
    {target:"#project-name",event:"change",text:"「回路名」を好きな名前に書き換え、Enter で確定する。編集内容はこのブラウザーに自動保存される。"},
    {target:"#checkpoint",text:"「メモを残す」を押し、現在の版に「編集前」と記録する。"},
    {target:"#versions",text:"「履歴・分岐」を開く。今の回路の履歴から、メモを付けた版を選ぶ。"},
    {target:"#branch-version",text:"プレビューを確認して「この版から分岐」を押す。"},
    {target:"#derive",event:"submit",text:"分岐名を入力して「分岐して開く」を押す。以後の編集は新しい分岐に保存される。"},
    {target:"#versions",text:"再度「履歴・分岐」を開く。分岐の先頭を切り替えて、元の履歴と新しい版を確認する。"},
  ]},
  {name:"ファイルと URL で共有する",steps:[
    {target:"#save",text:"「保存」で .ncg2dlut ファイルをダウンロードする。回路の寸法と各セルの設定を保存できる。"},
    {target:"#share",text:"「URLをコピー」で共有リンクを取得する。小規模な回路では回路と I/O、波形の設定をまとめて共有できる。"},
    {target:"#versions",text:"履歴も一緒に渡すときは「履歴・分岐」を開く。"},
    {target:"#history details summary",text:"「Git Bundle で履歴を保存・取り込み」を開く。"},
    {target:"#bundle",text:"「編集中のプロジェクトの全履歴を保存」で .bundle を保存する。受け取ったファイルは開始画面の「ファイルを開く」から読み込める。"},
  ]},
];
