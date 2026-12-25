import { test } from "node:test";
import { folderView } from "../skills/atlas/folders.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = fileURLToPath(new URL("../skills/atlas/build.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/go-workspace", import.meta.url));
function setup(t, children = [{ id: "code", paths: ["**"] }]) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-go-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const repo = path.join(temp, "repo");

  const put = (f, s) => {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), s);
  };
  for (const rel of fs.readdirSync(fixture, { recursive: true })) {
    const file = path.join(fixture, rel);
    if (fs.statSync(file).isFile()) put(rel, fs.readFileSync(file));
  }
  const run = (...args) => {
    const model = path.join(temp, "model.json"), out = path.join(temp, "atlas.html");
    fs.writeFileSync(model, JSON.stringify({ repo, name: "Go fixture", root: { id: "world", children } }));
    execFileSync(process.execPath, [build, model, "--out", out, "--no-source", ...args]);
    const html = fs.readFileSync(out, "utf8");
    return JSON.parse(html.split("const DATA=")[1].split("</script>")[0].trim().replace(/;$/, ""));
  };
  return { repo, temp, put, run };
}

function packageEdges(data) {
  const packages = new Map(data.nodes.filter(n => n.kind === "package").map(n => [n.id, n.name]));
  return data.edges.filter(e => packages.has(e.s) && packages.has(e.t))
    .map(e => [packages.get(e.s), packages.get(e.t), e.w]).sort();
}

test("Go imports resolve to directed package edges across a workspace", t => {
  const { put, run } = setup(t);
  put("app/client.go", 'package main\nimport _ "example.net/client/v2"\n');
  put("app/escaped.go", String.raw`package main; import _ "example.net/\U00000043odec"`);
  const data = run("--no-history");
  assert.deepEqual(packageEdges(data), [
    ["library", "codec", 1], ["library_test", "library", 1],
    ["main", "codec", 1], ["main", "library", 1], ["main", "pkg", 1],
  ]);
  const main = data.nodes.find(n => n.kind === "package" && n.name === "main");
  assert.deepEqual(main.goImports.standard, ["fmt"]);
  assert.deepEqual(main.goImports.thirdParty, ["example.net/Codec", "example.net/client/v2"]);
  assert.equal(data.nodes.find(n => n.path === "app/main.go").parent, main.id);
});

test("standalone modules respect local replacements, versions and nested module boundaries", t => {
  const { repo, put, run } = setup(t);
  fs.rmSync(path.join(repo, "go.work"));
  put("app/go.mod", `module example.org/app
require (
  example.org/library v0.0.0
  example.org/adapter v1.2.0
)
replace (
  example.org/adapter v1.1.0 => ../library
  example.org/adapter v1.2.0 => "../adapter"
  example.org/library => ../library
)`);
  put("app/check.go", 'package main\nimport (_ "example.org/app"; _ "example.org/app/nested/pkg")');
  const data = run("--no-history");
  assert.deepEqual(packageEdges(data), [
    ["library", "codec", 1], ["library_test", "library", 1], ["main", "codec", 1], ["main", "library", 1],
  ]);
});

test("split model ownership preserves the file index and excludes unplaced import targets", t => {
  const { temp, run } = setup(t, [
    { id: "entry", paths: ["app/main.go"] }, { id: "helper", paths: ["app/other.go"] },
    { id: "lib", paths: ["library/**"] },
  ]);
  const data = run("--no-history");
  assert.deepEqual(packageEdges(data), [["library_test", "library", 1], ["main", "library", 1]]);
  assert.equal(data.nodes.find(n => n.path === "app/main.go").parent, "entry");
  assert.equal(data.nodes.find(n => n.path === "app/other.go").parent, "helper");
  assert.equal(data.nodes.find(n => n.kind === "package" && n.name === "main").parent, "world");
  const index = JSON.parse(fs.readFileSync(path.join(temp, "index.json")));
  assert.equal(index["app/main.go"], "entry");
  assert.equal(index["app/other.go"], "helper");

  const folders = folderView(data);
  const pkg = folders.nodes.find(n => n.id === "go:app#main");
  assert.equal(pkg.name, "app");
  assert.equal(pkg.parent, folders.root);
  assert.equal(pkg.files, 2);
  assert.deepEqual(folders.nodes.filter(n => n.parent === pkg.id).map(n => n.path), ["app/main.go", "app/other.go"]);
  assert.deepEqual(folders.edges, data.edges);
});

