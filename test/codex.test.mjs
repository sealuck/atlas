import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const plugin = fileURLToPath(new URL("../skills/atlas/", import.meta.url));
const cli = path.join(plugin, "codex/atlas.mjs");
const hook = path.join(plugin, "codex/turn.mjs");
const model = { name: "Library", root: { id: "w", kind: "world", name: "Library", children: [
  { id: "loans", name: "Loans", paths: ["**"] }
] } };
const git = async (repo, ...args) => (await exec("git", ["-C", repo, ...args])).stdout.trim();
const command = (cmd, repo, ...args) => exec(process.execPath, [cli, cmd, repo, ...args]);
const read = (file) => fs.readFileSync(file, "utf8");
const indexBytes = async (repo) => fs.readFileSync(path.resolve(repo, await git(repo, "rev-parse", "--git-path", "index")));
const turns = (gitDir) => read(path.join(gitDir, "atlas/turns.jsonl")).trim().split("\n").map(line => JSON.parse(line));

async function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "atlas repo "));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "config", "user.email", "test@example.invalid");
  await git(repo, "config", "user.name", "Atlas Test");
  fs.writeFileSync(path.join(repo, "loan.js"), "export const loan = 1;\n");
  await git(repo, "add", "loan.js");
  await git(repo, "commit", "-qm", "Initial loans");
  return repo;
}

async function mapped(repo, build = true) {
  await command("init", repo);
  fs.writeFileSync(path.join(repo, ".atlas/model.json"), JSON.stringify(model));
  if (build) await command("build", repo);
}

async function event(repo, hook_event_name, ids = {}) {
  const c = spawn(process.execPath, [hook], { stdio: ["pipe", "pipe", "pipe"] });
  c.stdin.end(JSON.stringify({ cwd: repo, session_id: "s1", turn_id: "t1", prompt: "Change loans", hook_event_name, ...ids }));
  let stdout = "", stderr = "";
  c.stdout.on("data", chunk => stdout += chunk);
  c.stderr.on("data", chunk => stderr += chunk);
  const code = await new Promise(resolve => c.on("close", resolve));
  assert.equal(code, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout.trim(), "");
}

test("unmapped checkouts and unchanged turns stay quiet", async t => {
  const repo = await fixture(t);
  await event(repo, "UserPromptSubmit");
  await event(repo, "Stop");
  assert.ok(!fs.existsSync(path.join(repo, ".atlas")));
  assert.ok(!fs.existsSync(path.join(repo, ".git/atlas")));
  await mapped(repo, false);
  await command("init", repo);
  assert.equal(read(path.join(repo, ".atlas/.gitignore")), "*\n");
  assert.equal(await git(repo, "status", "--porcelain"), "");
  await event(repo, "UserPromptSubmit");
  await event(repo, "Stop");
  assert.ok(!fs.existsSync(path.join(repo, ".atlas/atlas.html")));
  assert.ok(!fs.existsSync(path.join(repo, ".git/atlas/turns.jsonl")));
  assert.equal(await git(repo, "for-each-ref", "--format=%(refname)", "refs/atlas"), "");
});

test("records overlapping turns, preserves staging, and ignores preexisting edits and Atlas output", async t => {
  const repo = await fixture(t);
  await mapped(repo);
  fs.writeFileSync(path.join(repo, "pending.js"), "export const pending = 1;\n");
  await git(repo, "add", "pending.js");
  fs.appendFileSync(path.join(repo, "pending.js"), "// unstaged\n");
  const index = await indexBytes(repo);
  const head = await git(repo, "rev-parse", "HEAD");
  await Promise.all(["a", "b"].map(turn_id => event(repo, "UserPromptSubmit", { turn_id })));
  fs.appendFileSync(path.join(repo, "loan.js"), "// changed\n");
  fs.writeFileSync(path.join(repo, "new.js"), "export const added = true;\n");
  fs.writeFileSync(path.join(repo, ".atlas/other.txt"), "generated");
  await Promise.all(["a", "b", "b"].map(turn_id => event(repo, "Stop", { turn_id })));
  const records = turns(path.join(repo, ".git"));
  assert.equal(records.length, 2);
  assert.equal(new Set(records.map(r => r.id)).size, 2);
  for (const r of records) {
    assert.equal(r.agent, "Codex");
    assert.equal(await git(repo, "diff", "--name-only", r.a, r.b), "loan.js\nnew.js");
    assert.equal(await git(repo, "rev-parse", "refs/atlas/turns/" + r.id + "/a"), r.a);
    assert.equal(await git(repo, "rev-parse", "refs/atlas/turns/" + r.id + "/b"), r.b);
  }
  assert.deepEqual(await indexBytes(repo), index);
  assert.equal(await git(repo, "rev-parse", "HEAD"), head);
  assert.equal(await git(repo, "branch", "--show-current"), "main");
  const html = read(path.join(repo, ".atlas/atlas.html"));
  assert.ok(records.every(r => html.includes("t-" + r.id)));
  assert.ok(fs.existsSync(path.join(repo, ".atlas/diffs.json")));
});

