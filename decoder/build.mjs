import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {homedir} from "node:os";
import {readFileSync} from "node:fs";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const run = (cmd, ...args) => execFileSync(cmd, args, {cwd, stdio:"inherit"});
const sysroot = execFileSync("rustc", ["--print","sysroot"], {cwd,encoding:"utf8"}).trim();
const roots = [homedir(), cwd.slice(0,-1), sysroot];
run("cargo","rustc","--locked","--release","--target","wasm32-unknown-unknown","--",
  ...roots.map((path,i) => `--remap-path-prefix=${path}=build-${i}`));
run("wasm-bindgen","--target","web","--out-dir","pkg","--out-name","decoder",
  "target/wasm32-unknown-unknown/release/ncg2dlut_decoder.wasm");
const wasm = readFileSync(new URL("./pkg/decoder_bg.wasm", import.meta.url),"utf8").replaceAll("\\","/");
if (roots.some(path=>wasm.includes(path.replaceAll("\\","/")+"/")) ||
    /(?:\b[a-z]:\/|\/(?:users|home)\/[^/\s]+\/)/i.test(wasm)) throw new Error("Local path in decoder");
