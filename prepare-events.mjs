import { copyFileSync, mkdirSync } from "node:fs";

// Keep the browser adapter and its Wasm together, outside the default WAT bundle.
const dist = process.argv.includes("--local")
  ? new URL("../ncg2dlut_rs/dist/", import.meta.url)
  : new URL(".", import.meta.resolve("@neknaj/ncg2dlut-rs"));
const target = new URL("./public/rs/", import.meta.url);
mkdirSync(target, { recursive: true });
for (const file of ["events.js", "events_bg.wasm", "LICENSE", "THIRD_PARTY_NOTICES.txt"]) {
  const source = file.startsWith("events") ? file : "../" + file;
  copyFileSync(new URL(source, dist), new URL(file, target));
}
