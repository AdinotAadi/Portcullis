/**
 * UI interaction recorder — injected via `addInitScript`, so it works for any
 * Playwright binding (TypeScript fixture or the Java suite) without either of
 * them knowing what a locator is.
 *
 * It listens in the capture phase for real DOM events, so an element is
 * recorded only when it was genuinely interacted with — not merely mentioned in
 * a spec. Signatures are shaped to match the fields the UI graph stores, so the
 * coverage matcher can join them without heuristics.
 *
 * Read the buffer with `page.evaluate(() => window.__uiTraceDump())`.
 */
(() => {
  if (window.__uiTrace__) return;

  const STORE_KEY = "__uiTrace__";
  const NAME_PREFIX = "UITRACE:";
  const MAX_ENTRIES = 4000;

  const entryKey = (e) =>
    [e.kind, e.role, e.name, e.testId, e.id, e.path, e.url].join("|");

  /**
   * A form submit or a redirect destroys the page context, so the buffer is
   * mirrored to sessionStorage AND window.name. sessionStorage is the primary
   * store; window.name is the backstop because the app calls
   * `sessionStorage.clear()` on logout, which would otherwise erase the run.
   */
  function load() {
    const out = [];
    const keys = new Map();
    const sources = [];
    try {
      sources.push(JSON.parse(sessionStorage.getItem(STORE_KEY) || "[]"));
    } catch {
      /* unreadable store — start fresh */
    }
    try {
      if (typeof name === "string" && name.startsWith(NAME_PREFIX))
        sources.push(JSON.parse(name.slice(NAME_PREFIX.length) || "[]"));
    } catch {
      /* window.name held something else */
    }
    for (const list of sources)
      for (const e of Array.isArray(list) ? list : []) {
        const k = entryKey(e);
        const prev = keys.get(k);
        // The two stores are mirrors of one buffer, not independent runs, so
        // take the larger count rather than summing them.
        if (prev) prev.count = Math.max(prev.count || 1, e.count || 1);
        else {
          keys.set(k, e);
          out.push(e);
        }
      }
    return { out, keys };
  }

  const loaded = load();
  const trace = loaded.out;
  const seen = loaded.keys;
  window.__uiTrace__ = trace;

  // G39 — the cap used to drop the oldest rows silently. The count survives,
  // and the dump reports it, so a truncated trace can never read as complete.
  let dropped = 0;
  let pending = null;
  function persist() {
    if (trace.length > MAX_ENTRIES) dropped = Math.max(dropped, trace.length - MAX_ENTRIES);
    const json = JSON.stringify(trace.slice(-MAX_ENTRIES));
    try {
      sessionStorage.setItem(STORE_KEY, json);
    } catch {
      /* quota or a blocked storage partition */
    }
    try {
      name = NAME_PREFIX + json;
    } catch {
      /* window.name is read-only in some embeds */
    }
  }
  function schedulePersist() {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      persist();
    }, 150);
  }
  for (const ev of ["beforeunload", "pagehide", "visibilitychange"])
    addEventListener(ev, persist, true);

  const IMPLICIT_ROLE = {
    button: "button",
    a: "link",
    select: "combobox",
    textarea: "textbox",
    summary: "button",
    tr: "row",
    td: "cell",
    th: "columnheader",
    table: "table",
    form: "form",
    dialog: "dialog",
    img: "img",
    option: "option",
  };
  const INPUT_ROLE = {
    text: "textbox",
    email: "textbox",
    tel: "textbox",
    url: "textbox",
    search: "searchbox",
    number: "spinbutton",
    checkbox: "checkbox",
    radio: "radio",
    range: "slider",
    submit: "button",
    button: "button",
    // password deliberately absent: it exposes no implicit role
  };

  const txt = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);

  function role(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") return INPUT_ROLE[(el.getAttribute("type") || "text").toLowerCase()] || null;
    return IMPLICIT_ROLE[tag] || null;
  }

  /** accname, in the order Playwright's getByRole resolves it. */
  function accessibleName(el) {
    const aria = el.getAttribute("aria-label");
    if (aria) return { value: aria.trim(), source: "aria-label" };

    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => txt(document.getElementById(id)))
        .filter(Boolean);
      if (parts.length) return { value: parts.join(" "), source: "aria-labelledby" };
    }

    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl) return { value: txt(lbl), source: "label" };
    }
    const wrapping = el.closest("label");
    if (wrapping && wrapping !== el) return { value: txt(wrapping), source: "label" };

    const tag = el.tagName.toLowerCase();
    const isField = tag === "input" || tag === "textarea" || tag === "select";
    if (!isField) {
      const t = txt(el);
      if (t) return { value: t, source: "text" };
    }
    for (const attr of ["placeholder", "title", "alt"]) {
      const v = el.getAttribute(attr);
      if (v) return { value: v.trim(), source: attr };
    }
    return { value: null, source: null };
  }

  /** Ancestor container roles, outermost first — mirrors the graph's scope chain. */
  function scopeChain(el) {
    const chain = [];
    let n = el.parentElement;
    while (n && n !== document.body) {
      const r = role(n);
      if (r && ["dialog", "alertdialog", "menu", "listbox", "row", "table", "form", "tablist", "tabpanel", "radiogroup"].includes(r))
        chain.unshift(r);
      n = n.parentElement;
    }
    return chain;
  }

  function domPath(el) {
    const parts = [];
    let n = el;
    while (n && n !== document.body && parts.length < 6) {
      let s = n.tagName.toLowerCase();
      if (n.id) {
        parts.unshift(s + "#" + n.id);
        break;
      }
      const p = n.parentElement;
      if (p) {
        const sibs = [...p.children].filter((c) => c.tagName === n.tagName);
        if (sibs.length > 1) s += `:nth-of-type(${sibs.indexOf(n) + 1})`;
      }
      parts.unshift(s);
      n = n.parentElement;
    }
    return parts.join(" > ");
  }

  // Hash-routed apps (Angular HashLocationStrategy: /app/#/route) keep the screen
  // in the hash; dropping it collapses every screen onto the base path. A plain
  // "#section" anchor is not a screen and is left out.
  function screenUrl() {
    const h = location.hash || "";
    return location.pathname + location.search + (h.startsWith("#/") ? h : "");
  }

  function signature(el, kind) {
    const name = accessibleName(el);
    return {
      kind,
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute("type") || null,
      role: role(el),
      name: name.value,
      nameSource: name.source,
      testId: el.getAttribute("data-testid") || el.getAttribute("data-test-id") || null,
      id: el.id || null,
      placeholder: el.getAttribute("placeholder") || null,
      text: txt(el) || null,
      scope: scopeChain(el),
      path: domPath(el),
      url: screenUrl(),
      t: Date.now(),
    };
  }

  /**
   * The URL of the screen, including a hash ROUTE.
   *
   * `pathname + search` drops everything after `#`, and an Angular app using
   * `HashLocationStrategy` keeps its entire route there. Every row of a run
   * against `https://host/xwdui/#/settings/vault-settings` recorded just
   * `/xwdui/`, so coverage could not match any click to the screen it
   * happened on and credited zero for the whole run.
   *
   * The hash is kept only when it looks like a ROUTE (`#/…`), which is what
   * HashLocationStrategy emits. A bare `#section` anchor is a fragment within
   * one page; folding that in would split one screen's rows across several
   * keys on path-routed apps that use anchors.
   */
  function screenUrl() {
    var h = location.hash || "";
    var route = h.indexOf("#/") === 0 ? h : "";
    return location.pathname + location.search + route;
  }

  function record(el, kind) {
    if (!el || el.nodeType !== 1) return;
    const sig = signature(el, kind);
    // Collapse repeats: `fill()` fires many input events for one interaction.
    const key = entryKey(sig);
    const prev = seen.get(key);
    if (prev) {
      prev.count++;
      schedulePersist();
      return;
    }
    sig.count = 1;
    seen.set(key, sig);
    trace.push(sig);
    schedulePersist();
  }

  // The interactive target is often an ancestor of the event target (icon inside
  // a button, span inside a menuitem), so walk up to the nearest real control.
  const CONTROL = "button,a,input,textarea,select,summary,[role],[data-testid],[data-test-id],tr,td,th,label";
  const resolve = (t) => (t?.closest ? t.closest(CONTROL) || t : t);
  // G39 — inside a shadow root `e.target` is RETARGETED to the host, so the
  // control a user actually clicked was never credited. `composedPath()[0]`
  // is the real origin; fall back to the target where it is unavailable.
  const origin = (e) => (typeof e.composedPath === "function" && e.composedPath()[0]) || e.target;

  for (const ev of ["click", "change", "submit"])
    document.addEventListener(ev, (e) => record(resolve(origin(e)), ev), true);

  document.addEventListener("input", (e) => record(resolve(origin(e)), "fill"), true);

  // G39 — hover and drag were never credited. Hover is recorded only on a
  // real control (not every div the pointer crosses) and deduplicated by the
  // same key as everything else; drag is dragstart→drop and the CDK/pointer
  // equivalent on `[cdkdrag]`.
  let lastHover = null;
  document.addEventListener(
    "pointerover",
    (e) => {
      const el = origin(e);
      const ctl = el && el.closest ? el.closest(CONTROL) : null;
      if (!ctl || ctl === lastHover) return;
      lastHover = ctl;
      record(ctl, "hover");
    },
    true,
  );
  document.addEventListener("dragstart", (e) => record(resolve(origin(e)), "drag"), true);
  document.addEventListener("drop", (e) => record(resolve(origin(e)), "drop"), true);
  document.addEventListener(
    "pointerdown",
    (e) => {
      const el = origin(e);
      const drag = el && el.closest ? el.closest("[cdkdrag],[cdkDrag],[draggable=true]") : null;
      if (drag) record(drag, "drag");
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" || e.key === "Escape" || e.key === "Tab")
        record(resolve(origin(e)), "press:" + e.key);
    },
    true,
  );

  // SPA route changes: the graph is route-scoped, so visits are coverage too.
  const visit = () => {
    if (location.protocol === "about:") return; // about:blank is not a screen
    const url = screenUrl();
    const entry = { kind: "route", url, t: Date.now(), count: 1 };
    const key = entryKey(entry);
    if (seen.has(key)) return;
    seen.set(key, entry);
    trace.push(entry);
    schedulePersist();
  };
  for (const m of ["pushState", "replaceState"]) {
    const orig = history[m];
    history[m] = function (...args) {
      const r = orig.apply(this, args);
      setTimeout(visit, 0);
      return r;
    };
  }
  addEventListener("popstate", () => setTimeout(visit, 0));
  addEventListener("hashchange", () => setTimeout(visit, 0));
  if (document.readyState === "loading")
    addEventListener("DOMContentLoaded", visit, { once: true });
  else visit();

  // Merge whatever this document holds with anything persisted by earlier
  // documents in the same tab, so a dump after a redirect is still complete.
  window.__uiTraceDump = () => {
    persist();
    const out = load().out;
    // G39 — a truncated buffer says so, as a row the runner raises as a warning.
    if (dropped > 0) out.push({ kind: "overflow", dropped, cap: MAX_ENTRIES, url: location.href, t: Date.now(), count: 1 });
    return JSON.stringify(out);
  };
})();
