import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

// Pin the same file as the hosted viewers. Changing either template requires
// updating the vendored package and checksum together.
const version = "0.9.3";
const bundleSize = 1606238;
const sha256 = "b0745abd7f23cd91690a1587e377edbe19fd7233c783300290936720546216d4";
const cdn = "https://cdn.jsdelivr.net/npm/elkjs@" + version + "/lib/elk.bundled.js";
export const layoutUrl = "elk.js?v=" + version + "-" + sha256.slice(0, 16);

export function localPage(tpl, prefix = "") {
  if (!tpl.includes('src="' + cdn + '"')) throw new Error("Update the local ELK bundle to match the viewer");
  return tpl.replace(/^<link [^>]*href="https:\/\/fonts\.googleapis\.com[^"]*"[^>]*>\r?\n/gm, "")
    .replace(cdn, prefix + layoutUrl)
    .replace(" (it comes from cdn.jsdelivr.net). Check the connection and reload.", ". Rebuild this local map and reload.");
}

export function installLayout(dir) {
  const elkDir = fileURLToPath(new URL("./vendor/elkjs/", import.meta.url));
  const license = fs.readFileSync(path.join(elkDir, "LICENSE.md"), "utf8").replaceAll("\r\n", "\n");
  const notice = Buffer.from("/*! elkjs " + version + ", source: https://github.com/kieler/elkjs/tree/" + version + "\n" + license + "\n*/\n");
  const file = path.join(dir, "elk.js");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  const valid = code => createHash("sha256").update(code).digest("hex") === sha256;
  if (stat && !stat.isFile()) throw new Error("Expected a regular elk.js");
  if (stat?.size === notice.length + bundleSize) {
    const cached = fs.readFileSync(file);
    if (cached.subarray(0, notice.length).equals(notice) && valid(cached.subarray(notice.length))) return;
  }
  const code = gunzipSync(fs.readFileSync(path.join(elkDir, "elk.bundled.js.gz")));
  if (code.length !== bundleSize || !valid(code)) throw new Error("ELK bundle checksum mismatch");
  const output = Buffer.concat([notice, code]);
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, output, { flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
