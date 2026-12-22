import {buildWasm} from "../build-wasm.mjs";

buildWasm("decoder",new URL(".",import.meta.url));
