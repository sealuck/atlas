---
name: atlas
description: Create, watch or refresh an interactive local architecture map of a Git checkout. Use Atlas to explore nested components, imports, database tables, commit history, and Codex turn diffs.
---

# Atlas for Codex

Use the installed skill directory in the skill listing to locate the CLI at
`../../atlas.mjs` and the complete example model at `../../../examples/shelf.json`,
both relative to **the directory containing this SKILL.md**. Resolve both to
absolute paths. In the commands below, `$atlas` is the absolute CLI path and
`$repo` is the Git checkout the user wants mapped.

1. Run `node "$atlas" init "$repo"`. It prints the checkout's local `.atlas`
   directory and adds a local `.gitignore` inside it. If `model.json` already exists
   there, retain the user's groups, names, notes, exclusions and preferred view.
   For a refresh, start with the build in step 3.
2. For a first map, read the example model. Survey the repository's entry points,
   dependency manifests, services, package boundaries and datastore. Sample a
   large checkout. Write `.atlas/model.json` with a `world` root and meaningful
   actors, a system, containers and nested groups that own files via `paths`
   globs. Use short names and one-line summaries describing what each group
   does. Use `links` for relationships the code cannot show, `detect` for
   external services, `tables: true` for a datastore, and `quiet: true` for
   ubiquitous helpers. Capture environment variable names only. Keep the model
   and all rendered files on this machine.
3. Run `node "$atlas" build "$repo" --summary` and inspect placement, warnings,
   and meaningful connections. Adjust the model for missing or misplaced groups
   and rerun. The shared builder adds file nodes, dependencies, the Git timeline
   and recorded turns. Patch data is local and loads when a diff is opened.
   Source export is opt-in via `"source": true` in the model.
4. To open the viewer, start `node "$atlas" serve "$repo"` as a running local
   process. Add `--open` to launch the default browser. Open or return its printed loopback URL and keep the process alive
   while the user explores. An existing viewer for this checkout can be reloaded
   after a rebuild. A fixed `--port N` preserves the browser origin across launches.
   Give the local map path and mention any material placement gaps. Double-click
   a box to drill down. Select a commit or Codex turn, then a changed file, to
   inspect its diff. A copied question can be answered in this Codex thread
   using the actual repository files.

For C/C++ projects, include headers in the groups' path globs. Quoted includes
search the source file's directory first. Both include forms then search the
repository root, `include` and `src`, in order. To replace that list, set
`"includeRoots": ["include", "libs/core/include"]` at the top level of the model.
Atlas reads literal includes without running a preprocessor.

Use **Folders** in the viewer to explore repository paths and **Architecture** to
explore the model's groups. When the user asks for automatic organization by path,
set `"view": "folders"` at the top level of the local model and rebuild. Keep
the existing group definitions so the user can switch between views. To inspect
a dependency, select a box and hover over the connected box.

Use `node "$atlas" live "$repo" --port 8123` to rebuild on saves. Keep the
server running while the user explores. The map reloads with the current view.
When a Flow badge says "old", inspect changed code before rebuilding the flow
with `node "$atlas" flow "$repo" <id>`. See [Flow](../flow/SKILL.md) for the
format. Flow pages contain their cited snippets even with map source export off.

A successful manual build or Live start enables this checkout via
`.git/atlas/enabled`. A model alone does not enable recording. Only trusted,
installed hooks can capture Codex turns. To skip snapshots and prompt labels,
set `"turns": false` in the model or use `git config --local atlas.turns false`
in that checkout. This leaves existing history on disk. Do not enable hooks
or publish generated pages on behalf of a reader asking for a local map.
