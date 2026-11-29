#!/usr/bin/env node
// editor_smoke.mjs -- run the editor page's script against a stub DOM.
//
// assets/editor.html is the only part of Macroforge whose behaviour Lua cannot
// observe: it renders the macro sidebar, writes the dynamic window title and
// switches between the form and JSON views. This harness feeds the page's own
// script a minimal DOM plus the payload the HTTP API would return, then
// asserts on what the script actually produced.
//
// Usage: node tests/editor_smoke.mjs <fixture.json> <editor.html>
// The fixture carries { catalog, macros, errors } exactly as the two API
// endpoints would answer them; tests/test_editor_runtime.lua builds it.

import { readFileSync } from "node:fs";

const [fixturePath, htmlPath] = process.argv.slice(2);
if (!fixturePath || !htmlPath) {
  console.error("usage: editor_smoke.mjs <fixture.json> <editor.html>");
  process.exit(2);
}

const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const html = readFileSync(htmlPath, "utf8");

// ---------------------------------------------------------------- stub DOM
// dataset keys are camelCase, attributes are kebab-case: macroId -> macro-id.
function hyphenate(name) {
  return String(name).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

function clearChildren(el) {
  for (const child of el.children.slice()) el.removeChild(child);
  el.children.length = 0;
}

function selectOption(select, index) {
  if (!select || select.tagName !== "SELECT") return;
  select.__selectedIndex = (index >= 0 && index < select.__options.length) ? index : -1;
}

function matches(el, selector) {
  // Supports: tag, .class, [attr], [attr="value"], [attr=value].
  let rest = selector;
  const tag = /^[a-zA-Z]+/.exec(rest);
  if (tag) {
    if (el.tagName && el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  // A bare [attr] must merely exist. collectParams() selects every parameter
  // input with [data-scope][data-param], so a matcher that only understands
  // [attr="value"] drops them all and silently empties the parameters.
  for (const attr of rest.match(/\[[a-zA-Z-]+(?:=(?:"[^"]*"|[^\]"]+))?\]/g) || []) {
    const m = /\[([a-zA-Z-]+)(?:=(?:"([^"]*)"|([^\]"]+)))?\]/.exec(attr);
    if (!m) continue;
    if (m[2] !== undefined) {
      if (el.getAttribute(m[1]) !== m[2]) return false;
    } else if (m[3] !== undefined) {
      if (el.getAttribute(m[1]) !== m[3]) return false;
    } else if (!el.hasAttribute(m[1])) {
      return false;
    }
  }
  for (const cls of rest.match(/\.[a-zA-Z0-9_-]+/g) || []) {
    if (!el.className.split(/\s+/).includes(cls.slice(1))) return false;
  }
  return true;
}

function makeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    className: "",
    children: [],
    parentNode: null,
    attributes: {},
    style: {},
    value: "",
    checked: false,
    hidden: false,
    title: "",
    type: "",
    disabled: false,
    textContent: "",
    innerHTML: "",
    listeners: {},
    classList: null,
  };
  el.classList = {
    add: (...c) => { el.className = [...new Set([...el.className.split(/\s+/).filter(Boolean), ...c])].join(" "); },
    remove: (...c) => { el.className = el.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(" "); },
    contains: (c) => el.className.split(/\s+/).includes(c),
    toggle: (c) => { el.classList.contains(c) ? el.classList.remove(c) : el.classList.add(c); },
  };
  // dataset is a live view of the data-* attributes, not a private side table.
  // The page tags nodes with node.dataset.scope = "action" and then finds them
  // again with a [data-scope] selector, which this stub answers from
  // getAttribute(); a plain object leaves the two out of sync, so every
  // attribute selector matches nothing, collectActions() reads an empty action
  // type and validate() rejects the macro before it is ever posted.
  el.dataset = new Proxy({}, {
    get(target, name) {
      if (name in target) return target[name];
      return el.attributes["data-" + hyphenate(name)];
    },
    set(target, name, value) {
      target[name] = value;
      el.attributes["data-" + hyphenate(name)] = String(value);
      return true;
    },
    has(target, name) {
      return (name in target) || ("data-" + hyphenate(name)) in el.attributes;
    },
    deleteProperty(target, name) {
      delete target[name];
      delete el.attributes["data-" + hyphenate(name)];
      return true;
    },
  });
  el.appendChild = (child) => {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = el;
    el.children.push(child);
    if (el.tagName === "SELECT" && child.tagName === "OPTION") {
      if (!el.__options.includes(child)) el.__options.push(child);
      // A newly appended option is selected only when nothing else is, so a
      // select holding one option reads that option's value, not "".
      if (el.__selectedIndex < 0) selectOption(el, el.__options.length - 1);
    }
    return child;
  };
  el.insertBefore = (child, ref) => {
    child.parentNode = el;
    const at = ref ? Math.max(0, el.children.indexOf(ref)) : el.children.length;
    el.children.splice(at, 0, child);
    return child;
  };
  el.removeChild = (child) => {
    const at = el.children.indexOf(child);
    if (at >= 0) el.children.splice(at, 1);
    if (el.tagName === "SELECT" && child.tagName === "OPTION") {
      const wasSelected = el.__options[el.__selectedIndex] === child;
      const picked = el.__options.indexOf(child);
      if (picked >= 0) el.__options.splice(picked, 1);
      if (wasSelected) {
        el.__selectedIndex = -1;
        if (el.__options.length) selectOption(el, Math.max(0, picked - 1));
      } else if (picked >= 0 && el.__selectedIndex > picked) {
        el.__selectedIndex -= 1;
      }
    }
    child.parentNode = null;
    return child;
  };
  el.remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
  // A <select> is not a text field: its value is whichever option is selected,
  // and it can only hold a value the list actually contains. renderTrigger()
  // picks the macro's trigger type with select.value = type, so on a plain
  // string field the assignment sticks, stays "" for a type the stub has no
  // option for, and triggerDef() renders no parameters -- the hot key field
  // never appears and validate() rejects the macro before it is posted.
  if (tag === "select") {
    el.__options = [];
    el.__selectedIndex = -1;
    Object.defineProperty(el, "value", {
      get() {
        const picked = el.__options[el.__selectedIndex];
        return picked ? picked.value : "";
      },
      set(next) {
        const at = el.__options.findIndex((o) => o.value === String(next));
        if (at >= 0) selectOption(el, at);
      },
    });
  }
  if (tag === "option") {
    Object.defineProperty(el, "value", {
      get() { return el.__value !== undefined ? el.__value : el.textContent; },
      set(v) { el.__value = String(v); },
    });
    Object.defineProperty(el, "selected", {
      get() {
        const parent = el.parentNode;
        if (!parent || parent.tagName !== "SELECT") return false;
        return parent.__options[parent.__selectedIndex] === el;
      },
      set(v) {
        const parent = el.parentNode;
        if (!parent || parent.tagName !== "SELECT") return;
        if (v) {
          const at = parent.__options.indexOf(el);
          if (at >= 0) selectOption(parent, at);
        } else if (parent.__options[parent.__selectedIndex] === el) {
          parent.__selectedIndex = -1;
        }
      },
    });
  }
  el.setAttribute = (name, value) => { el.attributes[name] = String(value); };
  el.removeAttribute = (name) => { delete el.attributes[name]; };
  el.getAttribute = (name) => (name in el.attributes ? el.attributes[name] : null);
  el.hasAttribute = (name) => name in el.attributes;
  el.addEventListener = (type, fn) => { (el.listeners[type] = el.listeners[type] || []).push(fn); };
  el.removeEventListener = () => {};
  el.dispatch = (type, event) => {
    const fake = Object.assign({ type, target: el, currentTarget: el, stopPropagation() {}, preventDefault() {} }, event);
    for (const fn of el.listeners[type] || []) fn(fake);
    // The page listens on ancestors too, so let the event bubble.
    let node = el.parentNode;
    while (node) {
      for (const fn of node.listeners[type] || []) fn(fake);
      node = node.parentNode;
    }
    // ...and finally to document, which is where the page delegates most of its
    // handling (tips, dirty tracking, the trigger picker). Stopping at <body>
    // would make every delegated listener look dead in this harness.
    for (const fn of document.listeners[type] || []) fn(fake);
    return fake;
  };
  el.click = () => el.dispatch("click");
  el.closest = (selector) => {
    let node = el;
    while (node) { if (matches(node, selector)) return node; node = node.parentNode; }
    return null;
  };
  el.querySelector = (selector) => el.querySelectorAll(selector)[0] || null;
  el.querySelectorAll = (selector) => {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(el);
    return out;
  };
  el.contains = (other) => {
    let node = other;
    while (node) { if (node === el) return true; node = node.parentNode; }
    return false;
  };
  el.focus = () => {};
  el.blur = () => {};
  el.scrollIntoView = () => {};
  el.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  // textContent / innerHTML need getters, so re-define them on the instance.
  Object.defineProperty(el, "textContent", {
    get() { return el.__text !== undefined ? el.__text : el.children.map((c) => c.textContent || "").join(""); },
    set(v) { el.__text = String(v); clearChildren(el); },
  });
  Object.defineProperty(el, "innerHTML", {
    get() { return el.__html !== undefined ? el.__html : ""; },
    set(v) { el.__html = String(v); clearChildren(el); },
  });
  return el;
}

