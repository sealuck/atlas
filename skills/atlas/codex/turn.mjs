// Codex sends a JSON event on stdin. Empty stdout leaves the user's turn alone.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { buildMap, git, locked, repoRoot } from "./runtime.mjs";

function snapshot(repo, stateDir) {
  const temp = fs.mkdtempSync(path.join(stateDir, "index-"));
  const file = path.join(temp, "index");
  try {
    const original = path.resolve(repo, git(repo, ["rev-parse", "--git-path", "index"]));
    if (fs.existsSync(original)) {
      fs.copyFileSync(original, file);
      const stamp = fs.statSync(original);
      fs.utimesSync(file, stamp.atime, stamp.mtime);
    }
    const options = { env: { ...process.env, GIT_INDEX_FILE: file } };
    git(repo, ["rm", "-rq", "--cached", "--ignore-unmatch", "-f", "--", ".atlas"], options);
    const paths = git(repo, ["ls-files", "-mo", "-z", "--deduplicate", "--exclude-standard",
      "--", ".", ":(exclude,top).atlas"], { ...options, encoding: "buffer" });
    if (paths.length) git(repo, ["--literal-pathspecs", "add", "-A",
      "--pathspec-from-file=-", "--pathspec-file-nul"], { ...options, input: paths });
    return git(repo, ["write-tree"], options);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function revision(repo, args) {
  try { return git(repo, args); } catch { return ""; } // Unborn HEAD or detached checkout.
}

async function handle(event) {
  const start = event.hook_event_name === "UserPromptSubmit";
  if ((!start && event.hook_event_name !== "Stop") || !event.cwd || !event.session_id || !event.turn_id) return;
  let repo;
  try { repo = repoRoot(event.cwd); } catch { return; }
  const dir = path.join(repo, ".atlas");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !fs.lstatSync(path.join(dir, "model.json"), { throwIfNoEntry: false })?.isFile()) return;

  const stateDir = path.resolve(repo, git(repo, ["rev-parse", "--git-path", "atlas"]));
  if (!fs.lstatSync(stateDir, { throwIfNoEntry: false })?.isDirectory() ||
      !fs.lstatSync(path.join(stateDir, "enabled"), { throwIfNoEntry: false })?.isFile()) return;
  const off = JSON.parse(fs.readFileSync(path.join(dir, "model.json"), "utf8")).turns === false ||
    revision(repo, ["config", "--type=bool", "atlas.turns"]) === "false";
  const key = createHash("sha256").update(JSON.stringify([event.session_id, event.turn_id])).digest("hex");
  const file = path.join(stateDir, "codex-" + key + ".json");
  const rebuild = await locked(stateDir, "turn-" + key, () => {
    if (fs.existsSync(file) === start) return false; // Replayed start or already completed stop.
    const tree = off ? null : snapshot(repo, stateDir);
    const head = revision(repo, ["rev-parse", "--verify", "HEAD"]);
    const branch = revision(repo, ["symbolic-ref", "-q", "HEAD"]);
    if (start) {
      const state = { tree, branch, head, id: randomUUID(), started: new Date().toISOString(),
        prompt: off ? undefined : String(event.prompt || "").replace(/\s+/g, " ").trim().slice(0, 500) };
      fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
      return false;
    }
    const before = JSON.parse(fs.readFileSync(file, "utf8"));
    const switched = branch !== before.branch;
    const changed = !off && !!before.tree && tree !== before.tree;
    if (changed && !switched) {
      const id = before.id;
      const prefix = "refs/atlas/turns/" + id;
      const log = path.join(stateDir, "turns.jsonl");
      // A retry can land between the refs transaction, append, and state-file removal.
      const existed = revision(repo, ["rev-parse", "--verify", prefix + "/b"]);
      if (!existed) {
        git(repo, ["update-ref", "--stdin"], { input:
          "create " + prefix + "/a " + before.tree + "\ncreate " + prefix + "/b " + tree + "\n" });
      }
      if (!existed || !fs.existsSync(log) || !fs.readFileSync(log, "utf8").includes('"id":"' + id + '"')) {
        const row = { id, session: event.session_id, agent: "Codex", t: new Date().toISOString(),
          started: before.started, prompt: before.prompt, a: before.tree, b: existed || tree };
        fs.appendFileSync(log, JSON.stringify(row) + "\n", { mode: 0o600 });
      }
    }
    fs.unlinkSync(file);
    return changed || switched || head !== before.head;
  });
  if (rebuild) await buildMap(repo, [], true, true);
}

try {
  await handle(JSON.parse(fs.readFileSync(0, "utf8")));
} catch (error) {
  // Hooks are best effort. A failure is visible in the hook diagnostics and never blocks Codex.
  console.error("Atlas hook:", error.message);
}
