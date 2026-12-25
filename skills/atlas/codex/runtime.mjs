// Local Atlas operations shared by the skill and the Codex hooks.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const builder = fileURLToPath(new URL("../build.mjs", import.meta.url));
// Install assets first and replace the page last so it references files already in place.
export const assets = {
  "elk.js": "text/javascript", "index.json": "application/json",
  "diffs.json": "application/json", "source.json": "application/json", "atlas.html": "text/html",
};

export function git(repo, args, options = {}) {
  const result = spawnSync("git", ["--no-optional-locks", "-C", repo, ...args], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options,
  });
  if (result.status !== 0) throw result.error || new Error(result.stderr.toString().trim() || "Git command failed");
  return Buffer.isBuffer(result.stdout) ? result.stdout : result.stdout.trimEnd();
}

export function repoRoot(cwd) {
  return git(cwd, ["rev-parse", "--show-toplevel"]);
}

export function initMap(repo) {
  const dir = path.join(repo, ".atlas");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(".atlas must be a directory in this checkout");
  const file = path.join(dir, ".gitignore");
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(".atlas/.gitignore must be a regular file");
  const contents = stat ? fs.readFileSync(file, "utf8") : "";
  if (contents.trimEnd().split(/\r?\n/).at(-1) !== "*") {
    fs.appendFileSync(file, (contents && !contents.endsWith("\n") ? "\n" : "") + "*\n");
  }
  return dir;
}

// Lamport's bakery lock using atomic directory creation and rename. Separate tickets
// identify each owner, so recovering a dead process never removes a live owner's lock.
export async function locked(dir, name, action) {
  const prefix = ".lock-" + name + ".";
  const owner = process.pid + "." + randomUUID();
  const ticket = rank => path.join(dir, prefix + owner + "." + rank);
  const contenders = () => {
    const active = [];
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.startsWith(prefix)) continue;
      const match = /^(\d+)\.([a-f0-9-]+)\.(\d+)$/.exec(entry.slice(prefix.length));
      if (!match) continue;
      try { process.kill(Number(match[1]), 0); } catch (error) {
        if (error.code === "ESRCH") {
          try { fs.rmdirSync(path.join(dir, entry)); } catch (e) { if (e.code !== "ENOENT") throw e; }
          continue;
        }
      }
      active.push({ owner: match[1] + "." + match[2], rank: Number(match[3]) });
    }
    return active;
  };
  let rank = 0;
  fs.mkdirSync(ticket(rank));
  try {
    const next = 1 + Math.max(0, ...contenders().map(other => other.rank));
    fs.renameSync(ticket(rank), ticket(next));
    rank = next;
    while (contenders().some(other => other.rank < rank || (other.rank === rank && other.owner < owner))) {
      await delay(50);
    }
    return await action();
  } finally {
    fs.rmdirSync(ticket(rank));
  }
}

export async function buildMap(repo, args = [], quiet = false, automatic = false) {
  const dir = initMap(repo);
  await locked(dir, "build", () => {
    if (!fs.lstatSync(path.join(dir, "model.json")).isFile()) throw new Error("Expected an ordinary local model.json");
    const stage = fs.mkdtempSync(path.join(dir, ".build-"));
    try {
      const result = spawnSync(process.execPath, [builder, path.join(dir, "model.json"), "--local", "--staged",
        ...args, "--out", path.join(stage, "atlas.html")], { stdio: quiet ? "ignore" : "inherit" });
      if (result.status !== 0) throw result.error || new Error("Atlas build failed. Run the build command for diagnostics.");
      for (const name of Object.keys(assets)) {
        if (name === "elk.js") continue; // shared with Flow, installed atomically in place
        const src = path.join(stage, name), dst = path.join(dir, name);
        if (fs.existsSync(src)) fs.renameSync(src, dst);
        else fs.rmSync(dst, { force: true });
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });
  if (automatic) return;
  let gitPath;
  try { gitPath = git(repo, ["rev-parse", "--git-path", "atlas"]); } catch { return; }
  const state = path.resolve(repo, gitPath);
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(state).isDirectory()) throw new Error("Expected an ordinary Atlas state directory");
  const mark = path.join(state, "enabled");
  try { fs.writeFileSync(mark, path.join(dir, "model.json") + "\n", { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST" || !fs.lstatSync(mark).isFile()) throw error; }
}