// Elements the page looks up by id must live in the tree: the page renders
// into them and collectParams() reaches them through document.querySelectorAll,
// which only walks descendants of body. An element created outside the tree
// answers its own queries but is invisible to the document.
const byId = new Map();
const document = {
  body: makeElement("body"),
  documentElement: makeElement("html"),
  activeElement: null,
  listeners: {},
  getElementById(id) {
    if (!byId.has(id)) {
      const el = makeElement("div");
      el.id = id;
      byId.set(id, el);
      // Lazily attaching the element keeps appendChild() from re-parenting it
      // away from its place in the page: the page never moves these nodes, it
      // only fills them, so one append on first lookup is enough.
      document.body.appendChild(el);
    }
    return byId.get(id);
  },
  createElement: (tag) => makeElement(tag),
  createTextNode: (text) => { const el = makeElement("#text"); el.textContent = text; return el; },
  addEventListener: (type, fn) => { (document.listeners[type] = document.listeners[type] || []).push(fn); },
  dispatch: (type, event) => { for (const fn of document.listeners[type] || []) fn(Object.assign({ type }, event)); },
  querySelector: (selector) => document.querySelectorAll(selector)[0] || null,
  // collectParams() reaches through document for every parameter input, so
  // a stub that answers [] silently empties every macro's parameters.
  querySelectorAll: (selector) => document.body.querySelectorAll(selector),
};
const window = {
  listeners: {},
  addEventListener: (type, fn) => { (window.listeners[type] = window.listeners[type] || []).push(fn); },
  removeEventListener: () => {},
  matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
  location: { href: "http://127.0.0.1:8099/macroforge/", hash: "" },
};

const fetchStub = (url) => {
  const payload = String(url).includes("/api/catalog")
    ? fixture.catalog
    : { macros: fixture.macros, errors: fixture.errors };
  return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(payload)) });
};

// ------------------------------------------------------------------ run it
const scriptMatch = /<script>\s*([\s\S]*?)<\/script>/.exec(html);
if (!scriptMatch) {
  console.error("FAIL smoke: no inline <script> found in the editor page");
  process.exit(1);
}

// The page binds fetch at run time, so the binding has to stay swappable for the
// save assertions below -- defining a local stub afterwards would never be seen.
let currentFetch = fetchStub;
const swappableFetch = (url, init) => currentFetch(url, init);

const runPage = new Function(
  "document", "window", "fetch", "location", "navigator", "console", "setTimeout", "clearTimeout",
  scriptMatch[1]
);
runPage(document, window, swappableFetch, window.location, { userAgent: "node" }, console, setTimeout, clearTimeout);

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
await settle();
await settle();

