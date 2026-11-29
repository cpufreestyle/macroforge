# Specification

This document is the contract. It states what Macroforge promises, in enough
detail that a change is either inside the contract or a deliberate change to it.
`docs/catalog.md` lists the vocabulary, `docs/macro-format.md` is the JSON
schema quick reference; this file describes behaviour, invariants and limits.

## Scope

Macroforge runs inside Hammerspoon on macOS. It is a Lua library plus one static
HTML page. There is no build step, no package manager, no network dependency and
no background daemon of its own — if Hammerspoon is not running, nothing is
served on port 8099 and `http://127.0.0.1:8099/macroforge/` fails to connect.

## Modules and the dependency rule

Fifteen modules under `macroforge/`:

| module | responsibility |
| --- | --- |
| `init.lua` | the only module that touches Hammerspoon: adapters, lifecycle, logging |
| `catalog.lua` | the vocabulary: action and trigger definitions, picker grouping |
| `json.lua` | JSON encode/decode with a NULL sentinel |
| `model.lua` | normalization and validation of macro documents |
| `actions.lua` | built-in action implementations |
| `engine.lua` | execution: ordering, failure policy, re-entry guard |
| `router.lua` | the local HTTP API behind the editor |
| `conditions.lua` | predicates behind `if` |
| `store.lua` | macro persistence behind an injectable `fs` |
| `triggers.lua` | hot key, typed string, app launch, focus, timer wiring |
| `chooser.lua` | `hs.chooser` palettes |
| `hsfs.lua` | filesystem adapter, atomic writes |
| `util.lua` | shared helpers, AI-content danger gate |
| `vars.lua` | the shared variable table and `{{name}}` expansion |
| `editor.lua` | `hs.httpserver` wiring, pinned to loopback |

Only `init.lua` knows Hammerspoon exists. Everything else is plain Lua, which is
what lets the whole suite run under `lua` alone.

`assets/editor.html` is a single file of HTML, CSS and script with no framework and
no build step. It is served from the project root, not from `macroforge/`.

### Editor teaching layer

The form is the whole onboarding surface, because there is no separate tutorial
and no wizard. Four pieces carry it:

- **Field tips.** Every parameter label renders a `?` badge and a one-line
  explanation built from the catalog: the parameter type, whether it is
  required, its placeholder, and a note for well-known names (`app`, `mods`,
  `into`, `command`, …). The tips are generated, so a new catalog entry cannot
  ship without one.
- **One shared bubble.** `#tip` is a single fixed-position node for the page.
  A bubble nested inside a field would be clipped by the sidebar's and the
  editor's scroll containers, which is where the labels sit. Native `title`
  attributes are folded into the same bubble on first hover, so the page never
  shows two competing tooltip systems.
- **Quick start.** A four-step card above the first card explains the order to
  do things in: pick a macro, pick a trigger, add actions, save then run. It is
  dismissible and the dismissal is remembered in `localStorage` under
  `macroforge.quickstart.dismissed`; a missing or throwing `localStorage`
  (a `file://` page) is treated as "not dismissed" rather than fatal.
- **Replay button.** The toolbar's `教程` button clears the same
  `localStorage` key and re-renders the quick start, so the four steps can be
  looked at again after being dismissed.

### Editor usability pass

Five affordances shorten the path from "I have an idea" to "it works":

- **Trigger-type chips.** A row of chips above the macro list filters it by
  trigger kind (全部/热键/键入/定时/应用/窗口/手动). The kind filter is
  independent of the text search and both apply together; the chips are
  rendered from one ordered table, which is also what arrow-key navigation
  walks, so the list and the keyboard cannot disagree.
- **Trigger cards.** The trigger type is picked from a grid of icon cards
  (manual plus every catalog trigger), not a dropdown. A hidden
  `#f-trigger-type` input carries the selected type so the form collector and
  the change handler keep one source of truth, and the note below the picker
  appends one sentence on how to test that kind of trigger.
- **Template menu.** The sidebar's `从模板新建…` menu starts four complete
  macros (定时提醒, 键入展开, 应用启动提醒, 一键打开网址). A template is a
  valid document: it can be saved and run without edits, and the menu returns
  to its placeholder after use.
