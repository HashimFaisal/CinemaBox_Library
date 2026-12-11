// Writes public/nuvio-collections.json (src/collections.js) from the manifest.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../src/addon.js";
import { nuvioCollections } from "../src/collections.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "nuvio-collections.json");
const list = nuvioCollections(buildManifest(""));
fs.writeFileSync(OUT, JSON.stringify(list, null, 2) + "\n");
console.log(`nuvio collections: ${list.length} collections, ${list.reduce((n, c) => n + c.folders.length, 0)} folders`);