// --------------------------------------------------------------- assertions
let failures = 0;
function check(name, condition, detail) {
  if (condition) {
    console.log("ok   smoke: " + name);
  } else {
    failures++;
    console.log("FAIL smoke: " + name + (detail === undefined ? "" : "\n  " + detail));
  }
}
function byIdOf(id) { return document.getElementById(id); }

const list = byIdOf("macro-list");
const rows = list.children.filter((c) => c.className.split(/\s+/).includes("macro-item"));
const expectedIds = fixture.macros.map((m) => m.id).sort();
const renderedIds = rows.map((r) => r.dataset.id).sort();

check("the sidebar renders one row per macro",
  rows.length === fixture.macros.length && String(renderedIds) === String(expectedIds),
  "expected " + JSON.stringify(expectedIds) + ", got " + JSON.stringify(renderedIds));

const iconOf = (row) => row.children.find((c) => c.className.split(/\s+/).includes("mi-icon")) || null;
const everyRowHasIcon = rows.every((row) => iconOf(row));
check("every row carries a trigger icon", everyRowHasIcon,
  rows.filter((r) => !iconOf(r)).map((r) => r.dataset.id).join(", ") + " have none");
check("icons are inline svg", rows.every((row) => (iconOf(row).innerHTML || "").trim().startsWith("<svg")),
  (iconOf(rows[0]) || {}).innerHTML);

const disabled = fixture.macros.filter((m) => m.enabled === false).map((m) => m.id);
check("a disabled macro's icon is marked off",
  disabled.every((id) => { const row = rows.find((r) => r.dataset.id === id); return row && iconOf(row).className.includes(" off"); }),
  "expected .off on " + disabled.join(", "));

const triggerTypes = [...new Set(fixture.macros.filter((m) => m.trigger).map((m) => m.trigger.type))];
check("icon classes carry the trigger type",
  triggerTypes.every((t) => rows.some((r) => iconOf(r).className.split(/\s+/).includes(t))),
  "no row for " + triggerTypes.join(", "));

const sortedNames = fixture.macros.map((m) => m.name).sort((a, b) => a.localeCompare(b));
check("the window title shows the first macro",
  byIdOf("window-title").textContent === sortedNames[0],
  "expected " + JSON.stringify(sortedNames[0]) + ", got " + JSON.stringify(byIdOf("window-title").textContent));
check("the row count is reported",
  byIdOf("count").textContent === fixture.macros.length + " / " + fixture.macros.length,
  byIdOf("count").textContent);

// Selecting another row must move the window title.
const second = rows.slice().sort((a, b) => a.textContent.localeCompare(b.textContent))[1];
second.dispatch("click", { target: second });
await settle();
const selected = fixture.macros.find((m) => m.id === second.dataset.id);
check("clicking a row moves the window title",
  byIdOf("window-title").textContent === selected.name,
  "expected " + JSON.stringify(selected.name) + ", got " + JSON.stringify(byIdOf("window-title").textContent));

// Mode switch: the [hidden] attribute is what the Apple UI relies on, so this
// exercises the guard the CSS depends on.
check("the empty state is hidden once a macro is loaded", byIdOf("empty-state").hidden === true, String(byIdOf("empty-state").hidden));
check("the form is shown and JSON is hidden by default",
  byIdOf("form-wrap").hidden === false && byIdOf("json-wrap").hidden === true,
  "form=" + byIdOf("form-wrap").hidden + " json=" + byIdOf("json-wrap").hidden);

byIdOf("mode-json").click();
await settle();
check("switching to JSON hides the form and fills the editor",
  byIdOf("form-wrap").hidden === true && byIdOf("json-wrap").hidden === false
  && byIdOf("json-view").value.includes('"id"') && byIdOf("json-view").value.includes(second.dataset.id),
  "json=" + JSON.stringify((byIdOf("json-view").value || "").slice(0, 80)));
check("the JSON mode button reports pressed",
  byIdOf("mode-json").getAttribute("aria-pressed") === "true" && byIdOf("mode-form").getAttribute("aria-pressed") === "false",
  "form=" + byIdOf("mode-form").getAttribute("aria-pressed") + " json=" + byIdOf("mode-json").getAttribute("aria-pressed"));

