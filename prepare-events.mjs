import { copyFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import "./decoder/build.mjs";
import {buildWasm} from "./build-wasm.mjs";

buildWasm("analysis",new URL("./analysis/",import.meta.url));

// Keep the browser adapter and its Wasm together, outside the default WAT bundle.
function prepare(dist, dir, root = new URL("../", dist)) {
  const target = new URL("./public/" + dir + "/", import.meta.url);
  mkdirSync(target, { recursive: true });
  for (const file of ["events.js", "events_bg.wasm", "LICENSE", "THIRD_PARTY_NOTICES.txt"]) {
    copyFileSync(new URL(file, file.startsWith("events") ? dist : root), new URL(file, target));
  }
}
// The 0.1.0 npm engine has no large-board scheduler yet.
const local = new URL("../ncg2dlut_rs/", import.meta.url);
execFileSync(process.execPath, ["build.mjs"], {cwd:local, stdio:"inherit"});
const dev = new URL("dist/", local);
prepare(dev, "rs-large");
execFileSync(process.execPath, ["build.mjs","--simd"], {cwd:local, stdio:"inherit"});
prepare(new URL("target/simd/", local), "rs-simd", local);
prepare(process.argv.includes("--local") ? dev : new URL(".", import.meta.resolve("@neknaj/ncg2dlut-rs")), "rs");
