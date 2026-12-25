// Live updates use the normal local builder so asset replacement, locking,
// offline rendering and source export rules are identical to manual builds.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export function watchMap(repo, dir, clients) {
  const tell = (event) => {
    for (const res of clients) res.write("event: " + event + "\ndata: " + Date.now() + "\n\n");
  };
  let building = false, queued = false, timer, settle;
  function rebuild() {
    if (building) { queued = true; return; }
    building = true;
    queued = false;
    tell("building");
    const child = spawn(process.execPath, [fileURLToPath(new URL("atlas.mjs", import.meta.url)), "build", repo],
      { stdio: ["ignore", "ignore", "inherit"], windowsHide: true, env: { ...process.env, ATLAS_HOOK: "1" } });
    child.on("error", error => console.error(error.message));
    child.on("close", code => {
      building = false;
      if (code !== 0) tell("failed");
      if (queued) rebuild();
    });
  }
  const page = path.join(dir, "atlas.html");
  let previous = fs.statSync(page).mtimeMs;
  const watcher = fs.watch(repo, { recursive: true }, (_, name) => {
    const file = String(name || "").replaceAll("\\", "/");
    if (file === ".atlas/atlas.html") {
      clearTimeout(settle);
      settle = setTimeout(() => {
        const time = fs.statSync(page, { throwIfNoEntry: false })?.mtimeMs;
        if (time && time !== previous) { previous = time; tell("change"); }
      }, 150);
      return;
    }
    // A tracked build/ directory can contain source files. Ignore only artifacts,
    // third party folders, Git internals and transient editor files here.
    if (!file || /(^|\/)(node_modules|\.git|__pycache__|\.venv)(\/|$)|(~|\.tmp|\.swp)$/.test(file)) return;
    if (file.startsWith(".atlas/") && file !== ".atlas/model.json") return;
    if (file === ".atlas") return;
    clearTimeout(timer);
    timer = setTimeout(rebuild, 850);
  });
  watcher.on("error", error => { console.error(error.message); tell("failed"); });
  setInterval(() => { for (const res of clients) res.write(": ping\n\n"); }, 25000).unref();
}