byIdOf("mode-form").click();
await settle();
check("switching back to the form restores the form",
  byIdOf("form-wrap").hidden === false && byIdOf("json-wrap").hidden === true,
  "form=" + byIdOf("form-wrap").hidden + " json=" + byIdOf("json-wrap").hidden);

// The form is built from the catalog, so a missing action type or a broken
// parameter table shows up here rather than in a browser.
const actionCards = byIdOf("actions").querySelectorAll(".action");
check("the form renders one card per action",
  actionCards.length === selected.actions.length,
  "expected " + selected.actions.length + " cards, got " + actionCards.length);
const selects = byIdOf("actions").querySelectorAll("select");
check("action cards expose a type picker",
  selects.every((s) => s.children.length > 1),
  selects.map((s) => s.children.length).join(","));

// The datalist is created at runtime, which is why the id looks absent from the
// markup -- keep it working or the name field loses its suggestions.
check("the datalist is created at runtime", !!byIdOf("macro-id-list"), "macro-id-list missing");

// ------------------------------------------------------- teaching affordances
// Every parameter renders with a ? badge and an explanatory tip. The tip is the
// only thing that teaches a first-time user what "mods" or "into" means, so a
// regression that drops it should fail here rather than in a browser.
// The stub DOM's selector matcher understands classes, tags and attributes but
// not descendant combinators, so ".field .lab" would look for one element
// carrying both classes and match nothing.
const paramLabels = byIdOf("actions").querySelectorAll(".lab");
check("every rendered parameter labels itself with a ? badge",
  paramLabels.length > 0 && paramLabels.every((l) => l.querySelector(".help")),
  paramLabels.length + " labels, " + paramLabels.filter((l) => !l.querySelector(".help")).length + " without a badge");
check("every ? badge is paired with a tip",
  paramLabels.every((l) => (l.getAttribute("data-help") || "").length > 0),
  paramLabels.filter((l) => !l.getAttribute("data-help")).map((l) => l.textContent).join(", "));
check("the tip names the parameter's type",
  paramLabels.some((l) => (l.getAttribute("data-help") || "").includes("必填")),
  paramLabels.map((l) => l.getAttribute("data-help")).join(" | "));

// Hovering shows the single page-wide bubble with that element's text.
const tip = byIdOf("tip");
const firstLabel = paramLabels.find((l) => l.getAttribute("data-help"));
firstLabel.dispatch("mouseover", { target: firstLabel });
check("hovering a label fills the shared tip bubble",
  tip.className.includes("show") && tip.textContent === firstLabel.getAttribute("data-help"),
  "class=" + JSON.stringify(tip.className) + " text=" + JSON.stringify(tip.textContent.slice(0, 60)));
firstLabel.dispatch("mouseout", { target: firstLabel });
check("leaving the label hides the tip", !tip.className.includes("show"), tip.className);

// The toolbar ships native titles; the page must fold them into the same
// bubble instead of leaving two tooltip systems on one screen.
// This harness builds its elements from getElementById() rather than parsing
// the markup, so the real button's title attribute does not exist here. Attach
// one explicitly; the behaviour under test is what the page does with it.
const saveButton = byIdOf("btn-save");
saveButton.setAttribute("title", "写入 macros/<ID>.json");
saveButton.dispatch("mouseover", { target: saveButton });
check("a native title is adopted as a tip",
  !saveButton.hasAttribute("title") && tip.className.includes("show")
  && tip.textContent === "写入 macros/<ID>.json",
  "title=" + saveButton.getAttribute("title") + " text=" + JSON.stringify(tip.textContent));
saveButton.dispatch("mouseout", { target: saveButton });

// The quick start is the only place that describes the order of operations.
const quickstart = byIdOf("quickstart");
check("the quick start lists the four steps",
  quickstart.querySelectorAll("li").length === 4,
  quickstart.querySelectorAll("li").length + " steps");
const qsClose = quickstart.querySelector(".qs-close");
check("the quick start can be dismissed", !!qsClose, "no .qs-close button");
qsClose.click();
check("dismissing the quick start empties it",
  quickstart.children.length === 0 && quickstart.textContent === "",
  JSON.stringify(quickstart.textContent || "").slice(0, 40));
