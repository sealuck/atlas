#!/usr/bin/env node
// Use the official CLI with a one-invocation source override. Keep the user's
// registered Git marketplace (including its branch) for future updates.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "skills", "atlas");
const manifest = JSON.parse(fs.readFileSync(path.join(source, ".codex-plugin", "plugin.json"), "utf8"));

function codex() {
  if (process.platform !== "win32") return "codex";
  const bin = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin");
  if (bin && fs.existsSync(bin)) {
    const candidates = fs.readdirSync(bin, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile() && e.name.toLowerCase() === "codex.exe")
      .map(e => path.join(e.parentPath ?? e.path, e.name));
    if (candidates.length) return candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }
  return "codex.exe";
}

try {
  const output = execFileSync(codex(), ["plugin", "add", "atlas@atlas-local", "--json",
    "-c", 'marketplaces.atlas-local.source_type="local"',
    "-c", "marketplaces.atlas-local.source=" + JSON.stringify(path.resolve(root))],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const plugin = JSON.parse(output);
  if (plugin.version !== manifest.version || !plugin.installedPath) throw new Error("Unexpected plugin version or location");
  for (const file of ["codex/atlas.mjs", "codex/skills/flow/SKILL.md", "flow/viewer.html",
    "offline.mjs", "vendor/elkjs/elk.bundled.js.gz"]) {
    if (!fs.readFileSync(path.join(source, file)).equals(fs.readFileSync(path.join(plugin.installedPath, file))))
      throw new Error("Installed file differs from this checkout: " + file);
  }
  console.log("Installed Atlas " + plugin.version + " at " + plugin.installedPath + ". Open a new local Codex thread.");
} catch (error) {
  console.error("Atlas installation failed:", error.message);
  process.exitCode = 1;
}
