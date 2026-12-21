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
  {name:"セルの設定を変更する",steps:[
    {target:cell(4,3),text:"上から3行目、左から4列目のセルを選択する。「cell」の横に座標 (4, 3) が表示される。"},
    {target:"#empty",text:"「EMPTY」を押す。選択したセルが空になり、3行目の配線が途切れる。"},
    {target:"#wire",text:"「→」を押して、左からの入力を右へ伝える配線に戻す。"},
    {target:input,text:"3行目の左端にあるスイッチをオンにする。右端の出力がオレンジ色に点灯する。"},
  ]},
  {name:"回路を 1 tick ずつ実行する",steps:[
    {target:"#play",text:"「stop」を押して実行を一時停止する。ボタンの表示が「run」に変わる。",
      check:()=>document.querySelector("#play")?.textContent==="run"},
    {target:"#reset",text:"「reset」を押す。配線はそのまま残り、入出力と tick 数が 0 に戻る。"},
    {target:input,text:"3行目の入力スイッチをオンにする。停止中は先頭のセルの左入力だけが点灯する。"},
    {target:"#step",text:"「step」を押すたびに信号が右へ1セル進む。8回目に右端の出力が点灯する。"},
    {target:"#delay",event:"change",text:"実行間隔を 150 ms/tick に設定する。数値欄に 150 と入力し、Enter キーを押す。",
      check:()=>value("#delay")==="150"},
    {target:"#play",text:"「run」で連続実行を再開し、3行目の入力スイッチをオフにする。左から順に 150 ms 間隔で消灯する。",
      check:()=>document.querySelector("#play")?.textContent==="stop"},
  ]},
  {name:"配線をコピーして回転する",steps:[
    {target:cell(1,3),text:"3行目の配線の一部を1行目に複製する。まず、3行目の左端にあるセル (1, 3) を選択する。"},
    {target:"#extend",text:"「範囲」を押す。選択中のセルが範囲の始点になる。"},
    {target:cell(3,3),text:"セル (3, 3) を終点に指定する。「範囲」の表示が「3×1」に変わる。"},
    {target:'[data-op="copy"]',text:"「コピー」を押す。選択した3セルの設定がエディター内のクリップボードに保存される。"},
    {target:cell(4,1),text:"貼り付け先の左上にあたるセル (4, 1) を選択する。"},
    {target:'[data-op="paste"]',text:"「貼付」を押す。1行目の4列目から6列目に配線が複製される。"},
    {target:'[data-op="rotate90"]',text:"「↷ 90°」を押す。配線が時計回りに90度回転し、選択範囲が「3×1」から「1×3」に変わる。"},
    {target:"#undo",text:"「元に戻す」で回転を取り消す。1行目に貼り付けた配線と3行目の配線が右向きに戻る。"},
  ]},
  {name:"ロジアナで立ち上がりを記録する",steps:[
    {target:"#add-wave",event:"change",text:"ロジックアナライザーの「＋ 信号」から「メイン画面で選択」を選ぶ。各セルの外枠が入力、内枠が出力を表す。",
      check:()=>!!document.querySelector("#cells.picking")},
    {target:'.signal-pad:has([aria-label="(4,3) 右出力"])',text:"セル (4, 3) の内枠の右辺を押す。波形の一覧に「(4,3) 右出力」が加わる。",
      check:()=>!!document.querySelector('[data-key="o4-3R"]')},
    {target:'[data-key="o4-3R"] span',text:"波形の左側にある「(4,3) 右出力」を選択し、ラベルに「中継」と入力して Enter キーで確定する。"},
    {target:"#wave-count",event:"change",text:"「表示幅」に 128 と入力し、Enter キーを押す。直近 128 tick 分の波形が表示される。",
      check:()=>value("#wave-count")==="128"},
    {target:"#trigger-source",event:"change",text:"「トリガーなし」と表示されたメニューで「中継」を選ぶ。検出条件は「↑ 立ち上がり」、検出後の記録は 0 tick とする。",
      check:()=>value("#trigger-source")==="o4-3R"},
    {target:input,text:"3行目の入力スイッチをオンにする。「中継」が 0 から 1 に変化した時点で波形の記録が止まる。回路の実行は続く。"},
    {target:"#rearm",text:"「再待機」を押すと、波形が消えて記録が再開する。入力を一度オフにしてからオンにすると、次の立ち上がりを記録できる。"},
  ]},
  {name:"UART 端末で文字を送受信する",steps:[
    {target:"#io-open",text:"「I/O」を開き、「機器とピン設定」で「UART 端末」を選択する。"},
    {target:'#io-fields [name="tx"]',event:"change",text:"3行目の右端を回路の送信端子に指定する。TX 欄に R3 と入力し、Tab キーで次の欄に移る。",
      check:()=>value('[name="tx"]').toUpperCase()==="R3"},
    {target:'#io-fields [name="rx"]',event:"change",text:"同じ行の左端を受信端子に指定する。RX 欄に L3 と入力し、Tab キーを押す。1ビットの長さは初期値の 4 tick とする。",
      check:()=>value('[name="rx"]').toUpperCase()==="L3"},
    {target:"#io-form",event:"io-connected",text:"「接続」を押す。端末が入力 L3 を制御し、出力 R3 の信号を受信する。",
      check:()=>!!document.querySelector('#io-monitor [data-kind="uart"] form')},
    {target:"#io-monitor form",event:"submit",text:"送信欄に ABC と入力し、「送信」を押す。信号が L3 から R3 に伝わり、受信欄に ABC と表示される。"},
    {target:"#io-add",text:"同じ出力をもう1台の端末で受信する。「＋ 機器を追加」を押し、「UART 端末」を選ぶ。"},
    {target:"#io-form",event:"io-connected",text:"2台目の TX 欄に R3 と入力し、RX 欄は空欄のまま「接続」を押す。これで2台目は受信専用になる。",
      check:()=>document.querySelectorAll('#io-monitor [data-kind="uart"]').length>=2},
    {target:"#io-monitor .io-device:first-child form",event:"submit",text:"1台目から XYZ を送信する。1台目の受信欄には ABCXYZ、2台目には XYZ と表示される。"},
  ]},
  {name:"回路の履歴から分岐を作る",steps:[
    {target:"#project-name",event:"change",text:"「回路名」に「配線の練習」と入力し、Enter キーで確定する。回路はこのブラウザーに自動保存される。"},
    {target:"#checkpoint",text:"「メモを残す」を押す。「この版のメモ」に「編集前」と入力し、確定する。"},
    {target:"#versions",text:"「履歴・分岐」を開き、「編集前」と記録した版を選択する。"},
    {target:"#branch-version",text:"プレビューに目的の回路が表示されたら、「この版から分岐」を押す。"},
    {target:"#derive",event:"submit",text:"「分岐名」に「試作」と入力し、「分岐して開く」を押す。以後の編集は「試作」に保存される。"},
    {target:"#versions",text:"「履歴・分岐」を開く。「分岐の先頭へ」で「main」と「試作」を切り替え、それぞれの最新版を確認する。"},
  ]},
  {name:"回路を保存・共有する",steps:[
    {target:"#save",text:"「保存」で回路を .ncg2dlut ファイルに書き出す。「読込」でこのファイルを開くと、元の回路とは別のプロジェクトとして編集できる。"},
    {target:"#share",text:"「URLをコピー」を押す。同じブラウザーに元の版が残っていれば、その履歴を参照できる。別の環境ではコピー時点の回路が新しいプロジェクトとして開く。"},
    {target:"#versions",text:"分岐やメモを含む編集履歴を別の環境に移すため、「履歴・分岐」を開く。"},
    {target:"#history details summary",text:"「Git Bundle で履歴を保存・取り込み」を展開する。"},
    {target:"#bundle",text:"「編集中のプロジェクトの全履歴を保存 (.bundle)」を押す。すべての分岐と編集履歴を含むファイルがダウンロードされる。"},
  ]},
];