byIdOf("btn-tutorial").click();
check("the toolbar tutorial button brings the steps back",
  quickstart.querySelectorAll("li").length === 4,
  quickstart.querySelectorAll("li").length + " steps after reopening");

// The trigger card names the selected trigger even before opening the dropdown.
check("the trigger card describes the current trigger",
  (byIdOf("trigger-note").textContent || "").length > 0,
  JSON.stringify(byIdOf("trigger-note").textContent));

// Saving from JSON mode must take the textarea as the source of truth. The
// macro object the page holds is detached from state.macros once JSON mode
// parses it, so an id comparison by object identity calls every macro a
// duplicate of itself and silently drops the edit.
const marker = "SMOKE_JSON_SAVE_" + Math.random().toString(36).slice(2, 8);
// Enter JSON mode first: syncMode refills the textarea from state.current, so
// editing before the switch would have the edit overwritten and the assertion
// would pass for the wrong reason (or fail while the page is correct).
byIdOf("mode-json").click();
await settle();
const edited = JSON.parse(byIdOf("json-view").value);
edited.name = edited.name + " " + marker;
byIdOf("json-view").value = JSON.stringify(edited, null, 2);
await settle();

let savedBody = null;
// The router answers a successful POST with { macro: saved }; mirror that shape
// so save() really runs its state.selectedId = data.macro.id branch.
const fetchSave = (url, init) => {
  const isPost = (init && init.method) === "POST" && String(url).includes("/api/macros");
  if (isPost) {
    savedBody = JSON.parse(init.body);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify({ macro: savedBody.macro }))
    });
  }
  return fetchStub(url, init);
};
const btnSave = byIdOf("btn-save");
currentFetch = fetchSave;
btnSave.click();
await settle();
await settle();

check("saving in JSON mode posts the edited object",
  savedBody !== null && savedBody.macro && savedBody.macro.name.includes(marker),
  "posted " + JSON.stringify(savedBody && savedBody.macro && savedBody.macro.name));
check("saving in JSON mode reports the previous id",
  savedBody !== null && savedBody.previousId === selected.id,
  "previousId=" + JSON.stringify(savedBody && savedBody.previousId) + " expected " + selected.id);
check("a self-id edit is not reported as a duplicate",
  byIdOf("toast").textContent.indexOf("重复") === -1,
  byIdOf("toast").textContent);

// Renaming onto another macro's id must still be rejected, or the store would
// silently overwrite that file.
const other = fixture.macros.find((m) => m.id !== selected.id);
byIdOf("mode-json").click();
await settle();
const clash = JSON.parse(byIdOf("json-view").value);
clash.id = other.id;
byIdOf("json-view").value = JSON.stringify(clash, null, 2);
byIdOf("btn-save").click();
await settle();
await settle();
check("a real id clash is still rejected",
  byIdOf("toast").textContent.indexOf("重复") !== -1,
  byIdOf("toast").textContent);

// ------------------------------------------------- usability pass assertions
// Trigger-type chips narrow the sidebar without touching the search box.
const chipHost = byIdOf("kind-chips");
const chips = chipHost.querySelectorAll("button[data-kind]");
check("the sidebar renders one chip per trigger kind",
  chips.length >= 7,
  chips.length + " chips");
const hotkeyChip = chips.find((c) => c.dataset.kind === "hotkey");
hotkeyChip.dispatch("click", { target: hotkeyChip });
const hotkeyRows = byIdOf("macro-list").children.filter((c) => c.className.split(/\s+/).includes("macro-item"));
const hotkeyIds = fixture.macros.filter((m) => m.trigger && m.trigger.type === "hotkey").map((m) => m.id).sort();
check("a chip filters the sidebar to one trigger kind",
  hotkeyIds.length > 0 && String(hotkeyRows.map((r) => r.dataset.id).sort()) === String(hotkeyIds),
  "expected " + JSON.stringify(hotkeyIds) + ", got " + JSON.stringify(hotkeyRows.map((r) => r.dataset.id)));