test("Codex rebuilds C++ and Python dependencies and records the changed edges", async t => {
  const repo = await fixture(t);
  await mapped(repo);
  const write = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  write(".atlas/model.json", JSON.stringify({ ...model, includeRoots: ["api"] }));
  fs.mkdirSync(path.join(repo, "api"));
  fs.mkdirSync(path.join(repo, "app/src/lib"), { recursive: true });
  write("api/old.hpp", "");
  write("api/new.hpp", "");
  write("loan.cpp", "#include <old.hpp>\n");
  write("app/src/lib/a.py", "x = 1\n");
  write("app/src/lib/b.py", "y = 2\n");
  write("app/src/main.py", "from lib.a import x\n");

  await event(repo, "UserPromptSubmit");
  write("loan.cpp", "#include <new.hpp>\n");
  write("app/src/main.py", "from lib.a import x\nfrom lib.b import y\n");
  await event(repo, "Stop");

  const html = read(path.join(repo, ".atlas/atlas.html"));
  const data = JSON.parse(html.split("const DATA=")[1].split("</script>")[0].trim().replace(/;$/, ""));
  const added = [["f:loan.cpp", "f:api/new.hpp"], ["f:app/src/main.py", "f:app/src/lib/b.py"]];
  assert.deepEqual(new Set(data.edges.map(e => [e.s, e.t])), new Set([
    ...added, ["f:app/src/main.py", "f:app/src/lib/a.py"],
  ]));
  assert.equal(data.history.turns.length, 1);
  const { add, del } = data.history.turns[0].edges;
  assert.deepEqual(new Set(add), new Set(added));
  assert.deepEqual(del, [["f:loan.cpp", "f:api/old.hpp"]]);
});

test("branch changes and same-tree commits refresh history without inventing code edits", async t => {
  const repo = await fixture(t);
  await mapped(repo);
  await event(repo, "UserPromptSubmit");
  await git(repo, "switch", "-qc", "alternate");
  await event(repo, "Stop");
  assert.ok(fs.existsSync(path.join(repo, ".atlas/atlas.html")));
  await event(repo, "UserPromptSubmit", { turn_id: "t2" });
  await git(repo, "commit", "--allow-empty", "-qm", "Only history changed");
  await event(repo, "Stop", { turn_id: "t2" });
  assert.ok(read(path.join(repo, ".atlas/atlas.html")).includes("Only history changed"));
  assert.ok(!fs.existsSync(path.join(repo, ".git/atlas/turns.jsonl")));
});

test("linked worktree uses its own state without requiring a shared exclude file", async t => {
  const repo = await fixture(t);
  const worktree = path.join(path.dirname(repo), path.basename(repo) + "-linked");
  await git(repo, "worktree", "add", "-qb", "linked", worktree);
  t.after(() => fs.rmSync(worktree, { recursive: true, force: true }));
  fs.rmSync(path.join(repo, ".git/info/exclude"));
  await mapped(worktree);
  assert.equal(await git(worktree, "status", "--porcelain"), "");
  await event(worktree, "UserPromptSubmit");
  fs.appendFileSync(path.join(worktree, "loan.js"), "// linked\n");
  await event(worktree, "Stop");
  assert.equal(turns(await git(worktree, "rev-parse", "--absolute-git-dir")).length, 1);
  assert.ok(!fs.existsSync(path.join(repo, ".git/atlas")));
  assert.equal(read(path.join(repo, "loan.js")), "export const loan = 1;\n");
});

