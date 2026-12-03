#!/usr/bin/env node
// Download the published data export (the current run) from the live site into a local folder
// that `npm run dev` / `npm run preview` serve at /data, so the site runs without a warehouse.
//
//   node scripts/fetch-live-data.mjs                  # -> ../.data-export (the dev server default)
//   node scripts/fetch-live-data.mjs --dest /tmp/data --base https://floods.alexkholland.dev
//
// Reads /data/manifest.json, then the run's own manifest (/data/<run_id>/manifest.json) for the
// file list, downloads every file (8 at a time) and checks its sha256 against that list. The data
// is public; no credentials are involved.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const here = dirname(fileURLToPath(import.meta.url));
const base = opt("--base", "https://floods.alexkholland.dev").replace(/\/+$/, "");
const dest = resolve(opt("--dest", join(here, "..", "..", ".data-export")));
const RUN_ID = /^[0-9]{8}T[0-9]{6}Z-[a-z0-9]+$/;

async function get(path) {
  const res = await fetch(`${base}/data/${path}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function save(path, bytes) {
  const f = join(dest, path);
  await mkdir(dirname(f), { recursive: true });
  await writeFile(f, bytes);
}

const publicBytes = await get("manifest.json");
const pub = JSON.parse(publicBytes.toString("utf8"));
if (!RUN_ID.test(pub.run_id)) throw new Error(`unexpected run_id ${JSON.stringify(pub.run_id)}`);
const runBytes = await get(`${pub.run_id}/manifest.json`);
const files = JSON.parse(runBytes.toString("utf8")).files;
console.log(`run ${pub.run_id}: ${files.length} files from ${base} -> ${dest}`);

let done = 0;
let bytes = 0;
const queue = [...files];
async function worker() {
  for (let f = queue.shift(); f; f = queue.shift()) {
    if (f.path.includes("..") || f.path.startsWith("/")) throw new Error(`unsafe path ${f.path}`);
    const body = await get(`${pub.run_id}/${f.path}`);
    const sha = createHash("sha256").update(body).digest("hex");
    if (sha !== f.sha256) throw new Error(`${f.path}: sha256 ${sha} != manifest ${f.sha256}`);
    await save(join(pub.run_id, f.path), body);
    done += 1;
    bytes += body.length;
    if (done % 250 === 0) console.log(`  ${done}/${files.length}`);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
await save(join(pub.run_id, "manifest.json"), runBytes);
await save("manifest.json", publicBytes); // last, like the exporter: points at a complete run
console.log(`done: ${done} files, ${(bytes / 1e6).toFixed(1)} MB, every sha256 matches the run manifest`);