- **Save feedback.** A save disables the button while the write is in flight,
  stamps `存储于 HH:MM:SS` in the status bar on success, and — the first time a
  macro with a trigger is saved in a session — extends the toast with the
  trigger's test hint. Later saves of the same macro keep the plain message.
- **Arrow-key navigation.** The macro list is focusable; ArrowUp/ArrowDown
  move the selection through the visible (filtered, sorted) order.
- **Simple mode.** The toolbar's `简单模式` toggle narrows the form to what a
  macro needs: name, enable, trigger and actions. It hides the ID field, the
  continue-on-error policy, the form/JSON switch and the trigger-type chips.
  Enabling it from JSON mode returns to the form first. The choice is stored in
  `localStorage` under `macroforge.simple`, so it survives reloads; a missing or
  throwing `localStorage` leaves the full editor on.

### AI assistant

The toolbar's `AI 助手` opens a read-only question panel for the selected
macro. It is the explain/debug lane, separate from the macro author, and it
never writes a file:

- **Ask.** Quick prompts (解释这个宏, 为什么没触发, 帮我改进) or a free-form
  question. The request carries the selected macro's id, not a client-side
  copy, so the answer describes the file that is actually on disk.
- **Prompt.** The server serializes the catalog's actions and triggers into
  the prompt and appends the macro JSON, so advice cannot reference actions
  that do not exist.
- **Async tickets.** `POST /api/ai/ask` returns 202 with a ticket id;
  `GET /api/ai/ask/<ticket>` reports `pending` / `done` / `error`. The editor
  polls every 800 ms. The router keeps the 20 most recent replies and drops the
  oldest, so polling storage cannot grow without bound.
- **One pending question.** Asking again replaces the pending poll instead of
  stacking a second interval; the answer area always belongs to the latest
  question. Macro creation is single-flight too: the generate button stays
  disabled while a request is in progress.
- **Failures.** An HTTP 429 from the gateway is shown as a quota/rate-limit
  message instead of a raw JSON blob.
- **Immediate feedback.** Sending shows a status line (`已发送，等待 AI 回复…`),
  changes the button to `询问中…`, and counts elapsed seconds in the answer
  area. The reply area sits above the controls and the modal scrolls, so a slow
  model cannot look like a dead button. The editor page is served with
  `Cache-Control: no-store`, so a browser cannot pin an older build.
- **Bounded cost.** Model discovery is cached (10 minutes after a success,
  60 seconds after a failure) because it is a synchronous gateway call, and the
  macro JSON in the prompt is capped at 8 KB so one pathological macro cannot
  turn every question into a context-window error.

Trigger and action definitions carry the vocabulary twice. `label` and
`description` are the stable English text used by the docs, the console and the
tests; `zh` and `zh_desc` are what the editor displays. A definition without the
Chinese fields falls back to the English ones, so a user-added action stays
readable instead of rendering blank — which is why the Chinese names are
required of the shipped catalog but optional for third-party additions.

## Macro documents

A macro is one JSON file in `macros/`, named after its id. Canonical fields are
`id`, `name`, `enabled`, `trigger` and `actions`. Normalization coerces editor
strings (`enabled: "false"`, numbers as text) before validation runs, so a file
hand-edited in a text editor still loads.

Validation rejects rather than guessing: a macro with no actions, an unknown
action or trigger type, or a parameter the definition does not declare is
refused, logged, and skipped. A rejected file never stops the others from
loading — `store.load()` returns the good macros plus a list of `{file, error}`
pairs, and the editor shows both.

## Execution semantics

1. **Order.** Actions run in array order. Each action receives `done`; the chain
   advances only when `done()` is called, so a delay genuinely suspends that
   macro instead of blocking Hammerspoon's main thread.
2. **Failure policy.** An error honours `continueOnError`; without it the run
   stops and the re-entry guard is still released, so a failed macro can be
   retried.
3. **Re-entry guard.** A macro that is already running refuses a second trigger
   rather than running two copies that interleave writes to shared state.
4. **Nesting.** `playMacro` takes a macro id or name, resolved through
   `callbacks.resolve`. A nested macro has its own engine frame, so its
   variables and its re-entry guard are independent of the parent's. A nested
   macro runs to completion before the parent's chain resumes.