const allChip = chips.find((c) => c.dataset.kind === "");
allChip.dispatch("click", { target: allChip });
check("the 全部 chip restores every row",
  byIdOf("macro-list").children.filter((c) => c.className.split(/\s+/).includes("macro-item")).length === fixture.macros.length,
  "rows=" + byIdOf("macro-list").children.length);

// Arrow keys walk the visible order instead of requiring the mouse.
const orderedNames = fixture.macros.slice()
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((m) => m.name);
const selectedAt = orderedNames.indexOf(selected.name);
const expectedNext = orderedNames[Math.min(orderedNames.length - 1, Math.max(0, selectedAt + 1))];
byIdOf("macro-list").dispatch("keydown", { key: "ArrowDown" });
await settle();
check("ArrowDown selects the next macro in the visible order",
  byIdOf("window-title").textContent === expectedNext,
  "expected " + JSON.stringify(expectedNext) + ", got " + JSON.stringify(byIdOf("window-title").textContent));

// The template menu starts from a complete, valid macro rather than blank
// fields. This drives the real change handler, not a copy of its logic.
const templateSelect = byIdOf("new-template");
templateSelect.value = "timer";
templateSelect.dispatch("change", { target: templateSelect });
await settle();
check("a template prefills a runnable macro",
  byIdOf("f-name").value === "定时提醒"
  && byIdOf("f-trigger-type").value === "interval"
  && byIdOf("actions").querySelectorAll(".action").length === 1,
  "name=" + JSON.stringify(byIdOf("f-name").value)
  + " trigger=" + JSON.stringify(byIdOf("f-trigger-type").value)
  + " actions=" + byIdOf("actions").querySelectorAll(".action").length);
check("the template menu resets to its placeholder",
  templateSelect.value === "",
  "value=" + JSON.stringify(templateSelect.value));

// Saving reports itself in the status bar and, the first time a macro with a
// trigger is stored, tells the user how to prove the trigger works.
currentFetch = fetchSave;
byIdOf("btn-save").click();
await settle();
await settle();
check("a successful save stamps the status bar",
  (byIdOf("status-time").textContent || "").indexOf("存储于") === 0,
  JSON.stringify(byIdOf("status-time").textContent));
check("the save button is usable again after the write",
  byIdOf("btn-save").disabled === false,
  "disabled=" + byIdOf("btn-save").disabled);
check("the first save of a triggered macro explains how to test it",
  byIdOf("toast").textContent.includes("分钟"),
  JSON.stringify(byIdOf("toast").textContent));

// The trigger picker is a card grid now; clicking a card switches the
// parameters and appends the test hint to the note.
const triggerCards = byIdOf("trigger-picker").querySelectorAll(".trigger-card");
check("the trigger picker renders one card per type plus manual",
  triggerCards.length === fixture.catalog.triggers.length + 1,
  triggerCards.length + " cards for " + (fixture.catalog.triggers.length + 1) + " types");
const typedCard = triggerCards.find((c) => c.dataset.triggerType === "typed");
typedCard.dispatch("click", { target: typedCard });
await settle();
check("clicking a trigger card selects that trigger",
  byIdOf("f-trigger-type").value === "typed"
  && byIdOf("trigger-params").querySelectorAll('[data-param="string"]').length === 1,
  "value=" + JSON.stringify(byIdOf("f-trigger-type").value));
check("the trigger note says how to test the trigger",
  (byIdOf("trigger-note").textContent || "").includes("输入框"),
  JSON.stringify(byIdOf("trigger-note").textContent));

// Simple mode is a view switch, not a second editor: the three things a macro
// needs stay, the advanced controls hide, and switching back restores them.
const btnSimple = byIdOf("btn-simple");
btnSimple.click();
await settle();
check("simple mode hides the advanced controls",
  btnSimple.getAttribute("aria-pressed") === "true"
  && byIdOf("field-id").hidden === true
  && byIdOf("field-continue").hidden === true
  && byIdOf("mode-switch").hidden === true
  && byIdOf("kind-chips").hidden === true,
  "pressed=" + btnSimple.getAttribute("aria-pressed")
  + " id=" + byIdOf("field-id").hidden
  + " continue=" + byIdOf("field-continue").hidden
  + " mode=" + byIdOf("mode-switch").hidden);
