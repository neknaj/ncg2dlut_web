# ncg2dlut_web

ncg2dlut の Web UI を実装するリポジトリ。[ncg2dlut_wat](https://github.com/neknaj/ncg2dlut_wat) の WAT から生成された WebAssembly を読み込み、回路の編集と実行に使う。

対象仕様は [ncg2dlut_spec v0.1.0](https://github.com/neknaj/ncg2dlut_spec/blob/v0.1.0/README.md)。

## ランタイムの接続確認

Node.js 24 で `npm install`、`npm test` の順に実行する。`runtime.test.ts` は npm の `@neknaj/ncg2dlut-wat` を読み込み、型検査と 2 セルのパルス伝搬を確認する。