5. **Concurrency.** There is no queue. Two different macros triggered at the
   same moment run in parallel, each with its own frame. This is deliberate: a
   long `runShell` macro must not delay an unrelated hot key.
6. **Blocks.** `if`/`endIf` with `else` and nested blocks. A false branch is
   skipped, the chain resumes at the matching `endIf`, and a macro that ends
   inside a skipped block still completes cleanly. An unknown condition is
   reported and the body still runs.
7. **Variables.** `setVariable` writes a value the next action can read;
   `{{name}}` in action parameters is expanded at run time, and an unknown
   placeholder is left in place rather than blanked.

## Triggers

Hot keys, typed strings, app launch, window focus and timers are bound on start
and rebuilt on reload. Binding is best-effort per trigger: a failure to bind one
is logged and does not prevent the rest from binding.

## The HTTP API

Base path `/macroforge`, default port 8099, bound to `127.0.0.1` only — the API
runs shell commands and edits files, so it must not be reachable from other
machines on the network.

| method | path | purpose |
| --- | --- | --- |
| GET | `/macroforge/api/catalog` | the vocabulary for building forms |
| GET | `/macroforge/api/macros` | list macros plus load errors |
| POST/PUT | `/macroforge/api/macros` | create or update, 400 on validation errors |
| GET | `/macroforge/api/macros/{id}` | read one macro |
| DELETE | `/macroforge/api/macros/{id}` | delete one macro |
| POST | `/macroforge/api/reload` | re-read macros from disk |
| POST | `/macroforge/api/run` | run a macro |
| POST | `/macroforge/api/ai/create` | create a macro from a plain-language request (async: 202 now, the macro file appears when the model replies; validated like a hand-written file) |
| POST | `/macroforge/api/ai/ask` | ask the AI assistant about a macro (202 with a ticket id) |
| GET | `/macroforge/api/ai/ask/{ticket}` | poll a ticket: `pending` / `done` / `error` |

### Origin policy

Every API path refuses a request whose `Origin` is not loopback, with
`403 {"error":"refused: this API only accepts requests from the local editor"}`.
A request with no `Origin` is allowed, because only browsers send one — absence
means a local caller such as `curl` or the Hammerspoon console.

This is enforced by checking the header, not by omitting CORS headers. Removing
`Access-Control-Allow-Origin` only stops the *response* from being readable, and
that is not the actual problem: a "simple request" (a POST or DELETE with a
`text/plain` body) needs no preflight and no permission to read the answer, so
any webpage could otherwise make the user's browser run a `runShell` macro or
delete and rewrite macro files. The check accepts `http` and `https` on
`127.0.0.1`, `localhost` and `[::1]`, with or without a port, case-insensitively;
it rejects `file://`, malformed values, and lookalikes such as
`http://127.0.0.1.evil.example`.

### Three transport details that are easy to get wrong

- `hs.httpserver.new()` takes a boolean, not a callback; install the handler
  afterwards with `server:setCallback(fn)`.
- The listen address is set with `server:setInterface("loopback")`, and it has to
  be set *before* `server:start()`. There is no `setAddress`, and the server
  listens on every interface by default, so a misspelled or missing call leaves
  the API — which runs shell commands and rewrites macro files — reachable from
  every machine on the LAN. `editor.start` raises rather than start a server it
  cannot pin, because a call to a method the server object does not have would
  otherwise fail silently.
- The callback receives `(method, path, headers, body)` but must **return
  `(body, status, headers)`**, the reverse of the router's convention.
- libwebserver answers a bodyless POST with `400 Bad Request` before the
  callback runs. Every POST endpoint must therefore be called with a JSON body
  such as `{}`; a bodyless `POST /api/reload` returns an empty 400 that never
  reaches the router. The editor always sends a body, so this is a caller
  contract, not a bug.

## Error reporting

The router never returns a bare status code. Every failure carries a JSON `error`
string that names the cause ("macro not found", "invalid JSON body: ...",
"macro needs at least one action"). The editor surfaces that text in a toast.

## Non-goals

Macroforge does not queue, schedule across sessions, or sync macros between
machines. It does not authenticate, because it binds to loopback and refuses
foreign Origins; anything that widens the listen address reopens the question.