test("viewer serves only generated artifacts on loopback", async t => {
  const repo = await fixture(t);
  await mapped(repo);
  const atlas = path.join(repo, ".atlas");
  fs.writeFileSync(path.join(atlas, "atlas.html"), "<h1>Library</h1>");
  fs.writeFileSync(path.join(atlas, "elk.js"), "/* layout */");
  try { fs.symlinkSync(path.join(repo, ".git/config"), path.join(atlas, "source.json")); }
  catch (e) {
    if (process.platform !== "win32" || e.code !== "EPERM") throw e;
    // Use an available Windows reparse point when file symlinks require privileges.
    fs.symlinkSync(path.join(repo,".git"), path.join(atlas,"source.json"), "junction");
  }
  const c = spawn(process.execPath, [cli, "serve", repo, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => c.kill());
  const lines = createInterface({ input: c.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  assert.ok(!first.done, "server should print its URL");
  const url = new URL(first.value);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal((await (await fetch(url)).text()), "<h1>Library</h1>");
  assert.equal((await fetch(new URL("elk.js", url))).status, 200);
  for (const name of ["model.json", ".git/config", "source.json", "other.js"]) {
    assert.equal((await fetch(new URL(name, url))).status, 404, name);
  }
  assert.equal((await fetch(url, { method: "POST" })).status, 405);
});


test("local build also works in a plain directory without Git metadata", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-plain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await mapped(dir);
  fs.writeFileSync(path.join(dir, "run.js"), "export const hello = 'world';");
  await command("build", dir);
  assert.ok(read(path.join(dir, ".atlas/atlas.html")).includes("run.js"));
  assert.equal(read(path.join(dir, ".atlas/.gitignore")), "*\n");
  assert.ok(!fs.existsSync(path.join(dir, ".git")));
});

test("serve --open launches the browser for the printed URL", { skip: process.platform === "win32" }, async t => {
  const repo = await fixture(t);
  await mapped(repo);
  fs.writeFileSync(path.join(repo, ".atlas/atlas.html"), "<h1>Library</h1>");
  const bin = path.join(repo, "bin");
  fs.mkdirSync(bin);
  const marker = path.join(repo, "opened-url");
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  fs.writeFileSync(path.join(bin, opener), '#!/bin/sh\nprintf "%s" "$1" > "$OPENED_URL"\n', { mode: 0o755 });
  const c = spawn(process.execPath, [cli, "serve", repo, "--open", "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, OPENED_URL: marker },
  });
  t.after(() => c.kill());
  const line = await createInterface({ input: c.stdout })[Symbol.asyncIterator]().next();
  assert.ok(!line.done, "server should print its URL");
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(read(marker), line.value);
});

test("Codex requires a successful local build and honours both turn opt-outs", async t => {
  const repo = await fixture(t);
  await mapped(repo, false);
  const state = path.join(repo, ".git/atlas");
  await event(repo, "UserPromptSubmit");
  assert.equal(fs.existsSync(state), false);
  await command("build", repo);
  assert.ok(fs.existsSync(path.join(state, "enabled")));
  for (const how of ["config", "model"]) {
    await git(repo, "config", "atlas.turns", String(how === "model"));
    if (how === "model") fs.writeFileSync(path.join(repo, ".atlas/model.json"), JSON.stringify({ ...model, turns: false }));
    await event(repo, "UserPromptSubmit");
    const pending = fs.readdirSync(state).find(n => n.startsWith("codex-"));
    const before = JSON.parse(read(path.join(state, pending)));
    assert.equal(before.tree, null);
    assert.equal("prompt" in before, false);
    fs.appendFileSync(path.join(repo, "loan.js"), "// change\n");
    await event(repo, "Stop");
    assert.equal(fs.existsSync(path.join(state, "turns.jsonl")), false);
    assert.equal(await git(repo, "for-each-ref", "refs/atlas/turns/"), "");
  }
});

test("Codex Live and Flow share a versioned ELK cache while changes refresh the map", { timeout: 30000 }, async t => {
  const repo = await fixture(t);
  await mapped(repo);
  const dir = path.join(repo, ".atlas"), flows = path.join(dir, "flows");
  const script = path.join(dir, "elk.js");
  const stamp = fs.statSync(script).mtimeMs;
  fs.mkdirSync(flows);
  const spec = { id: "loan", title: "Loan", nodes: [
    { id: "in", name: "Start", code: ["loan.js#L1"] }, { id: "out", name: "End", code: ["loan.js#L1"] }
  ], edges: [{ from: "in", to: "out", label: "Read" }] };
  const modelPath = path.join(flows, "loan.json");
  fs.writeFileSync(modelPath, JSON.stringify({ ...spec, repo: "../../.." }));
  await assert.rejects(command("flow", repo, "loan"), /repo override/);
  await assert.rejects(command("flow", repo, "../loan"));
  fs.writeFileSync(modelPath, JSON.stringify(spec));
  await command("flow", repo, "loan");
  assert.match((await command("flow", repo, "--status")).stdout, /current/);
  const child = spawn(process.execPath, [cli, "live", repo], { stdio: ["ignore", "pipe", "inherit"] });
  const controller = new AbortController();
  try {
    const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
    assert.ok(!line.done);
    const get = name => fetch(new URL(name, line.value), { signal: controller.signal });
    const page = await get("/");
    assert.equal(page.headers.get("cache-control"), "no-store");
    const key = (await page.text()).match(/src="(elk\.js\?v=[^"]+)"/)[1];
    const flow = await get("/flows/loan/index.html");
    assert.equal(flow.headers.get("cache-control"), "no-store");
    const html = await flow.text();
    assert.ok(html.includes('src="../../' + key + '"'));
    assert.doesNotMatch(html, /(?:src|href)="https?:\/\//);
    assert.match((await get(key)).headers.get("cache-control"), /immutable/);
    assert.equal((await get("elk.js?v=old")).headers.get("cache-control"), "no-store");
    for (const name of ["flows/loan.json", "flows/loan/stamp.json", "model.json"])
      assert.equal((await get(name)).status, 404);
    const events = await get("/__atlas/events");
    const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    assert.match((await reader.read()).value, /event: hello/);
    fs.writeFileSync(path.join(repo, "loan.js"), "export const loan = 2;\n");
    let stream = "";
    while (!stream.includes("event: change")) {
      const { value, done } = await reader.read();
      assert.ok(!done);
      stream += value;
      assert.doesNotMatch(stream, /event: failed/);
    }
    assert.match(stream, /event: building/);
    assert.equal(fs.statSync(script).mtimeMs, stamp);
    assert.match((await command("flow", repo, "--status")).stdout, /OUT OF DATE/);
  } finally {
    controller.abort();
    if (child.exitCode == null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill();
      await exited;
    }
  }
});
