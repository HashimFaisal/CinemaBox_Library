// Runs the test suite, skipping the tests listed in test/sections-pending.txt
// (tests written for the sections removed in 3.40.0).
import { spawnSync } from "node:child_process";
import fs from "node:fs";

const names = fs.readFileSync(new URL("../test/sections-pending.txt", import.meta.url), "utf8")
  .split("\n").filter((l) => l.trim() && !l.startsWith("#"));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const files = fs.readdirSync(new URL("../test/", import.meta.url)).filter((f) => f.endsWith(".test.mjs")).map((f) => `test/${f}`);
const args = ["--test", ...(names.length ? [`--test-skip-pattern=/^(?:${names.map(esc).join("|")})$/`] : []), ...files];
const r = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(r.status ?? 1);