test("remote overrides, unseen modules and cgo stay off the repository graph", t => {
  const { put, run } = setup(t, [
    { id: "code", paths: ["**"] },
    { id: "client", kind: "external", detect: { packages: ["example.net/**"], label: "client" } },
  ]);
  put("go.work", `go 1.22
use (
 ./app
 ./library
)
replace example.org/adapter => example.net/fork v1.2.0`);
  put("app/native.go", 'package main; import "C"; import _ "example.net/client/v2"');
  put("app/second.go", 'package main; import _ "example.net/client/v2"');
  const data = run("--no-history");
  const main = data.nodes.find(n => n.kind === "package" && n.name === "main");
  assert.deepEqual(main.goImports.cgo, ["C"]);
  assert.deepEqual(main.goImports.thirdParty, ["example.net/client/v2", "example.org/adapter/codec"]);
  assert.ok(!packageEdges(data).some(([, target]) => target === "codec" || target === "pkg"));
  assert.deepEqual(data.edges.filter(e => e.t === "client"), [{ s: main.id, t: "client", w: 1, l: ["client"] }]);
});

test("file history includes Go changes without guessing historical package edges", t => {
  const { put, repo, run } = setup(t);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args]);
  git("init", "-q");
  git("config", "user.name", "Atlas test");
  git("config", "user.email", "atlas@example.invalid");
  git("add", ".");
  git("commit", "-qm", "Add workspace");
  put("app/other.go", "package main\n");
  git("add", ".");
  git("commit", "-qm", "Drop redundant import");
  const data = run();
  assert.ok(packageEdges(data).some(([s, t]) => s === "main" && t === "library"));
  const c = data.history.commits.at(-1);
  assert.deepEqual(c.edges, { add: [], del: [] });
  assert.ok(c.files.some(f => f.p === "app/other.go" && f.st === "M"));
});

test("versioned imports identify a unique checked-in sibling without overriding a replacement", t => {
  const { repo, put, run } = setup(t);
  fs.rmSync(path.join(repo, "go.work"));
  put("app/go.mod", `module example.org/app
require (
  example.org/library v1.2.3
  example.org/adapter v1.2.0
  example.org/app/nested v1.0.0
)
replace example.org/adapter => example.net/fork v1.2.0
replace example.org/app/nested => ../../outside`);
  let data = run("--no-history");
  const dependency = data.edges.find(e => e.s === "go:app#main" && e.t === "go:library#library");
  assert.deepEqual(dependency?.l, ["module import"]);
  assert.deepEqual(packageEdges(data), [["library_test", "library", 1], ["main", "library", 1]]);
  put("copy/go.mod", "module example.org/library\n");
  data = run("--no-history");
  assert.deepEqual(data.edges.find(e => e.s === dependency.s && e.t === dependency.t)?.l, ["module import"]);
  put("copy/library.go", "package library\n");
  data = run("--no-history");
  assert.ok(!packageEdges(data).some(([s, t]) => s === "main" && t === "library"));
});

test("an unrelated standalone module cannot change a workspace member's import resolution", t => {
  const { put, run } = setup(t);
  put("tools/go.mod", `module example.org/tools
require example.org/library v0.0.0
replace example.org/library => ../library`);
  put("tools/main.go", 'package main\nimport _ "example.org/library"\n');
  assert.ok(packageEdges(run("--no-history")).some(([s, t]) => s === "library" && t === "codec"));
});
