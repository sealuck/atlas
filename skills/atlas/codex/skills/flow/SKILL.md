---
name: flow
description: Trace one concrete request, test case or compiler path through source code in a local interactive Atlas flow. Use when asked to follow an input step by step, inspect payloads, or check if a flow is out of date.
---

# Flow for Codex

Resolve `../../atlas.mjs` relative to this file's directory as `$atlas`. Use
the local checkout as `$repo`. Work locally. A flow page includes the referenced
code snippets even if the architecture map has source export disabled.

1. Inspect `node "$atlas" flow "$repo" --status` and any existing flow definition
   for the requested path. Pick the user's example or a small synthetic fixture
   from a test. Trace its real branch through callers and callees. State which
   inputs, values or conditions are illustrative. Distinguish source inspection
   from an observed runtime trace. Never copy credentials or production data.
2. Write `.atlas/flows/<id>.json` under the checkout. Use a lowercase id made
   from letters, digits and hyphens. Keep the order of the edges chronological.
   For example, after replacing these illustrative file references with real ones,

```json
{
  "id": "loan",
  "title": "Borrowing a book",
  "example": { "input": "Borrow book 42", "note": "Example from a test fixture" },
  "nodes": [
    { "id": "start", "name": "Book page", "kind": "entry", "about": "Sends a book id.", "code": ["ui.ts#borrow"] },
    { "id": "check", "name": "Loan rules", "kind": "core", "about": "Checks availability.", "code": ["loan.ts#L10-29"] }
  ],
  "edges": [
    { "from": "start", "to": "check", "label": "Request", "what": "Check this book.", "payload": { "book": 42 } }
  ]
}
```

3. Run `node "$atlas" flow "$repo" <id>`. Check warnings and extracted functions.
   For overloaded methods use `file#Class.method`, `file#name:2`, or a precise
   line range. Correct missing or ambiguous references and rebuild. Check status
   again. When code changes, recheck branch decisions as well as snippet ranges.
4. If a map exists, use the existing Atlas viewer or start
   `node "$atlas" serve "$repo"`. Return the local URL ending in
   `/flows/<id>/index.html`. Without a map, open the generated local HTML file
   in place. Use the arrow keys for steps and click a box to inspect its code.
