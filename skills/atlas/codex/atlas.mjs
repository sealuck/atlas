#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { watchMap } from "./live.mjs";
import { spawn, spawnSync } from "node:child_process";
import { layoutUrl } from "../offline.mjs";
import { assets, buildMap, initMap, repoRoot } from "./runtime.mjs";

const usage = "node codex/atlas.mjs init|build|serve|live|flow [repo] [id|--status] [--port N] [--open]";
const [cmd, cwd = ".", ...args] = process.argv.slice(2);
try {
  if (!["init", "build", "serve", "live", "flow"].includes(cmd)) throw new Error(usage);
  if (!fs.statSync(cwd).isDirectory()) throw new Error("Choose a directory to map");
  let repo;
  try { repo = repoRoot(cwd); } catch { repo = fs.realpathSync(cwd); }
  if (cmd === "init" && !args.length) console.log(initMap(repo));
  else if (cmd === "build") {
    // Keep input/output paths inside this checkout. Only forward builder options with known arity.
    const options = new Set(["--summary", "--no-history", "--no-diffs", "--no-source"]);
    const values = new Set(["--commits", "--since", "--turns", "--diff-cap", "--source-kb"]);
    for (let i = 0; i < args.length; i++) {
      if (options.has(args[i])) continue;
      if (values.has(args[i]) && args[i + 1] && !args[i + 1].startsWith("--")) { i++; continue; }
      throw new Error("Unrecognized or incomplete build option: " + args[i]);
    }
    await buildMap(repo, args, false, process.env.ATLAS_HOOK === "1");
    console.log(path.join(repo, ".atlas", "atlas.html"));
  } else if (cmd === "flow") {
    const dir = initMap(repo), flows = path.join(dir, "flows");
    const status = args.length === 0 || args[0] === "--status";
    if (args.length > 1 || (!status && !/^[a-z0-9][a-z0-9-]*$/.test(args[0]))) throw new Error(usage);
    if (!status && !fs.lstatSync(flows, { throwIfNoEntry: false })?.isDirectory())
      throw new Error("Create .atlas/flows/<id>.json in this checkout first.");
    const builder = fileURLToPath(new URL("../flow/build.mjs", import.meta.url));
    const argv = status ? [repo, "--status"] : [path.join(flows, args[0] + ".json"), "--local"];
    const result = spawnSync(process.execPath, [builder, ...argv], { stdio: "inherit", windowsHide: true });
    if (result.status !== 0) throw result.error || new Error("Flow build failed.");
    if (!status) {
      if (fs.existsSync(path.join(dir, "model.json"))) await buildMap(repo, [], true, true);
    }
  } else if (cmd === "serve" || cmd === "live") {
    const open = args.includes("--open");
    const options = args.filter(arg => arg !== "--open");
    if (options.length && (options.length !== 2 || options[0] !== "--port" || !/^\d+$/.test(options[1]))) throw new Error(usage);
    const port = Number(options[1] ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
    if (cmd === "live") await buildMap(repo, [], true);
    await serve(repo, port, open, cmd === "live");
  } else throw new Error(usage);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

async function serve(repo, port, open, live) {
  const dir = path.join(repo, ".atlas");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !fs.lstatSync(path.join(dir, "atlas.html"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Build this checkout's Atlas map before serving it.");
  }
  const clients = new Set();
  const server = http.createServer((request, response) => {
    const end = status => { response.writeHead(status); response.end(); };
    if (request.headers.host !== "127.0.0.1:" + server.address().port) return end(403);
    if (request.method !== "GET" && request.method !== "HEAD") return end(405);
    const route = request.url.split("?")[0];
    const name = route === "/" ? "atlas.html" : route.slice(1);
    if (route === "/__atlas/events") {
      if (!live) return end(204);
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      response.write("event: hello\ndata: ready\n\n");
      clients.add(response);
      response.on("close", () => clients.delete(response));
      return;
    }
    const flow = name.match(/^flows\/([a-z0-9][a-z0-9-]*)\/index\.html$/);
    if (!route.startsWith("/") || (!flow && !Object.hasOwn(assets, name))) return end(404);
    let fd;
    try {
      if (!fs.lstatSync(dir).isDirectory()) return end(404);
      if (flow && (!fs.lstatSync(path.join(dir, "flows")).isDirectory() ||
          !fs.lstatSync(path.join(dir, "flows", flow[1])).isDirectory())) return end(404);
      const file = path.join(dir, name);
      if (!fs.lstatSync(file).isFile()) return end(404);
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) { fs.closeSync(fd); return end(404); }
      response.writeHead(200, {
        "Content-Type": (flow ? "text/html" : assets[name]) + "; charset=utf-8",
        "Content-Length": stat.size,
        "Cache-Control": request.url === "/" + layoutUrl ? "private, max-age=31536000, immutable" : "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'",
      });
      if (request.method === "HEAD") { fs.closeSync(fd); response.end(); return; }
      const stream = fs.createReadStream(file, { fd });
      stream.on("error", () => response.destroy());
      response.on("close", () => stream.destroy());
      stream.pipe(response);
    } catch {
      if (fd !== undefined) fs.closeSync(fd);
      end(404);
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + server.address().port + "/atlas.html";
  if (live) watchMap(repo, dir, clients);
  console.log(url);
  if (open) {
    const commands = { darwin: ["open"], win32: ["rundll32", "url.dll,FileProtocolHandler"] };
    const [program, ...prefix] = commands[process.platform] || ["xdg-open"];
    const browser = spawn(program, [...prefix, url], { stdio: "ignore" });
    const report = () => console.error("Could not open the browser. Open the printed URL manually.");
    browser.on("error", report);
    browser.on("exit", code => { if (code) report(); });
  }
}