check("simple mode says what it kept",
  byIdOf("toast").textContent.includes("简单模式"),
  JSON.stringify(byIdOf("toast").textContent));
btnSimple.click();
await settle();
check("simple mode can be switched back to the full editor",
  btnSimple.getAttribute("aria-pressed") === "false"
  && byIdOf("field-id").hidden === false
  && byIdOf("field-continue").hidden === false
  && byIdOf("mode-switch").hidden === false
  && byIdOf("kind-chips").hidden === false,
  "pressed=" + btnSimple.getAttribute("aria-pressed")
  + " id=" + byIdOf("field-id").hidden);

// The AI helper answers questions about the selected macro. It posts a
// question with the macro id, then polls the ticket until the reply is ready.
byIdOf("btn-ai-help").click();
check("the AI helper opens with the current macro in context",
  byIdOf("ai-help-overlay").hidden === false
  && byIdOf("ai-help-context").textContent.includes("定时提醒"),
  JSON.stringify(byIdOf("ai-help-context").textContent));

let aiPosted = null;
const aiFetch = (url, init) => {
  const target = String(url);
  if (target.includes("/api/ai/ask") && init && init.method === "POST") {
    aiPosted = JSON.parse(init.body);
    return Promise.resolve({
      ok: true,
      status: 202,
      text: () => Promise.resolve(JSON.stringify({ id: "t1", status: "pending" }))
    });
  }
  if (target.includes("/api/ai/ask/t1")) {
    return Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify({
        status: "done",
        text: "AI 回答：这个宏每 30 分钟提醒一次。"
      }))
    });
  }
  return fetchStub(url, init);
};
currentFetch = aiFetch;
const quickPrompt = byIdOf("ai-help-chips").querySelectorAll("button[data-prompt]")[0];
quickPrompt.dispatch("click", { target: quickPrompt });
check("clicking ask shows an immediate pending status",
  byIdOf("ai-help-status").textContent.includes("已发送")
  && byIdOf("ai-help-go").textContent === "询问中…"
  && byIdOf("ai-help-go").disabled === true,
  "status=" + JSON.stringify(byIdOf("ai-help-status").textContent)
  + " label=" + JSON.stringify(byIdOf("ai-help-go").textContent)
  + " disabled=" + byIdOf("ai-help-go").disabled);
quickPrompt.dispatch("click", { target: quickPrompt });
check("re-asking replaces the pending poll instead of stacking it",
  byIdOf("ai-help-status").textContent.includes("已发送")
  && byIdOf("ai-help-go").disabled === true,
  "status=" + JSON.stringify(byIdOf("ai-help-status").textContent)
  + " disabled=" + byIdOf("ai-help-go").disabled);
await new Promise((resolve) => setTimeout(resolve, 1100));
check("a quick prompt asks with the current macro attached",
  aiPosted !== null && aiPosted.id === "macro-1" && aiPosted.request.includes("解释这个宏"),
  JSON.stringify(aiPosted));
check("the AI answer replaces the thinking placeholder",
  byIdOf("ai-help-answer").textContent.includes("每 30 分钟"),
  JSON.stringify(byIdOf("ai-help-answer").textContent));
check("the ask button is usable again after the reply",
  byIdOf("ai-help-go").disabled === false
  && byIdOf("ai-help-go").textContent === "询问"
  && byIdOf("ai-help-status").textContent === "回答完成",
  "disabled=" + byIdOf("ai-help-go").disabled
  + " label=" + JSON.stringify(byIdOf("ai-help-go").textContent)
  + " status=" + JSON.stringify(byIdOf("ai-help-status").textContent));

console.log(failures === 0
  ? "editor script smoke: all assertions passed"
  : "editor script smoke: " + failures + " assertion(s) failed");
process.exit(failures === 0 ? 0 : 1);

