import { join } from "node:path";
import { unity } from "./fence.mjs";

const wd = join(process.cwd(), process.argv[2]);
const r = await unity(wd, { limit: 60, quit: false, method: "AidcPack.Import" });
console.log("import again", r.code, `${r.sec}s`);
