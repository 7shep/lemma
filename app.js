// Lemma web app: record or paste a lecture, write it to the notes repo, read the notes, write ink on them.
// Everything runs inside this IIFE so it cannot clash with the globals that static/vectors.js defines.
(() => {
"use strict";

const DEFAULT_API = "https://api.github.com";
const CLASS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CFG_KEY = "lemma.cfg";
const DRAFT_KEY = "lemma.draft";   // only from older versions: moved into the recordings list
const PEN_KEY = "lemma.pen";
const POLL_MS = 10000;
const POLL_LIMIT_MS = 15 * 60 * 1000;
const SYNC_MS = 15000;
const TEXT_SYNC_MS = 60000;   // after the last keystroke; leaving the note saves at once
const ERASE_R = 10;
const COLORS = [["Black", "#17191C"], ["Blue", "#2E5BE6"], ["Red", "#D23B3B"], ["Green", "#23905A"]];
const AUDIO_EXTS = ["mp3", "m4a", "wav", "webm"];
const UPLOAD_EXTS = ["pdf", "docx", "pptx", ...AUDIO_EXTS];
const MAX_UPLOAD = 40 * 1024 * 1024;
const MAX_AUDIO = 200 * 1024 * 1024;
const PART = 20 * 1024 * 1024;   // bigger files go up in pieces: base64 adds a third, and GitHub limits one request
const MAX_FILES = 5;
const TOKEN_HELP = "https://github.com/settings/personal-access-tokens";

const app = document.getElementById("app");
const crumb = document.getElementById("crumb");
const dialog = document.getElementById("settings");
const exportBtn = document.getElementById("exportBtn");
const N = window.NoteLogic;
const { Store, Recorder } = window.LemmaDevice;

let cfg = readCfg();
let routeSeq = 0;
let leave = null;   // cleanup for the screen on screen right now

/* ---------- config and links ---------- */

function readCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(CFG_KEY));
    return c && typeof c.repo === "string" && typeof c.token === "string" && c.token ? c : null;
  } catch { return null; }
}

// One-link install: #c=<base64 JSON {repo, token}>. The hash is removed straight away.
function installFromLink() {
  const m = location.hash.match(/^#c=([^&]+)/);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const bin = atob(decodeURIComponent(m[1]));
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
    if (c && typeof c.repo === "string" && REPO_RE.test(c.repo) && typeof c.token === "string" && c.token) {
      const prev = readCfg() || {};
      if (prev.token && (prev.repo !== c.repo || prev.token !== c.token)
          && !confirm("Connect Lemma to " + c.repo + "? This replaces " + prev.repo + ".")) return;   // cancel keeps the old config
      const next = { repo: c.repo, token: c.token };
      if (prev.api) next.api = prev.api;   // api is only ever read from local storage, never from the link
      localStorage.setItem(CFG_KEY, JSON.stringify(next));
      cfg = next;
    }
  } catch { /* bad link: ignore it */ }
}

function api() { return (cfg && typeof cfg.api === "string" && cfg.api ? cfg.api : DEFAULT_API).replace(/\/+$/, ""); }

/* ---------- GitHub ---------- */

function authError() {
  return Object.assign(new Error("GitHub rejected the token. Check it in your GitHub settings, or sign out and connect again."), { auth: true });
}

async function gh(path, { method = "GET", body, accept } = {}) {
  if (!cfg) throw new Error("Not connected to GitHub yet.");
  const url = `${api()}/repos/${cfg.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
  const headers = {
    Authorization: `Bearer ${cfg.token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    Accept: accept || (method === "GET" ? "application/vnd.github.raw+json" : "application/vnd.github+json"),
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(url, { method, cache: "no-store", headers, body });
  if (r.status === 401) throw authError();
  return r;
}

function b64(s) {  // in slices: spreading a long transcript into one call overflows the stack
  const u = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}

function decodeB64(s) {
  const bin = atob(String(s).replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

// Content plus sha, or null when the file does not exist.
async function readFile(path) {
  const r = await gh(path, { accept: "application/vnd.github+json" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub said ${r.status} reading ${path}.`);
  const j = await r.json();
  // Over 1 MB GitHub leaves the content out of this reply. Reading that as an empty file once cost a page of ink.
  if (j.encoding === "none" || (!j.content && j.size > 0)) {
    const text = await readRaw(path);
    return text === null ? null : { sha: j.sha, text };
  }
  return { sha: j.sha, text: decodeB64(j.content || "") };
}

// Content only, or null when missing.
async function readRaw(path) {
  const r = await gh(path);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub said ${r.status} reading ${path}.`);
  return r.text();
}

// { sha } on success, or { conflict: true } on 409/422 (sha mismatch or file already exists).
async function putFile(path, text, sha, message) {
  const body = { message, content: b64(text) };
  if (sha) body.sha = sha;
  const r = await gh(path, { method: "PUT", body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw new Error(`GitHub said ${r.status} while saving ${path}.`);
  const j = await r.json();
  return { sha: j.content.sha };
}

// Binary upload: b64 is already base64. { sha } on success, { conflict: true } if the path exists.
async function putBytes(path, b64Content, message) {
  const r = await gh(path, { method: "PUT", body: JSON.stringify({ message, content: b64Content }) });
  if (r.status === 409 || r.status === 422) return { conflict: true };
  if (!r.ok) throw new Error(r.status === 413 ? "GitHub says the file is too large." : `GitHub said ${r.status} while uploading ${path}.`);
  const j = await r.json();
  return { sha: j.content.sha };
}

async function deleteFile(path, sha, message) {
  const r = await gh(path, { method: "DELETE", body: JSON.stringify({ message, sha }) });
  return r.ok;
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).slice(String(fr.result).indexOf(",") + 1));
    fr.onerror = () => reject(new Error("Couldn't read that file."));
    fr.readAsDataURL(file);
  });
}

async function readDir(path) {
  const r = await gh(path, { accept: "application/vnd.github+json" });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`GitHub said ${r.status} listing ${path}.`);
  const j = await r.json();
  return Array.isArray(j) ? j : [];
}

async function listClasses() {
  const entries = await readDir("classes");
  return entries.filter((e) => e && e.type === "dir" && CLASS_RE.test(e.name)).map((e) => e.name).sort();
}

// A note file, from this device when GitHub's sha says it hasn't changed.
async function readCached(path, sha) {
  try {
    const hit = await Store.get("cache", path);
    if (hit && sha && hit.sha === sha) return hit.text;
  } catch { /* no storage: just download it */ }
  const text = await readRaw(path);
  if (text !== null && sha) Store.put("cache", { path, sha, text }).catch(() => {});
  return text;
}

// Every note in a class, newest first: {slug, title, status, note}. note is the parsed file, or null if unreadable.
async function listNotes(cls) {
  const entries = await readDir(`classes/${cls}/lemma`);
  const files = entries.filter((e) => e && e.type === "file" && e.name.endsWith(".json")
    && !e.name.endsWith(".ink.json") && SLUG_RE.test(e.name.slice(0, -5)));
  const items = await Promise.all(files.map(async (e) => {
    const slug = e.name.slice(0, -5);
    try {
      const o = JSON.parse(await readCached(`classes/${cls}/lemma/${e.name}`, e.sha));
      const known = ["pending", "done", "failed"];
      if (o.todo === "practice") o.status = "done";   // the note is finished; only its extra questions are being written
      if (o.kind === "blank") {
        const md = entries.find((x) => x.name === slug + ".md");
        o.text = md ? N.fromMd(await readCached(`classes/${cls}/lemma/${md.name}`, md.sha) || "") : "";
      }
      return { cls, slug, title: typeof o.title === "string" && o.title ? o.title : "Untitled lecture",
        status: known.includes(o.status) ? o.status : "unreadable", note: o };
    } catch (err) {
      if (err.auth) throw err;
      return { cls, slug, title: slug, status: "unreadable", note: null };
    }
  }));
  return items.sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
}

async function createClass(name) {
  const cls = N.classSlug(name);
  if (!CLASS_RE.test(cls)) throw new Error("Type a class name, like CISC 221.");
  if ((await listClasses()).includes(cls)) throw new Error(`${cls} already exists.`);
  const res = await putFile(`classes/${cls}/README.md`, `# ${name.trim()}\n`, null, `lemma: new class ${cls}`);
  if (res.conflict) throw new Error(`${cls} already exists.`);
  return cls;
}

/* ---------- notes ---------- */

function todayStr() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const noteHref = (cls, slug) => `#/n/${encodeURIComponent(cls)}/${encodeURIComponent(slug)}`;
const classHref = (cls) => `#/c/${encodeURIComponent(cls)}`;
const extOf = (name) => (name.match(/\.([A-Za-z0-9]+)$/) || [, ""])[1].toLowerCase();

// Writes a new note under a free name (adds -2, -3, ... when it is taken). before(slug) runs first, for its uploads.
async function createNote(cls, title, fallback, fields, before) {
  const base = `${todayStr()}-${N.slugify(title) || fallback}`;
  for (let n = 1; n <= 99; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const path = `classes/${cls}/lemma/${slug}.json`;
    if (await readFile(path)) continue;
    const undo = before ? await before(slug) : null;
    if (undo === false) continue;   // a leftover upload already has this name
    const obj = Object.assign({ status: "pending", title, created: new Date().toISOString() }, fields);
    try {
      const res = await putFile(path, JSON.stringify(obj, null, 2) + "\n", null, `lemma: notes for ${cls}/${slug}`);
      if (!res.conflict) return slug;
    } catch (e) {
      if (undo) await undo();
      throw e;
    }
    if (undo) await undo();
  }
  throw new Error("Couldn't find a free file name for these notes. Try a different title.");
}

// Uploads files as <slug>.src1.<ext>, .src2, ... Returns a function that removes them again, or false if a name is taken.
async function uploadFiles(cls, slug, files, progress) {
  const up = [];
  const undo = async () => { for (const [path, sha] of up) await deleteFile(path, sha, `lemma: remove unused upload for ${cls}/${slug}`).catch(() => {}); };
  const total = files.reduce((n, f) => n + f.blob.size, 0) || 1;
  let sent = 0;
  try {
    for (const [i, f] of files.entries()) {
      for (let k = 0; k < f.parts; k++) {
        progress(Math.round((100 * sent) / total));
        const piece = f.parts === 1 ? f.blob : f.blob.slice(k * PART, (k + 1) * PART);
        const path = `classes/${cls}/lemma/${slug}.src${i + 1}.${f.ext}${f.parts === 1 ? "" : ".p" + (k + 1)}`;
        const res = await putBytes(path, await readAsBase64(piece), `lemma: upload for ${cls}/${slug}`);
        if (res.conflict) { await undo(); return false; }
        up.push([path, res.sha]);
        sent += piece.size;
      }
    }
  } catch (e) { await undo(); throw e; }
  return undo;
}

// Quick check that the file really is what its extension says, before uploading megabytes.
async function sniff(file, ext) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  if (ext === "pdf") return ascii.startsWith("%PDF");
  if (ext === "docx" || ext === "pptx") return ascii.startsWith("PK");
  if (ext === "m4a") return ascii.slice(4, 8) === "ftyp";
  if (ext === "webm") return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  if (ext === "wav") return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE";
  if (ext === "mp3") return ascii.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  return false;
}

function isVec(v) {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

function renderMath(node) {
  if (typeof window.renderMathInElement !== "function") return;  // KaTeX did not load (offline)
  try {
    window.renderMathInElement(node, {
      delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }],
      throwOnError: false,
    });
  } catch { /* leave the raw text */ }
}

/* ---------- small DOM helpers ---------- */

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  n.append(...kids.flat().filter((x) => x != null));
  return n;
}

function showNotice(box, err, kind = "error") {
  box.replaceChildren();
  if (!err) return;
  const d = el("div", { class: "notice", role: kind === "info" ? "status" : "alert", "data-kind": kind });
  d.textContent = typeof err === "string" ? err : (err.message || "Something went wrong.");
  if (err.auth) d.append(" ", el("a", { href: TOKEN_HELP, target: "_blank", rel: "noopener" }, "Open GitHub token settings"));
  box.append(d);
}

const ICONS = {
  back: "M15 5l-7 7 7 7", clip: "M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.4a1.6 1.6 0 0 1-2.3-2.3L14.500 7.500",
  plus: "M12 5v14M5 12h14", check: "M5 13l5 5L20 7", cross: "M6 6l12 12M18 6L6 18",
};
function icon(name) {
  const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "icon"); s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", ICONS[name]);
  s.append(p);
  return s;
}

function backLink(href, label) {
  return el("a", { class: "linkbtn back", href, "aria-label": `Back to ${label}` }, icon("back"), label);
}

// Each class keeps one colour on this device, on its tile, its page and its notes. All are dark enough for white text.
const TONES = ["#1F6F54", "#2B4FB5", "#A63D1A", "#7A3E8E", "#0E6B7C", "#9B2C55", "#4A5568", "#5E6A14"];
function tone(cls) {
  if (!cls) return "";
  let map = {};
  try { map = JSON.parse(localStorage.getItem("lemma.tones")) || {}; } catch { /* start again */ }
  if (!Number.isInteger(map[cls])) {
    const used = Object.values(map), times = TONES.map((_, i) => used.filter((u) => u === i).length);
    map[cls] = times.indexOf(Math.min(...times));
    try { localStorage.setItem("lemma.tones", JSON.stringify(map)); } catch { /* storage full: the colour is only for now */ }
  }
  return TONES[map[cls] % TONES.length];
}
function tint(node, cls) { if (cls) node.style.setProperty("--tone", tone(cls)); else node.style.removeProperty("--tone"); return node; }

const shortDate = (slug) => { const d = new Date(slug.slice(0, 10) + "T12:00"); return isNaN(d) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" }); };

// A small form in a dialog. fields is DOM; submit() may throw, and its error is shown in the dialog.
function ask(title, fields, action, submit) {
  const box = el("div", { "aria-live": "polite" });
  const ok = el("button", { class: "btn primary", type: "submit" }, action);
  const d = el("dialog", { class: "dialog", "aria-label": title }, el("form", { class: "field", novalidate: true, onsubmit: async (ev) => {
    ev.preventDefault();
    ok.disabled = true;
    showNotice(box, null);
    try { await submit(); d.close(); } catch (e) { showNotice(box, e); ok.disabled = false; }
  } }, el("h2", {}, title), ...fields, box,
    el("div", { class: "actions" }, el("button", { class: "btn", type: "button", onclick: () => d.close() }, "Cancel"), ok)));
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
}

function newClass(done) {
  const name = el("input", { id: "newclass", autocomplete: "off", placeholder: "e.g. CISC 221" });
  const hint = el("p", { class: "hint" }, "Makes a folder for it in your notes repo.");
  name.addEventListener("input", () => { const s = N.classSlug(name.value); hint.textContent = s ? `Folder: classes/${s}` : "Makes a folder for it in your notes repo."; });
  ask("New class", [el("label", { for: "newclass" }, "Class"), name, hint], "Add class", async () => done(await createClass(name.value)));
}

function newBlank(classes, cls) {
  const sel = classSelect(classes, cls);
  sel.id = "blankcls";
  const title = el("input", { id: "blanktitle", autocomplete: "off", placeholder: "e.g. Tutorial 3" });
  ask("New blank note", [el("label", { for: "blankcls" }, "Class"), sel, el("label", { for: "blanktitle" }, "Title"), title], "Create", async () => {
    if (!sel.value) throw new Error("Pick a class first.");
    if (!title.value.trim()) throw new Error("Give the note a title.");
    const slug = await createNote(sel.value, title.value.trim(), "note", { status: "done", kind: "blank" });
    location.hash = noteHref(sel.value, slug);
  });
}

// Nothing is chosen for you: a preselected class is how notes end up in the wrong folder.
function classSelect(classes, cls) {
  return el("select", {}, el("option", { value: "", disabled: true, selected: !cls }, classes.length ? "Pick a class" : "No classes yet"),
    ...classes.map((c) => el("option", { value: c, selected: c === cls }, N.className(c))));
}

function setScreen(...nodes) { exportBtn.hidden = true; app.replaceChildren(...nodes.filter(Boolean)); }   // replaceChildren(null) would print "null"

/* ---------- routing ---------- */

function dec(s) { try { return decodeURIComponent(s); } catch { return ""; } }

function parseRoute() {
  const h = location.hash;
  let m = h.match(/^#\/c\/([^/]+)$/);
  if (m && CLASS_RE.test(dec(m[1]))) return { name: "class", cls: dec(m[1]) };
  m = h.match(/^#\/n\/([^/]+)\/([^/]+)$/);
  if (m && CLASS_RE.test(dec(m[1])) && SLUG_RE.test(dec(m[2]))) return { name: "note", cls: dec(m[1]), slug: dec(m[2]) };
  m = h.match(/^#\/p\/([^/]+)(?:\/([^/]+))?$/);
  if (m && CLASS_RE.test(dec(m[1])) && (!m[2] || SLUG_RE.test(dec(m[2])))) return { name: "practice", cls: dec(m[1]), slug: m[2] ? dec(m[2]) : "" };
  return { name: "home" };
}

async function route() {
  installFromLink();
  const seq = ++routeSeq;
  if (leave) { const f = leave; leave = null; f(); }
  if (!cfg) {
    app.classList.remove("bleed");
    crumb.textContent = "";
    return renderSetup();
  }
  const r = parseRoute();
  app.classList.toggle("bleed", r.name === "note");
  if (r.name === "class") { crumb.replaceChildren(); return renderClass(r.cls, seq); }
  if (r.name === "note" || r.name === "practice") crumb.replaceChildren(el("a", { href: classHref(r.cls) }, N.className(r.cls)));
  if (r.name === "note") return renderNote(r.cls, r.slug, seq);
  if (r.name === "practice") return renderPractice(r.cls, r.slug, seq);
  crumb.textContent = "";
  return renderHome(seq);
}

/* ---------- setup ---------- */

async function connect(repo, token) {
  if (!REPO_RE.test(repo)) throw new Error("Enter the repo as owner/name, like yourname/notes.");
  if (!token) throw new Error("Paste your GitHub token.");
  const prev = readCfg();
  cfg = { repo, token, api: prev && prev.api };
  try {
    const r = await gh("classes", { accept: "application/vnd.github+json" });
    if (r.status === 404) throw new Error("No classes/ folder in that repo, or this token can't see it. Check the repo name and the token's repo access.");
    if (!r.ok) throw new Error(`GitHub said ${r.status}.`);
  } catch (e) {
    cfg = prev;
    throw e;
  }
  const saved = { repo, token };
  if (cfg.api) saved.api = cfg.api;
  localStorage.setItem(CFG_KEY, JSON.stringify(saved));
  cfg = saved;
}

function renderSetup() {
  const box = el("div", { "aria-live": "polite" });
  const repo = el("input", { id: "repo", autocomplete: "off", spellcheck: "false", placeholder: "yourname/notes", required: true });
  const token = el("input", { id: "token", type: "password", autocomplete: "off", spellcheck: "false", required: true });
  const btn = el("button", { class: "btn primary block", type: "submit" }, "Connect");
  const form = el("form", {
    class: "card field", novalidate: true,
    onsubmit: async (ev) => {
      ev.preventDefault();
      btn.disabled = true;
      showNotice(box, "Checking the repo…", "info");
      try {
        await connect(repo.value.trim(), token.value.trim());
        history.replaceState(null, "", "#/");
        route();
      } catch (e) {
        showNotice(box, e);
        btn.disabled = false;
      }
    },
  },
    el("label", { for: "repo" }, "Notes repo (owner/name)"), repo,
    el("label", { for: "token" }, "GitHub token"), token,
    el("p", { class: "hint" }, "Use a fine-grained personal access token that can access only your notes repo, with Contents set to Read and write. It is kept in this browser only."),
    el("div", { style: "margin-top:18px" }, btn),
    box);
  setScreen(el("h1", { class: "page-title" }, "Connect your notes repo"),
    el("p", { class: "hint" }, "Lemma writes your lecture notes into a GitHub repo of your choice."), form);
}

/* ---------- recording: a bar above every screen, so opening a note doesn't stop the lecture ---------- */

const live = document.getElementById("live");
const recorder = new Recorder((event, data) => {
  if (event === "tick") live.querySelector(".timer").textContent = clock(data.seconds);
  else if (event === "text") {
    live.querySelector(".final").textContent = data.text;
    live.querySelector(".interim").textContent = data.interim ? " " + data.interim : "";
    const box = live.querySelector(".text");
    box.scrollTop = box.scrollHeight;
  } else if (event === "warn") showNotice(live.querySelector(".warn"), data);
  else if (event === "end") {
    live.hidden = true;
    pendingRec = data.rec;
    if (data.reason) alertHome = `${data.reason} Everything up to ${clock(data.rec.seconds)} is saved below. Start again to keep going, then add both recordings to one note.`;
    if (parseRoute().name === "home") route(); else location.hash = "#/";
  }
});
let pendingRec = null, alertHome = "", starting = false;
live.querySelector("button").addEventListener("click", () => recorder.stop());
window.addEventListener("beforeunload", (e) => { if (recorder.rec) e.preventDefault(); });

function clock(s) {
  const p = (n) => String(n).padStart(2, "0");
  return (s >= 3600 ? Math.floor(s / 3600) + ":" : "") + p(Math.floor(s / 60) % 60) + ":" + p(s % 60);
}

async function startRecording(cls) {
  if (recorder.rec || starting) return;
  starting = true;
  live.querySelector(".final").textContent = live.querySelector(".interim").textContent = "";
  live.querySelector(".timer").textContent = clock(0);
  showNotice(live.querySelector(".warn"), null);
  try {
    await recorder.start(cls);
    live.hidden = false;
  } catch (e) {
    throw new Error(e && e.name === "NotAllowedError" ? "Microphone access was blocked. Allow it for this site in your browser, or record with another app and add the file below."
      : `Couldn't start recording: ${(e && e.message) || "no microphone was found"}`);
  } finally { starting = false; }
}

// A lecture left over from an older version of Lemma, which kept one draft in localStorage.
async function moveOldDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
    if (d && typeof d.text === "string" && d.text.trim()) {
      const when = d.saved || new Date().toISOString();
      await Store.put("recs", { id: "draft-" + when, started: when, seconds: 0, text: d.text, mime: "", bytes: 0, cls: "", sent: "" });
    }
    localStorage.removeItem(DRAFT_KEY);
  } catch { /* leave it where it is */ }
}

/* ---------- home ---------- */

function recLabel(rec) {
  const words = rec.text ? rec.text.split(/\s+/).filter(Boolean).length : 0;
  const when = new Date(rec.started).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `${when}, ${rec.bytes ? `${clock(rec.seconds)} long, ${Math.max(0.1, rec.bytes / 1048576).toFixed(1)} MB` : `about ${words} words`}`;
}
const recExt = (rec) => (/mp4|m4a|aac/.test(rec.mime) ? "m4a" : "webm");

function renderHome(seq) {
  const canRecord = Recorder.supported();
  let attached = [];   // {file} or {rec, useText}
  let classes = [];
  const homeBox = el("div"), recBox = el("div"), composeBox = el("div", { "aria-live": "polite" });

  const recBtn = el("button", { class: "recbtn", type: "button", disabled: !!recorder.rec, onclick: async () => {
    showNotice(homeBox, "Waiting for the microphone. If your browser asks, choose Allow. If this message stays, reload the page.", "info");
    recBtn.disabled = true;
    try { await startRecording(sel.value); showNotice(homeBox, null); } catch (e) { recBtn.disabled = false; showNotice(homeBox, e); }
  } }, el("span", { "aria-hidden": "true" }), "Record lecture");
  const ta = el("textarea", { id: "ta", rows: "7", "aria-label": "Transcript, topic, or your own notes", placeholder: "Type a topic, paste a transcript, or add your own notes. You can also record the lecture or add its slides below." });
  let sel = classSelect([], "");
  const selBox = el("div", {}, el("label", { for: "cls" }, "Class"), sel);
  const ttl = el("input", { id: "ttl", autocomplete: "off", placeholder: "Optional" });
  const fileIn = el("input", { id: "file", type: "file", multiple: true, class: "sr-only", accept: UPLOAD_EXTS.map((x) => "." + x).join(",") + ",audio/mp4,audio/x-m4a", onchange: () => addFiles() });
  const chips = el("ul", { class: "chips" });
  const make = el("button", { class: "btn primary", type: "button", onclick: () => makeNotes() }, "Make notes");
  const compose = el("section", { class: "pad", "aria-label": "New note" },
    el("div", { class: "padtop" }, selBox, el("div", { class: "wide" }, el("label", { for: "ttl" }, "Title"), ttl),
      el("div", { class: "date" }, el("span", {}, "Date"), el("b", {}, new Date().toLocaleDateString([], { month: "short", day: "numeric" })))),
    el("div", { class: "padbody" }, chips, ta),
    el("div", { class: "padfoot" }, canRecord ? recBtn : null,
      el("label", { class: "btn filebtn", for: "file" }, icon("clip"), "Add files"), fileIn, make));
  const paintTone = () => tint(compose, sel.value);
  selBox.addEventListener("change", paintTone);
  const folders = el("div", { class: "folders" });
  const folderBox = el("div", { "aria-live": "polite" });
  const results = el("div", { "aria-live": "polite" });

  function setClasses(list, chosen) {
    classes = list;
    const next = classSelect(list, chosen || sel.value);
    next.id = "cls";
    sel.replaceWith(next);
    sel = next;
    paintTone();
  }
  sel.id = "cls";

  function paintChips() {
    chips.replaceChildren(...attached.map((a, i) => el("li", {},
      el("span", {}, a.file ? a.file.name : `Recording, ${recLabel(a.rec)}`),
      a.rec && a.rec.bytes && a.rec.text ? el("label", { class: "check" }, el("input", { type: "checkbox", checked: a.useText, onchange: (e) => { a.useText = e.target.checked; } }), "Use the live transcript (faster, less accurate)") : null,
      el("button", { class: "linkbtn", type: "button", "aria-label": "Remove", onclick: () => { attached.splice(i, 1); paintChips(); } }, "Remove"))));
    chips.hidden = !attached.length;
  }

  async function addFiles() {
    const files = [...fileIn.files];
    fileIn.value = "";
    showNotice(composeBox, null);
    for (const file of files) {
      const ext = extOf(file.name), max = AUDIO_EXTS.includes(ext) ? MAX_AUDIO : MAX_UPLOAD;
      let bad = "";
      if (!UPLOAD_EXTS.includes(ext)) bad = "Lemma can read PDF, .docx, .pptx, .m4a, .mp3, .wav and .webm files. Save older .doc and .ppt files as .docx or .pptx first.";
      else if (attached.length >= MAX_FILES) bad = `A note can use up to ${MAX_FILES} files.`;
      else if (!file.size) bad = `${file.name} is empty.`;
      else if (file.size > max) bad = `${file.name} is ${(file.size / 1048576).toFixed(0)} MB. The limit is ${max / 1048576} MB.`;
      else if (!(await sniff(file, ext))) bad = `${file.name} doesn't look like a real .${ext} file.`;
      if (bad) showNotice(composeBox, bad); else attached.push({ file });
    }
    paintChips();
  }

  function attachRec(rec) {
    if (attached.some((a) => a.rec && a.rec.id === rec.id)) return;
    if (attached.length >= MAX_FILES) return showNotice(composeBox, `A note can use up to ${MAX_FILES} files.`);
    attached.push({ rec, useText: !rec.bytes });
    if (rec.cls && !sel.value && classes.includes(rec.cls)) { sel.value = rec.cls; paintTone(); }
    paintChips();
    compose.scrollIntoView({ block: "nearest" });
  }

  async function paintRecs() {
    let recs = [];
    try { recs = await Store.recs(); } catch (e) { return showNotice(recBox, "This browser isn't letting Lemma store recordings (private window?), so don't record here."); }
    const old = Date.now() - 7 * 86400000;
    for (const r of recs.filter((x) => x.sent && Date.parse(x.started) < old)) await Store.removeRec(r.id).catch(() => {});
    recs = recs.filter((r) => !(r.sent && Date.parse(r.started) < old) && !(recorder.rec && recorder.rec.id === r.id));
    if (seq !== routeSeq) return;
    recBox.replaceChildren();
    if (pendingRec) { const mine = recs.find((r) => r.id === pendingRec.id); pendingRec = null; if (mine) attachRec(mine); }
    if (!recs.length) return;
    recBox.append(el("h2", { class: "section" }, "Recordings on this device"), el("ul", { class: "list" }, recs.map((rec) => el("li", {},
      el("span", { class: "grow" }, recLabel(rec)),
      rec.sent ? el("a", { class: "linkbtn", href: "#/n/" + rec.sent }, "Open note") : null,
      el("button", { class: "linkbtn", type: "button", onclick: () => attachRec(rec) }, rec.sent ? "Use again" : "Use"),
      el("button", { class: "linkbtn", type: "button", onclick: () => saveRec(rec) }, "Save a copy"),
      el("button", { class: "linkbtn danger", type: "button", onclick: async () => {
        if (!confirm(rec.sent ? "Delete this recording from this device? Its note stays." : "Delete this recording? It hasn't been made into notes yet, and this can't be undone.")) return;
        await Store.removeRec(rec.id);
        attached = attached.filter((a) => !a.rec || a.rec.id !== rec.id);
        paintChips(); paintRecs();
      } }, "Delete")))));
  }

  async function saveRec(rec) {
    const blob = rec.bytes ? await Store.audio(rec) : new Blob([rec.text], { type: "text/plain" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `lecture-${rec.started.slice(0, 16).replace(/[:T]/g, "-")}.${rec.bytes ? recExt(rec) : "txt"}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  async function makeNotes() {
    const cls = sel.value, files = [], texts = [ta.value.trim()];
    if (!cls) return showNotice(composeBox, "Pick a class first.");
    if (!texts[0] && !attached.length) return showNotice(composeBox, "Add a file or a recording, or type something first.");
    make.disabled = true;
    try {
      for (const a of attached) {
        if (a.rec && a.useText) { texts.push(a.rec.text); continue; }
        const blob = a.file || await Store.audio(a.rec), ext = a.file ? extOf(a.file.name) : recExt(a.rec);
        if (!blob.size) throw new Error("That recording has no audio saved.");
        files.push({ blob, ext, name: a.file ? a.file.name.slice(0, 120) : `Recording ${a.rec.started.slice(0, 10)}`, parts: Math.ceil(blob.size / PART) });
      }
      const title = ttl.value.trim() || (attached[0] && attached.find((a) => a.file) ? attached.find((a) => a.file).file.name.replace(/\.[^.]*$/, "") : "");
      const fields = {}, text = texts.filter(Boolean).join("\n\n");
      if (text) fields.transcript = text;
      if (files.length) fields.sources = files.map(({ name, ext, parts }) => ({ name, ext, parts }));
      const used = attached.filter((a) => a.rec).map((a) => a.rec);
      showNotice(composeBox, "Sending to Lemma…", "info");
      const slug = await createNote(cls, title, "lecture", fields, files.length ? (s) => uploadFiles(cls, s, files, (pc) => showNotice(composeBox, `Uploading… ${pc}%`, "info")) : null);
      for (const rec of used) await Store.put("recs", Object.assign(rec, { sent: `${encodeURIComponent(cls)}/${encodeURIComponent(slug)}` })).catch(() => {});
      if (seq === routeSeq) location.hash = noteHref(cls, slug);
    } catch (e) {
      make.disabled = false;
      showNotice(composeBox, e);
    }
  }

  async function loadClasses(chosen) {
    try {
      const list = await listClasses();
      if (seq !== routeSeq) return;
      setClasses(list, chosen);
      folderBox.replaceChildren(...(list.length ? [] : [el("p", { class: "hint" }, "No classes yet. Add your first one.")]));
      folders.replaceChildren(...list.map((name) => {
        const [, dept, num] = N.className(name).match(/^([A-Z]{2,5}) (\d{3}[A-Z]?)$/) || [];
        return tint(el("a", { class: "folder", href: classHref(name) }, ...(num ? [dept + " ", el("b", {}, num)] : [N.className(name)])), name);
      }));
      paintRecs();
    } catch (e) {
      if (seq === routeSeq) { showNotice(folderBox, e); paintRecs(); }
    }
  }

  if (!canRecord) showNotice(homeBox, "This browser can't record. Record with another app and add the file below.", "info");
  if (alertHome) { showNotice(homeBox, alertHome); alertHome = ""; }
  paintChips();
  setScreen(el("h1", { class: "page-title" }, "New note"), compose, composeBox, homeBox,
    el("p", { class: "hint" }, "Everything on the pad becomes one note. PDF, Word and PowerPoint can be 40 MB, audio 200 MB. Recordings are saved on this device as you go; keep this page open."),
    recBox,
    el("div", { class: "sectionbar" }, el("h2", { class: "section" }, "Classes"),
      el("button", { class: "btn", type: "button", onclick: () => newBlank(classes, sel.value) }, icon("plus"), "New blank note"),
      el("button", { class: "btn", type: "button", onclick: () => newClass((cls) => loadClasses(cls)) }, icon("plus"), "New class")),
    searchBox("Search every class", results, () => classes, seq), results,
    folderBox, folders);
  moveOldDraft().then(() => loadClasses());
}

/* ---------- search ---------- */

function searchBox(label, results, classesOf, seq) {
  let run = 0, timer = null, loaded = null;
  const input = el("input", { type: "search", class: "search", "aria-label": label, placeholder: label, oninput: () => { clearTimeout(timer); timer = setTimeout(go, 250); } });
  async function go() {
    const mine = ++run, q = input.value.trim();
    if (q.length < 2) return results.replaceChildren();
    if (!loaded) {
      results.replaceChildren(el("p", { class: "hint" }, "Searching…"));
      loaded = Promise.all(classesOf().map(listNotes)).then((x) => x.flat());
      loaded.catch(() => { loaded = null; });
    }
    try {
      const hits = (await loaded).map((n) => ({ n, hit: n.note && N.searchNote(n.note, q) })).filter((x) => x.hit).sort((a, b) => b.hit.score - a.hit.score);
      if (mine !== run || seq !== routeSeq) return;
      results.replaceChildren(hits.length ? el("ul", { class: "list results" }, hits.slice(0, 30).map(({ n, hit }) => el("li", {},
        el("a", { href: noteHref(n.cls, n.slug) }, n.title),
        el("span", { class: "meta" }, `${N.className(n.cls)}, ${shortDate(n.slug)}`),
        hit.snippet ? el("p", { class: "snippet" }, hit.where ? el("b", {}, hit.where + ": ") : null, hit.snippet) : null)))
        : el("p", { class: "hint" }, `Nothing found for "${q}".`));
    } catch (e) { if (mine === run) showNotice(results, e); }
  }
  return input;
}

/* ---------- class page ---------- */

async function renderClass(cls, seq) {
  const body = el("div", { "aria-live": "polite" }, el("p", { class: "hint" }, "Loading notes…"));
  const bar = el("div", { class: "actionbar" }), results = el("div", { "aria-live": "polite" });
  setScreen(el("div", {}, backLink("#/", "Classes"), tint(el("h1", { class: "classhead" }, N.className(cls)), cls)), bar, body);
  const blank = el("button", { class: "btn", type: "button", onclick: () => newBlank([cls], cls) }, icon("plus"), "New blank note");
  bar.append(blank);
  try {
    const [notes, log] = await Promise.all([listNotes(cls), readLog(cls)]);
    if (seq !== routeSeq) return;
    body.replaceChildren();
    if (!notes.length) {
      body.append(el("p", { class: "hint" }, `No notes in ${N.className(cls)} yet. Go to Classes to record a lecture or add its slides.`));
      return;
    }
    const cards = notes.flatMap(cardsOf), n = N.practiceCounts(cards, log);
    const ready = notes.filter((x) => x.status === "done" && x.note.kind !== "review" && (x.note.kind !== "blank" || x.note.text.trim()));
    if (cards.length) bar.prepend(el("a", { class: "btn primary", href: `#/p/${encodeURIComponent(cls)}` }, n.missed ? `Practice (${n.missed} missed)` : "Practice"));
    if (ready.length > 1) blank.before(el("button", { class: "btn", type: "button", onclick: () => newReview(cls, ready) }, "Exam review"));
    const labels = { pending: "Writing…", done: "Ready", failed: "Failed", unreadable: "Unreadable" };
    const kinds = { review: "Review", blank: "My note" };
    body.append(searchBox(`Search ${N.className(cls)}`, results, () => [cls], seq), results, el("ul", { class: "list" }, notes.map((x) => {
      const c = N.practiceCounts(cardsOf(x), log);
      return el("li", {},
        el("span", { class: "meta date" }, shortDate(x.slug)),
        el("a", { href: noteHref(cls, x.slug) }, x.title),
        c.total ? el("span", { class: "meta" }, `${c.got}/${c.total} right`) : null,
        x.status !== "done" || kinds[x.note.kind] ? el("span", { class: `badge ${x.status}` }, x.status === "done" ? kinds[x.note.kind] : labels[x.status]) : null);
    })));
  } catch (e) {
    if (seq === routeSeq) showNotice(body, e);
  }
}

function newReview(cls, ready) {
  const title = el("input", { id: "revtitle", autocomplete: "off", placeholder: "e.g. Midterm 1 review" });
  const boxes = ready.map((n) => el("input", { type: "checkbox", value: n.slug }));
  const all = el("button", { class: "linkbtn", type: "button", onclick: () => { const on = !boxes.every((b) => b.checked); boxes.forEach((b) => { b.checked = on; }); } }, "Select all / none");
  ask("Exam review", [el("p", { class: "hint" }, "One sheet from the lectures you pick, with mixed practice questions."),
    el("label", { for: "revtitle" }, "Title"), title,
    el("div", { class: "picks" }, ready.map((n, i) => el("label", { class: "check" }, boxes[i], `${n.title}, ${shortDate(n.slug)}`))), all], "Write review", async () => {
    const from = boxes.filter((b) => b.checked).map((b) => b.value).reverse();   // oldest first, in teaching order
    if (!from.length) throw new Error("Pick at least one lecture.");
    if (from.length > 40) throw new Error("Pick up to 40 lectures.");
    const slug = await createNote(cls, title.value.trim() || "Exam review", "review", { kind: "review", from });
    location.hash = noteHref(cls, slug);
  });
}

/* ---------- practice ---------- */

const cardsOf = (x) => (x.status === "done" && Array.isArray(x.note.practice) ? x.note.practice : [])
  .filter((q) => q && typeof q.question === "string" && typeof q.answer === "string")
  .map((q) => ({ id: N.questionId(x.slug, q), q, slug: x.slug, title: x.title }));

// What you got and missed: one small file per class, merged from this device and GitHub.
// It sits in a subfolder because the notes repo's Lemma workflow runs for .json files directly under lemma/.
const logPath = (cls) => `classes/${cls}/lemma/progress/practice.json`;
const logKey = (cls) => `lemma.practice.${cls}`;
function localLog(cls) { try { return N.cleanLog(JSON.parse(localStorage.getItem(logKey(cls)))); } catch { return {}; } }

async function readLog(cls) {
  const local = localLog(cls);
  try {
    const raw = await readRaw(logPath(cls));
    return raw ? N.mergeLogs(N.cleanLog(JSON.parse(raw)), local) : local;
  } catch (e) { if (e.auth) throw e; return local; }
}

async function pushLog(cls) {
  for (let i = 0; i < 3; i++) {
    const remote = await readFile(logPath(cls));
    const theirs = remote ? N.cleanLog(JSON.parse(remote.text)) : {};
    const all = N.mergeLogs(theirs, localLog(cls));
    if (JSON.stringify(all) === JSON.stringify(theirs)) return;
    const res = await putFile(logPath(cls), JSON.stringify(all), remote && remote.sha, `lemma: practice in ${cls}`);
    if (!res.conflict) return;
  }
}

async function requestPractice(cls, slug, missed) {
  const path = `classes/${cls}/lemma/${slug}.json`, f = await readFile(path);
  if (!f) throw new Error("This note was deleted.");
  const note = JSON.parse(f.text);
  if (note.status !== "done" && note.todo !== "practice") throw new Error("This note is still being written.");
  delete note.practiceError;
  const res = await putFile(path, JSON.stringify(Object.assign(note, { status: "pending", todo: "practice", missed, asked: new Date().toISOString() }), null, 2) + "\n", f.sha, `lemma: more practice for ${cls}/${slug}`);
  if (res.conflict) throw new Error("This note changed while you were looking. Reload the page and try again.");
  if (location.hash === noteHref(cls, slug)) route(); else location.hash = noteHref(cls, slug);
}

async function renderPractice(cls, slug, seq) {
  const back = slug ? backLink(noteHref(cls, slug), "Back to the note") : backLink(classHref(cls), N.className(cls));
  const body = el("div", {}, el("p", { class: "hint" }, "Loading questions…"));
  setScreen(back, body);
  let log, cards, title;
  try {
    const [notes, l] = await Promise.all([listNotes(cls), readLog(cls)]);
    if (seq !== routeSeq) return;
    log = l;
    const from = slug ? notes.filter((n) => n.slug === slug) : notes;
    cards = from.flatMap(cardsOf);
    title = slug && from[0] ? from[0].title : N.className(cls);
  } catch (e) { if (seq === routeSeq) showNotice(body, e); return; }
  if (!cards.length) return body.replaceChildren(el("p", { class: "hint" }, "No practice questions here yet."));

  let queue = [], at = 0, missedNow = [], marked = [], dirty = false;
  leave = () => { if (dirty) pushLog(cls).catch(() => {}); };   // kept on this device either way

  function menu() {
    const c = N.practiceCounts(cards, log);
    const start = (list) => () => { queue = N.practiceOrder(list, log); at = 0; missedNow = []; marked = []; show(); };
    const missed = cards.filter((x) => log[x.id] && log[x.id].last === "missed"), fresh = cards.filter((x) => !log[x.id]);
    body.replaceChildren(el("h1", { class: "page-title" }, "Practice: " + title),
      el("div", { class: "card" },
        el("p", {}, `${c.total} questions: ${c.got} right last time, ${c.missed} missed, ${c.fresh} not tried.`),
        el("div", { class: "actionbar" },
          missed.length ? el("button", { class: "btn primary", type: "button", onclick: start(missed) }, `What I missed (${missed.length})`) : null,
          fresh.length ? el("button", { class: missed.length ? "btn" : "btn primary", type: "button", onclick: start(fresh) }, `Not tried (${fresh.length})`) : null,
          el("button", { class: missed.length || fresh.length ? "btn" : "btn primary", type: "button", onclick: start(cards) }, `Everything (${cards.length})`))));
  }

  function rich(html) { const d = el("div", { class: "qa" }); d.replaceChildren(sanitize(String(html || ""))); renderMath(d); return d; }

  function show() {
    if (at >= queue.length) return finish();
    const { q, id, slug: from, title: lecture } = queue[at];
    const hint = q.hint ? el("details", { class: "qhint" }, el("summary", {}, "Hint"), rich(q.hint)) : null;
    const answer = el("div", { hidden: true }, el("h2", { class: "section" }, "Answer"), rich(q.answer));
    const grade = (right) => () => {
      log = N.mark(log, id, right, new Date().toISOString());
      dirty = true;
      marked.push(right);
      if (!right) missedNow.push(queue[at]);
      try { localStorage.setItem(logKey(cls), JSON.stringify(N.mergeLogs(localLog(cls), log))); } catch { /* storage full */ }
      at++;
      show();
    };
    const marks = el("div", { class: "grade", hidden: true },
      el("button", { class: "btn miss", type: "button", onclick: grade(false) }, icon("cross"), "Missed it"),
      el("button", { class: "btn got", type: "button", onclick: grade(true) }, icon("check"), "Got it"));
    const reveal = el("button", { class: "btn primary", type: "button", onclick: () => { answer.hidden = marks.hidden = false; reveal.hidden = true; marks.lastChild.focus({ preventScroll: true }); } }, "Show answer");
    body.replaceChildren(
      el("div", { class: "qtop" }, el("span", {}, `Question ${at + 1} of ${queue.length}`),
        el("a", { href: noteHref(cls, from) }, q.section ? `${lecture}: ${q.section}` : lecture)),
      el("div", { class: "pips", "aria-hidden": "true" }, queue.map((_, i) => el("i", { class: i === at ? "now" : i > at ? "" : marked[i] ? "got" : "missed" }))),
      el("article", { class: "question" }, rich(q.question), hint, answer),
      el("div", { class: "actionbar" }, reveal), marks);
    window.scrollTo(0, 0);
  }

  function finish() {
    if (dirty) { dirty = false; pushLog(cls).catch(() => { dirty = true; }); }
    const box = el("div"), right = queue.length - missedNow.length;
    const again = missedNow.slice();
    const bySlug = slug || (again.length && again.every((c) => c.slug === again[0].slug) ? again[0].slug : "");
    const more = el("button", { class: "btn", type: "button", onclick: async () => {
      more.disabled = true;
      try { await requestPractice(cls, bySlug, again.map((c) => String(c.q.md || "")).filter(Boolean)); } catch (e) { more.disabled = false; showNotice(box, e); }
    } }, again.length ? "Write new ones like the ones I missed" : "Write more questions");
    body.replaceChildren(...[el("h1", { class: "page-title" }, `${right} of ${queue.length} right`),
      again.length ? el("div", { class: "card" }, el("p", {}, el("b", {}, "Look at these again")),
        el("ul", {}, again.map((c) => el("li", {}, el("a", { href: noteHref(cls, c.slug) }, c.q.section ? `${c.title}: ${c.q.section}` : c.title))))) : null,
      el("div", { class: "actionbar" },
        again.length ? el("button", { class: "btn primary", type: "button", onclick: () => { queue = again; at = 0; missedNow = []; marked = []; show(); } }, "Retry the missed ones") : null,
        el("button", { class: "btn", type: "button", onclick: menu }, "Back to the list"),
        bySlug ? more : null), box].filter(Boolean));
  }

  menu();
}

/* ---------- note page ---------- */

async function renderNote(cls, slug, seq) {
  const path = `classes/${cls}/lemma/${slug}.json`;
  setScreen(el("div", { class: "pad" }, backLink(classHref(cls), N.className(cls)), el("p", { class: "hint" }, "Loading…")));
  let file;
  try {
    file = await readFile(path);
  } catch (e) {
    if (seq === routeSeq) setScreen(backLink(classHref(cls), N.className(cls)), errorNode(e));
    return;
  }
  if (seq !== routeSeq) return;
  if (!file) {
    return setScreen(backLink(classHref(cls), N.className(cls)), el("p", { class: "hint" }, "This note doesn't exist (any more)."));
  }
  let note;
  try { note = JSON.parse(file.text); } catch {
    return setScreen(backLink(classHref(cls), N.className(cls)), errorNode("This note file isn't valid JSON."));
  }
  if (!note || typeof note !== "object") {
    return setScreen(backLink(classHref(cls), N.className(cls)), errorNode("This note file has no content."));
  }
  if (note.status === "done" || note.todo === "practice") return renderDone(cls, slug, note, seq);
  if (note.status === "pending") return renderPending(cls, slug, note, seq);
  if (note.status === "failed") return renderFailed(cls, slug, note, seq);
  setScreen(backLink(classHref(cls), N.className(cls)), errorNode("This note has a status Lemma doesn't know."));
}

function errorNode(err) {
  const box = el("div", {});
  showNotice(box, err);
  return box;
}

function noteTitle(note, slug) {
  return typeof note.title === "string" && note.title ? note.title : slug;
}

function sourceNames(note) {
  const list = Array.isArray(note.sources) ? note.sources : note.source ? [note.source] : [];
  return list.map((s) => (s && typeof s.name === "string" && s.name) || "your file");
}

function renderPending(cls, slug, note, seq) {
  const path = `classes/${cls}/lemma/${slug}.json`;
  const started = Date.now();
  const from = sourceNames(note);
  const isAudio = (Array.isArray(note.sources) ? note.sources : [note.source]).some((s) => s && AUDIO_EXTS.includes(s.ext));
  const limit = isAudio ? 3 * POLL_LIMIT_MS : POLL_LIMIT_MS;
  const box = el("div", { class: "pending-box", "aria-live": "polite" },
    el("div", { class: "spinner", "aria-hidden": "true" }),
    el("h1", { class: "page-title" }, noteTitle(note, slug)),
    el("p", {}, isAudio
      ? "Lemma is transcribing your recording and writing the notes. Audio can take 10 to 30 minutes."
      : note.kind === "review" ? "Lemma is combining your lectures into one review sheet. This usually takes a few minutes."
      : from.length ? `Lemma is reading ${from.join(" and ")} and writing the notes. This usually takes a few minutes.`
        : "Lemma is writing your notes. This usually takes a minute or two."),
    el("p", { class: "hint" }, "This page checks for updates every 10 seconds. You can leave it."));
  setScreen(backLink(classHref(cls), N.className(cls)), box);
  let timer = null;
  const poll = async () => {
    timer = null;
    try {
      const f = await readFile(path);
      if (seq !== routeSeq) return;
      if (f) {
        const n = JSON.parse(f.text);
        if (n && n.status !== "pending") return route();
      }
    } catch (e) {
      if (seq !== routeSeq) return;
      if (e.auth) return showNotice(box, e);
    }
    if (Date.now() - started > limit) {
      return box.append(el("div", { class: "notice", role: "alert", "data-kind": "error" },
        `Still pending after ${limit / 60000} minutes. Check the Actions tab of your notes repo for a failed run.`));
    }
    timer = setTimeout(poll, POLL_MS);
  };
  timer = setTimeout(poll, POLL_MS);
  leave = () => clearTimeout(timer);
}

function renderFailed(cls, slug, note, seq) {
  const path = `classes/${cls}/lemma/${slug}.json`;
  const box = el("div", {});
  const retry = el("button", { class: "btn primary", type: "button", onclick: async () => {
    retry.disabled = true;
    try {
      // Re-read for the current sha, then put the same object back as pending.
      const f = await readFile(path);
      if (!f) throw new Error("This note was deleted.");
      const next = JSON.parse(f.text);
      if (next.status !== "failed") return route();   // someone else already retried or finished it
      next.status = "pending";
      delete next.error;
      const res = await putFile(path, JSON.stringify(next, null, 2) + "\n", f.sha, `lemma: retry notes for ${cls}/${slug}`);
      if (res.conflict) throw new Error("This note changed while you were looking. Reload the page and try again.");
      route();
    } catch (e) {
      retry.disabled = false;
      showNotice(box, e);
    }
  } }, "Retry");
  const transcript = typeof note.transcript === "string" ? note.transcript : "";
  setScreen(backLink(classHref(cls), N.className(cls)),
    el("h1", { class: "page-title" }, noteTitle(note, slug)),
    el("div", { class: "notice", role: "alert", "data-kind": "error" },
      "Lemma couldn't write these notes: ", el("b", {}, String(note.error || "unknown error"))),
    el("p", { style: "margin-top:16px" }, retry),
    transcript ? el("details", { style: "margin-top:16px" }, el("summary", {}, "Transcript"),
      el("p", { style: "white-space:pre-wrap" }, transcript)) : null,
    box);
}

// s.html comes from the notes repo, so it is untrusted. Keep only the tags render_markdown emits; drop anything else with its children.
const SAFE_TAGS = new Set(["p", "ul", "li", "strong", "code", "h3", "h4", "h5", "h6", "div", "pre"]);
function sanitize(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out = document.createDocumentFragment();
  const walk = (src, dst) => {
    for (const n of src.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) dst.appendChild(document.createTextNode(n.textContent));
      else if (n.nodeType === Node.ELEMENT_NODE && SAFE_TAGS.has(n.tagName.toLowerCase())) {
        const tag = n.tagName.toLowerCase();
        const e = document.createElement(tag);
        if (tag === "div" && n.getAttribute("class") === "math-block") e.className = "math-block";
        walk(n, e);
        dst.appendChild(e);
      }
    }
  };
  walk(doc.body, out);
  return out;
}

/* ---------- check the source ---------- */

async function readBytes(path) {
  const r = await gh(path);
  if (!r.ok) throw new Error(r.status === 404 ? "The file isn't in your notes repo any more." : `GitHub said ${r.status} reading ${path}.`);
  return r.arrayBuffer();
}

// The small "From: slides.pdf, page 3" line under a section. Everything in it comes from the repo, so it is checked here.
function sourceLine(cls, note, refs) {
  const links = (Array.isArray(refs) ? refs : []).slice(0, 4).map((ref) => {
    if (!ref || typeof ref !== "object" || !Number.isInteger(ref.doc)) return null;
    if (note.kind === "review") {
      const slug = Array.isArray(note.from) ? note.from[ref.doc - 1] : null;
      return typeof slug === "string" && SLUG_RE.test(slug) ? el("a", { class: "src", href: noteHref(cls, slug) }, slug.replace(/^\d{4}-(\d\d-\d\d)-/, "$1 ").replace(/-/g, (m, i) => (i < 5 ? m : " "))) : null;
    }
    const page = Number.isInteger(ref.page) ? ref.page : 0, time = typeof ref.time === "string" ? ref.time : "";
    const file = Array.isArray(note.sources) ? note.sources[ref.doc - 1] : ref.doc === 1 ? note.source : null;
    const m = N.material(note.transcript, ref.doc);
    const name = (file && typeof file.name === "string" && file.name) || (m && m.name) || "Your material";
    if (!m && !file) return null;
    const label = name + (page ? `, ${file && file.ext === "pptx" ? "slide" : "page"} ${page}` : time ? ` at ${time}` : "");
    return el("button", { class: "src", type: "button", onclick: () => showSource(cls, note, { doc: ref.doc, page, time }, file, label) }, label);
  }).filter(Boolean);
  return links.length ? el("p", { class: "srcs" }, "From: ", links) : null;
}

function showSource(cls, note, ref, file, label) {
  const text = N.sourceText(note.transcript, ref), box = el("div", { "aria-live": "polite" });
  const files = file && file.ext === "pdf" && Array.isArray(file.files)
    ? file.files.filter((f) => typeof f === "string" && /^[a-z0-9][a-z0-9-]*\.src\d*\.pdf(\.p\d+)?$/.test(f)) : [];
  const open = files.length ? el("button", { class: "btn primary", type: "button", onclick: async () => {
    const tab = window.open("", "_blank");   // opened now, while the browser still counts it as your click
    open.disabled = true;
    showNotice(box, "Opening the PDF…", "info");
    try {
      const parts = await Promise.all(files.map((f) => readBytes(`classes/${cls}/lemma/${f}`)));
      const url = URL.createObjectURL(new Blob(parts, { type: "application/pdf" })) + (ref.page ? `#page=${ref.page}` : "");
      if (tab) { tab.opener = null; tab.location.replace(url); showNotice(box, null); }
      else showNotice(box, "Your browser blocked the new tab. Allow pop-ups for Lemma and try again.");
    } catch (e) { if (tab) tab.close(); showNotice(box, e); }
    open.disabled = false;
  } }, ref.page ? `Open the PDF at page ${ref.page}` : "Open the PDF") : null;
  const d = el("dialog", { class: "dialog wide", "aria-label": label }, el("h2", {}, label),
    text ? el("div", { class: "srctext", tabindex: "0" }, text) : el("p", { class: "hint" }, files.length ? "This page has no text to show, only a picture. Open the PDF to see it." : "Lemma has no text saved for this spot."),
    box, el("div", { class: "actions" }, el("button", { class: "btn", type: "button", onclick: () => d.close() }, "Close"), open));
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
}

/* ---------- typed notes ---------- */

// The text lives in the note's .md file, which Brain reads too. It is kept on this device at every keystroke.
// "base" is the GitHub text it was typed over: if that has changed since, both versions are kept.
function openEditor(cls, slug, title, body, statusEl, onView) {
  const path = `classes/${cls}/lemma/${slug}.md`, key = `lemma.text.${cls}/${slug}`;
  const ta = el("textarea", { class: "typing", "aria-label": "Note text", placeholder: "Type here. # Heading, - list, **bold**, `code`, $maths$", spellcheck: true });
  const view = el("div");
  let base = "", sha = null, timer = null, busy = false, again = false, editing = false, ready = false;
  body.append(ta, view);

  const grow = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 4 + "px"; };
  const say = (msg, bad) => { statusEl.textContent = msg; statusEl.classList.toggle("error", !!bad); };
  function keep() {
    try { localStorage.setItem(key, JSON.stringify({ text: ta.value, base })); return true; } catch { return false; }
  }
  function show(edit) {
    editing = edit;
    ta.hidden = !edit;
    view.hidden = edit;
    if (edit) { grow(); ta.focus({ preventScroll: true }); }
    else {
      view.replaceChildren(sanitize(N.markdown(ta.value)));
      if (!ta.value.trim()) view.append(el("p", { class: "hint" }, "Nothing here yet. Press Edit to type."));
      renderMath(view);
    }
    onView(edit);
  }
  // Another device changed the note too: keep all of it rather than guess.
  function combine(theirs) {
    if (theirs !== base && theirs.trim() && theirs !== ta.value) {
      ta.value = ta.value === base || !ta.value.trim() ? theirs : `${theirs.trimEnd()}\n\n## Also written on this device\n\n${ta.value}`;
      if (editing) grow(); else show(false);
    }
    base = theirs;
  }
  async function push() {
    clearTimeout(timer);
    timer = null;
    if (!ready || ta.value === base) return;
    if (busy) { again = true; return; }
    busy = true;
    say("Saving…");
    try {
      for (let i = 0; i < 3; i++) {
        const text = ta.value;
        const res = await putFile(path, N.toMd(title, text, todayStr()), sha, `lemma: typed note ${cls}/${slug}`);
        if (!res.conflict) {
          sha = res.sha;
          base = text;
          if (ta.value === text) { localStorage.removeItem(key); say("Saved"); } else { keep(); again = true; }
          return;
        }
        const f = await readFile(path);
        sha = f ? f.sha : null;
        combine(f ? N.fromMd(f.text) : "");
        keep();
      }
      throw new Error("GitHub kept changing this note. Try again in a moment.");
    } catch (e) {
      if (!navigator.onLine || e instanceof TypeError) say("Offline, saved on this device"); else say(`Couldn't save to GitHub: ${e.message}`, true);
      again = false;
    } finally {
      busy = false;
      if (again) { again = false; push(); }
    }
  }
  ta.addEventListener("input", () => {
    grow();
    if (keep()) say("Saved on this device"); else say("This device's storage is full. Saving to GitHub…", true);
    clearTimeout(timer);
    timer = setTimeout(push, TEXT_SYNC_MS);
  });
  const hidden = () => { if (document.visibilityState === "hidden") push(); };
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("online", push);

  async function load() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* none */ }
    const mine = saved && typeof saved.text === "string" && typeof saved.base === "string" ? saved : null;
    try {
      const f = await readFile(path);
      sha = f ? f.sha : null;
      const theirs = f ? N.fromMd(f.text) : "";
      if (mine) { ta.value = mine.text; base = mine.base; combine(theirs); } else ta.value = base = theirs;
      say("Saved");
    } catch (e) {
      if (e.auth) throw e;
      if (!mine) throw new Error("Couldn't load this note's text. Check your connection and reload.");   // never offer an empty page to type over it
      ta.value = mine.text;
      base = mine.base;
      say("Offline, saved on this device");
    }
    ready = true;
    show(!ta.value.trim());
    if (ta.value !== base) push();
  }
  return {
    saved: async () => { await push(); if (ta.value !== base) throw new Error("Save this note first: it hasn't reached GitHub yet."); },
    load, toggle: () => { show(!editing); if (!editing) push(); }, done: () => { if (editing) show(false); },
    close() { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("online", push); push(); clearTimeout(timer); },
  };
}

/* ---------- a finished note ---------- */

function renderDone(cls, slug, note, seq) {
  const blank = note.kind === "blank", review = note.kind === "review";
  const sections = Array.isArray(note.sections) ? note.sections : [];
  const sheet0 = el("article", { class: blank ? "sheet own" : "sheet", "aria-label": "Lecture notes" });
  const stamp = note.generated || note.created;
  const when = stamp ? new Date(stamp) : null;
  const names = sourceNames(note);
  sheet0.append(el("h1", {}, noteTitle(note, slug)),
    el("p", { class: "meta" }, [blank ? "Your note" : review ? "Exam review by Lemma" : "Written by Lemma",
      when && !isNaN(when) ? when.toLocaleDateString() : "",
      review && Array.isArray(note.from) ? `from ${note.from.length} lecture${note.from.length === 1 ? "" : "s"}` : names.length ? `from ${names.join(", ")}` : ""].filter(Boolean).join(" · ")));
  const widgets = [];
  for (const s of sections) {
    if (!s || typeof s !== "object") continue;
    if (typeof s.heading === "string" && s.heading) sheet0.append(el("h2", {}, s.heading));
    if (typeof s.html === "string") {
      const body = el("div", {});
      body.replaceChildren(sanitize(s.html));
      sheet0.append(body);
    }
    const w = s.widget;
    let d = null;
    if (w && w.type === "vector_projection" && isVec(w.a) && isVec(w.b)) {
      d = el("div", { class: "widget", "data-widget": "vector_projection" });
      d.dataset.a = JSON.stringify(w.a);
      d.dataset.b = JSON.stringify(w.b);
    } else if (w && typeof w === "object" && typeof w.type === "string" && w.type !== "vector_projection" && window.WidgetLogic.sanitize(w)) {
      // Every other widget: the spec goes in as JSON and widgets.js re-checks it before drawing.
      const { type, title, caption, ...rest } = w;
      d = el("div", { class: "widget", "data-widget": type });
      d.dataset.spec = JSON.stringify(rest);
    }
    if (d) {
      if (typeof w.title === "string") d.dataset.title = w.title;
      if (typeof w.caption === "string") d.dataset.caption = w.caption;
      sheet0.append(d);
      widgets.push(d);
    }
    const from = sourceLine(cls, note, s.sources);
    if (from) sheet0.append(from);
  }
  const bar = tint(el("div", { class: "notebar" }, backLink(classHref(cls), N.className(cls))), cls);
  const sheets = el("div", { class: "pages" }, outline(sheet0), bar, sheet0);
  const toolbar = el("div", { class: "toolbar", role: "toolbar", "aria-label": "Writing tools" });
  const noticeBox = el("div", { "aria-live": "polite" });
  const questions = cardsOf({ slug, status: "done", title: "", note }).length, writing = note.todo === "practice";
  if (questions) bar.append(el("a", { class: "btn primary", href: `#/p/${encodeURIComponent(cls)}/${encodeURIComponent(slug)}` }, `Practice (${questions})`));
  else if (!writing) {
    const make = el("button", { class: "btn", type: "button", onclick: async () => {
      make.disabled = true;
      try { if (editor) await editor.saved(); await requestPractice(cls, slug, []); } catch (e) { make.disabled = false; showNotice(noticeBox, e); }
    } }, "Make practice questions");
    bar.append(make);
  }
  if (writing) { showNotice(noticeBox, "Lemma is writing practice questions. You can keep reading.", "info"); watchPractice(cls, slug, seq, noticeBox); }
  else if (note.practiceError) showNotice(noticeBox, `Lemma couldn't write new questions: ${note.practiceError}`);
  let editor = null, typed = null;
  if (blank) {
    typed = el("div");
    sheet0.append(typed);
  }
  setScreen(noticeBox, toolbar, sheets);
  for (const d of widgets) window.mountWidget(d);   // widgets.js / vectors.js: DOMContentLoaded would not see this dynamic content
  renderMath(sheet0);
  exportBtn.hidden = false;   // only a finished note can be exported
  const ink = openInk(cls, slug, sheets, sheet0, toolbar, noticeBox);
  if (!blank) return;
  const saved = el("span", { class: "savestate", role: "status" });
  const edit = el("button", { class: "btn", type: "button", disabled: true, onclick: () => editor.toggle() }, "Edit");
  bar.append(edit, saved);
  editor = openEditor(cls, slug, noteTitle(note, slug), typed, saved, (on) => {
    edit.textContent = on ? "Done" : "Edit";
    toolbar.hidden = on;
    ink.show(!on);   // while typing the text moves, so ink waits until it is laid out again
  });
  finishEdit = editor.done;
  const prev = leave;
  leave = () => { finishEdit = null; editor.close(); if (prev) prev(); };
  editor.load().then(() => { edit.disabled = false; }).catch((e) => { if (seq === routeSeq) showNotice(noticeBox, e); });
}

// Jump list beside a long note, on screens with room for it. The part you are reading is marked.
function outline(sheet) {
  const heads = [...sheet.querySelectorAll("h2")];
  if (heads.length < 3) return "";
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const items = heads.map((h) => el("button", { type: "button", onclick: () => h.scrollIntoView({ behavior: calm ? "auto" : "smooth" }) }, h.textContent.replace(/\$/g, "")));
  const nav = el("nav", { class: "outline", "aria-label": "In this note" }, items);
  const mark = () => {
    if (!nav.isConnected) return document.removeEventListener("scroll", mark);
    let at = 0;
    heads.forEach((h, i) => { if (h.getBoundingClientRect().top < innerHeight * 0.35) at = i; });
    items.forEach((b, i) => { if (i === at) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current"); });
  };
  document.addEventListener("scroll", mark, { passive: true });
  requestAnimationFrame(mark);
  return nav;
}

let finishEdit = null;   // shows a typed note's finished text, so an export never prints the text box

function watchPractice(cls, slug, seq, box) {
  const began = Date.now();
  const poll = async () => {
    if (seq !== routeSeq) return;
    try {
      const f = await readFile(`classes/${cls}/lemma/${slug}.json`);
      if (seq !== routeSeq) return;
      const n = f && JSON.parse(f.text);
      if (n && n.todo !== "practice") {
        if (n.practiceError) return showNotice(box, `Lemma couldn't write new questions: ${n.practiceError}`);
        showNotice(box, "Your new questions are ready. ", "info");
        return box.lastChild.append(el("a", { href: `#/p/${encodeURIComponent(cls)}/${encodeURIComponent(slug)}` }, "Practice now"));
      }
    } catch (e) { if (e.auth) return showNotice(box, e); }
    if (Date.now() - began < POLL_LIMIT_MS) setTimeout(poll, POLL_MS);
    else if (seq === routeSeq) {
      showNotice(box, "The new questions are taking too long. ");
      box.lastChild.append(el("button", { class: "linkbtn", type: "button", onclick: () => requestPractice(cls, slug, []).catch((e) => showNotice(box, e)) }, "Ask again"));
    }
  };
  setTimeout(poll, POLL_MS);
}

/* ---------- export to PDF ---------- */

// The browser's print engine makes the PDF (real text, sharp formulas and diagrams). static/print.css hides the app.
const PRINT_WIDTH = 730;   // CSS px that fit across Letter or A4 inside the 8mm margins
let restorePrint = null;

// The pieces of a note that ink can belong to, in page order.
function inkBlocks(sheet) {
  return [...sheet.querySelectorAll("h1, h2, h3, h4, h5, h6, .meta, p, li, pre, .math-block, .katex-display, .widget")]
    .filter((b) => b.offsetHeight && !b.closest(".srcs") && !b.parentElement.closest(".widget, li, p, .math-block"));
}

// Ink is drawn at fixed spots on the screen, but page breaks and hidden controls move the text in the PDF.
// So each stroke is redrawn inside the block it was written on, and travels with it. Returns an undo function.
function pinInk(sheet) {
  const cv = sheet.querySelector("canvas");
  const strokes = cv && cv.strokes ? cv.strokes() : [];
  if (!strokes.length) return () => {};
  const blocks = inkBlocks(sheet).map((b) => ({ b, top: b.offsetTop, left: b.offsetLeft }));
  const NS = "http://www.w3.org/2000/svg";
  const layers = new Map();
  for (const stroke of strokes) {
    if (!stroke.pts.length) continue;
    const ys = stroke.pts.map((q) => q[1]);
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
    const at = blocks.filter((x) => x.top <= mid).pop() || blocks[0];
    let svg = layers.get(at.b);
    if (!svg) {
      svg = document.createElementNS(NS, "svg");
      svg.setAttribute("class", "print-ink");
      at.b.style.position = "relative";
      at.b.append(svg);
      layers.set(at.b, svg);
    }
    const pts = stroke.pts.length === 1 ? [stroke.pts[0], stroke.pts[0]] : stroke.pts;
    const line = document.createElementNS(NS, "polyline");
    line.setAttribute("points", pts.map((q) => `${q[0] - at.left},${q[1] - at.top}`).join(" "));
    line.setAttribute("stroke", stroke.color);
    line.setAttribute("stroke-width", stroke.w);
    svg.append(line);
  }
  cv.classList.add("no-print");
  return () => {
    for (const [b, svg] of layers) { svg.remove(); b.style.position = ""; }
    cv.classList.remove("no-print");
  };
}

function preparePrint() {
  const sheets = [...app.querySelectorAll(".sheet")];
  if (!sheets.length || restorePrint) return;
  if (finishEdit) finishEdit();
  const title = document.title;
  const heading = sheets[0].querySelector("h1");
  if (heading) document.title = heading.textContent;   // the suggested file name

  // A stack or graph still on step 0 is an empty picture: show its last step in the PDF.
  const moved = [...app.querySelectorAll(".wg-stepper input[type=range]")].filter((r) => r.value === "0");
  const step = (r, v) => { r.value = v; r.dispatchEvent(new Event("input")); };
  moved.forEach((r) => step(r, r.max));

  // Keep the on-screen width and shrink to fit, so lines wrap the same and ink stays where it was written.
  const width = sheets[0].offsetWidth;
  const unpin = pinInk(sheets[0]);   // measured now, while the layout is still the on-screen one
  for (const s of sheets) {
    s.style.padding = getComputedStyle(s).padding;
    s.style.width = width + "px";
    s.style.zoom = Math.min(1, PRINT_WIDTH / width);
  }
  // Blank ink pages with nothing on them are left out.
  for (const s of sheets.slice(1)) {
    const cv = s.querySelector("canvas");
    const empty = !cv || !cv.width || !cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data.some((v) => v);
    s.classList.toggle("no-print", empty);
  }

  restorePrint = () => {
    document.title = title;
    unpin();
    for (const s of sheets) { s.style.padding = ""; s.style.width = ""; s.style.zoom = ""; s.classList.remove("no-print"); }
    moved.forEach((r) => step(r, "0"));
    restorePrint = null;
  };
}

window.addEventListener("beforeprint", preparePrint);   // also covers Cmd+P
window.addEventListener("afterprint", () => { if (restorePrint) restorePrint(); });
exportBtn.addEventListener("click", async () => {
  if (document.fonts) await document.fonts.ready;
  window.print();
});

/* ---------- ink: pen, eraser, saving ---------- */

function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
// The pages in an ink file. An unreadable file throws, so it is never taken for an empty one and saved over.
function parseInk(text) {
  let pages;
  try { pages = JSON.parse(text).pages; } catch { pages = null; }
  if (!Array.isArray(pages)) throw Object.assign(new Error("The ink file on GitHub can't be read, so Lemma is leaving it alone. New ink stays on this device."), { unreadable: true });
  return cleanPages(pages);
}

const okPt = (q) => Array.isArray(q) && q.length === 2 && Number.isFinite(q[0]) && Number.isFinite(q[1]);

// Strokes come from a repo file, so drop any whose numbers the drawing code would choke on; a bad colour falls back to the default ink.
function cleanStroke(s) {
  if (!s || typeof s !== "object" || typeof s.id !== "string" || !Array.isArray(s.pts)) return null;
  if (!Number.isFinite(s.w) || s.w <= 0 || s.w > 50 || !s.pts.every(okPt)) return null;
  const color = typeof s.color === "string" && COLOR_RE.test(s.color) ? s.color : COLORS[0][1];
  const clean = Object.assign({}, s, { color }), a = N.cleanAnchor(s.a);
  if (a) clean.a = a; else delete clean.a;
  return clean;
}

function cleanPages(p) {
  const pages = Array.isArray(p) ? p.map((pg) => (Array.isArray(pg) ? pg.map(cleanStroke).filter(Boolean) : [])) : [];
  return pages.length ? pages : [[]];
}

// Union of strokes per page by id; page count is the larger of the two.
// shortcut: a stroke erased on one device can come back after a merge with another device's copy; a tombstone list would fix it, upgrade when erasing across devices matters
function mergePages(a, b) {
  const n = Math.max(a.length, b.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = a[i] || [], B = b[i] || [];
    const seen = new Set(A.map((s) => s.id));
    out.push(A.concat(B.filter((s) => !seen.has(s.id))));
  }
  return out;
}

function r1(v) { return Math.round(v * 10) / 10; }

function openInk(cls, slug, sheets, sheet0, toolbar, noticeBox) {
  const inkPath = `classes/${cls}/lemma/${slug}.ink.json`;
  const localKey = `lemma.ink.${cls}/${slug}`;
  const ink = { pages: [[]], sha: null, dirty: false, syncing: false, again: false, timer: null, tool: null, color: COLORS[0][1] };
  const sheetList = [sheet0];
  const canvases = [];
  const hist = [];
  let active = null, cur = null, erasing = false, changed = false, disposed = false;
  let penSeen = localStorage.getItem(PEN_KEY) === "1";   // once a stylus has been used here, fingers scroll and never draw
  let pan = null, penAt = 0, prevAnchor = null, blocked = false;

  /* toolbar */
  const eraseBtn = el("button", { class: "tool", type: "button", "aria-pressed": "false", title: "Eraser: wipes whole strokes", onclick: () => pickTool("eraser") }, "Eraser");
  const swatches = COLORS.map(([name, hex]) => el("button", { class: "pen", type: "button", "aria-label": `${name} pen`, title: `${name} pen (tap again to put it down)`, "aria-pressed": "false", style: `--c:${hex}`,
    onclick: () => { if (ink.tool === "pen" && ink.color === hex) ink.tool = null; else { ink.color = hex; ink.tool = "pen"; } paintTools(); } }));
  const undoBtn = el("button", { class: "tool", type: "button", "aria-label": "Undo last stroke", onclick: () => undo() }, "Undo");
  const status = el("span", { class: "savestate", role: "status" }, "");
  toolbar.replaceChildren(
    el("div", { class: "pens", role: "group", "aria-label": "Pens" }, ...swatches),
    eraseBtn, undoBtn, status);

  function pickTool(t) { ink.tool = ink.tool === t ? null : t; paintTools(); }

  function paintTools() {
    eraseBtn.setAttribute("aria-pressed", String(ink.tool === "eraser"));
    COLORS.forEach(([, hex], i) => swatches[i].setAttribute("aria-pressed", String(ink.color === hex && ink.tool === "pen")));
    for (const cv of canvases) if (cv) cv.className = "ink" + (ink.tool ? " " + ink.tool : "");
  }

  const MSG = { saved: "Saved", local: "Saved on this device", saving: "Saving…", offline: "Offline, saved on this device" };
  function setSave(state, msg) {
    status.textContent = msg || MSG[state] || "";
    status.classList.toggle("error", state === "error");
  }

  /* pages and canvases */
  function fit(cv) {
    const W = cv.offsetWidth, H = cv.offsetHeight;
    if (!W || !H) return;
    // iPads refuse a canvas over about 16 million pixels and draw nothing at all, so a long note gets softer ink.
    const d = Math.min(window.devicePixelRatio || 1, Math.sqrt(16e6 / (W * H)), 16000 / H);
    const w = Math.round(W * d), h = Math.round(H * d);
    if (cv.width === w && cv.height === h) return;
    cv.width = w; cv.height = h;
    cv.getContext("2d").setTransform(d, 0, 0, d, 0, 0);
    redraw(Number(cv.dataset.page));
  }

  // Where each stroke goes in the layout on screen now. Extra pages from older versions have no text, so their ink stays put.
  let blocks = null, placed = new WeakMap();
  function layout() {
    if (blocks) return blocks;
    blocks = inkBlocks(sheet0).map((b) => ({
      key: `${b.tagName}:${(b.dataset.widget ? b.dataset.widget + (b.dataset.title || "") : b.textContent.trim()).slice(0, 48)}`,
      l: b.offsetLeft, t: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight }));
    placed = new WeakMap();
    return blocks;
  }
  function place(page, s) {
    if (page || !s.a) return s;
    const b = layout();
    let q = placed.get(s);
    if (!q) placed.set(s, q = N.placeStroke(s, b));
    return q;
  }

  function drawStroke(cv, s, from) {
    const x = cv.getContext("2d"), P = s.pts;
    if (!P.length) return;
    x.strokeStyle = s.color; x.fillStyle = s.color; x.lineWidth = s.w; x.lineCap = "round"; x.lineJoin = "round";
    if (P.length === 1) { x.beginPath(); x.arc(P[0][0], P[0][1], s.w / 2, 0, Math.PI * 2); x.fill(); return; }
    x.beginPath(); x.moveTo(P[from][0], P[from][1]);
    for (let i = from + 1; i < P.length; i++) x.lineTo(P[i][0], P[i][1]);
    x.stroke();
  }

  function redraw(page) {
    const cv = canvases[page];
    if (!cv || !cv.width) return;
    cv.getContext("2d").clearRect(0, 0, cv.offsetWidth, cv.offsetHeight);
    (ink.pages[page] || []).forEach((s) => drawStroke(cv, place(page, s), 0));
  }

  function addCanvas(sheet, page) {
    const cv = el("canvas", { class: "ink", "aria-hidden": "true", "data-page": String(page) });
    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    cv.addEventListener("pointercancel", onCancel);
    sheet.append(cv);
    canvases[page] = cv;
    cv.strokes = () => (ink.pages[page] || []).map((s) => place(page, s));   // read by the PDF export
    if (ro) ro.observe(sheet);
    fit(cv);
    paintTools();
  }

  function syncSheets() {
    while (sheetList.length < ink.pages.length) {
      const page = sheetList.length;
      const s = el("article", { class: "sheet blank", "aria-label": `Blank page ${page + 1}` });
      sheets.append(s);
      sheetList[page] = s;
      addCanvas(s, page);
    }
    while (ink.pages.length < sheetList.length) ink.pages.push([]);
  }

  const ro = window.ResizeObserver ? new ResizeObserver(() => { blocks = null; canvases.forEach((cv) => cv && fit(cv)); redraw(0); }) : null;
  if (ro) ro.observe(sheet0);
  addCanvas(sheet0, 0);

  /* pointer input */
  function pt(e, cv) {
    const r = cv.getBoundingClientRect();
    const sx = r.width ? cv.offsetWidth / r.width : 1, sy = r.height ? cv.offsetHeight / r.height : 1;
    return [r1((e.clientX - r.left) * sx), r1((e.clientY - r.top) * sy)];
  }

  function eraseAt(page, p) {
    const S = ink.pages[page];
    const keep = S.filter((s) => !place(page, s).pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < ERASE_R + s.w));
    if (keep.length !== S.length) { ink.pages[page] = keep; changed = true; redraw(page); }
  }

  function onDown(e) {
    if (!ink.tool) return;   // pen and eraser off: let the page's text, sliders and widgets take the tap
    const cv = e.currentTarget, page = Number(cv.dataset.page), pen = e.pointerType === "pen";
    if (e.button > 0) return;
    e.preventDefault();
    if (pen) {
      if (!penSeen) { penSeen = true; try { localStorage.setItem(PEN_KEY, "1"); } catch { /* storage full */ } }
      penAt = Date.now();
      pan = null;
      if (active && !active.pen) dropStroke();   // the palm landed first: forget what it drew
    }
    if (active) return;   // one pointer draws at a time
    try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (e.pointerType === "touch" && penSeen) {
      if (!pan && Date.now() - penAt > 500) pan = { id: e.pointerId, y: e.clientY, x: e.clientX, on: false };
      return;
    }
    active = { cv, page, id: e.pointerId, pen, erased: ink.pages[page] };
    fit(cv);
    const p = pt(e, cv);
    if (ink.tool === "pen") {
      cur = { id: newId(), tool: "pen", color: ink.color, w: r1(1 + 3 * (e.pressure || 0.5)), pts: [p] };
      ink.pages[page].push(cur);
      hist.push(page);
      changed = true;
      drawStroke(cv, cur, 0);
    } else {
      erasing = true;
      eraseAt(page, p);
    }
  }

  function addPoint(p) {   // a point less than a pixel from the last one adds size and nothing you can see
    const last = cur.pts[cur.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.9) cur.pts.push(p);
  }

  function onMove(e) {
    if (pan && e.pointerId === pan.id) {
      const dy = e.clientY - pan.y;
      if (pan.on || Math.abs(dy) > 8) { window.scrollBy(0, -dy); pan.on = true; pan.y = e.clientY; }
      return;
    }
    if (!active || e.pointerId !== active.id) return;
    if (active.pen) penAt = Date.now();
    const cv = active.cv;
    if (cur) {
      const evs = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      const before = cur.pts.length;
      for (const q of evs.length ? evs : [e]) addPoint(pt(q, cv));
      if (cur.pts.length > before) drawStroke(cv, cur, before - 1);
    } else if (erasing) {
      eraseAt(active.page, pt(e, cv));
    }
  }

  function endPointer() {
    if (active && active.pen) penAt = Date.now();
    cur = active = null;
    erasing = changed = false;
  }

  function onUp(e) {
    if (pan && e.pointerId === pan.id) { pan = null; return; }
    if (!active || e.pointerId !== active.id) return;
    if (cur && active.page === 0) {
      prevAnchor = N.anchorStroke(cur, layout(), prevAnchor);
      if (prevAnchor) cur.a = prevAnchor;
    }
    const save = changed;
    endPointer();
    if (save) commit();
  }

  // Undo whatever the current touch has done, as if it never landed.
  function dropStroke() {
    const page = active.page;
    if (cur) { ink.pages[page] = ink.pages[page].filter((s) => s !== cur); hist.pop(); } else ink.pages[page] = active.erased;
    endPointer();
    redraw(page);
  }

  // The system took the pointer. For a finger that means it was a palm or a gesture; for a pen, keep what was written.
  function onCancel(e) {
    if (active && e.pointerId === active.id && !active.pen && e.pointerType === "touch") return dropStroke();
    onUp(e);
  }

  function undo() {
    let i = hist.pop();
    if (i === undefined || !ink.pages[i] || !ink.pages[i].length) {
      i = ink.pages.length - 1;
      while (i > 0 && !ink.pages[i].length) i--;
    }
    if (!ink.pages[i] || !ink.pages[i].length) return;
    ink.pages[i].pop();
    redraw(i);
    commit();
  }

  /* saving: local on every change, GitHub debounced */
  function saveLocal() {
    try { localStorage.setItem(localKey, JSON.stringify({ pages: ink.pages })); return true; } catch { return false; }
  }

  function commit() {
    ink.dirty = true;
    if (saveLocal()) { setSave("local"); scheduleSync(); } else pushInk();   // this device is full: GitHub is the only safe place
  }

  function scheduleSync() {
    clearTimeout(ink.timer);
    ink.timer = setTimeout(pushInk, SYNC_MS);
  }

  function mergeRemote(text) {
    ink.pages = mergePages(ink.pages, parseInk(text));
    syncSheets();
    canvases.forEach((_, i) => redraw(i));
    saveLocal();
  }

  async function pushInk() {
    clearTimeout(ink.timer);
    ink.timer = null;
    if (!ink.dirty || blocked) return;
    if (ink.syncing) { ink.again = true; return; }
    ink.syncing = true;
    let failed = false;
    setSave("saving");
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const snap = JSON.stringify({ pages: ink.pages });
        const res = await putFile(inkPath, snap, ink.sha, `lemma: ink for ${cls}/${slug}`);
        if (!res.conflict) {
          ink.sha = res.sha;
          ink.dirty = JSON.stringify({ pages: ink.pages }) !== snap;
          setSave(ink.dirty ? "local" : "saved");
          return;
        }
        // Someone else (another device) saved first: merge their strokes in and try again.
        const remote = await readFile(inkPath);
        ink.sha = remote ? remote.sha : null;
        if (remote) mergeRemote(remote.text);
        ink.dirty = true;
      }
      throw new Error("GitHub kept changing the ink file. Try again in a moment.");
    } catch (e) {
      failed = true;
      if (e.unreadable) { blocked = true; setSave("error", e.message); }
      else if (!navigator.onLine || e instanceof TypeError) setSave("offline");
      else setSave("error", `Couldn't save to GitHub: ${e.message}`);
    } finally {
      ink.syncing = false;
      if (ink.dirty && !failed) {
        if (ink.again) { ink.again = false; pushInk(); } else scheduleSync();
      } else {
        ink.again = false;
      }
    }
  }

  async function loadInk() {
    let remote = null;
    let remotePages = [[]];
    try {
      remote = await readFile(inkPath);
      if (disposed) return;
      if (remote) remotePages = parseInk(remote.text);
      ink.sha = remote ? remote.sha : null;
    } catch (e) {
      if (disposed) return;
      if (e.auth) return showNotice(noticeBox, e);
      if (e.unreadable) { blocked = true; showNotice(noticeBox, e); }
      setSave("offline");   // keep working from this device's copy; the next save merges with GitHub
      ink.sha = null;
    }
    let localPages = [[]];
    try {
      const raw = JSON.parse(localStorage.getItem(localKey));
      localPages = cleanPages(raw && raw.pages);
    } catch { /* no local copy */ }
    ink.pages = mergePages(remotePages, localPages);
    syncSheets();
    canvases.forEach((_, i) => redraw(i));
    if (JSON.stringify({ pages: ink.pages }) !== JSON.stringify({ pages: remotePages })) {
      ink.dirty = true;
      saveLocal();
      setSave("local");
      scheduleSync();
    } else if (!ink.dirty) {
      setSave("saved");
    }
  }

  /* lifecycle */
  const onVis = () => { if (document.visibilityState === "hidden") pushInk(); };
  const onHide = () => pushInk();
  const onOnline = () => { if (ink.dirty) pushInk(); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onHide);
  window.addEventListener("online", onOnline);

  const prev = leave;
  leave = () => {
    disposed = true;
    if (prev) prev();
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("online", onOnline);
    if (ro) ro.disconnect();
    if (ink.dirty) pushInk();   // leaving the note: flush unsent ink
    clearTimeout(ink.timer);
  };

  paintTools();
  loadInk();
  return { show(on) { for (const cv of canvases) if (cv) cv.hidden = !on; if (on) { blocks = null; fit(canvases[0]); redraw(0); } } };
}

/* ---------- settings ---------- */

document.getElementById("settingsBtn").addEventListener("click", () => {
  document.getElementById("settingsRepo").textContent = cfg ? cfg.repo : "not connected";
  document.getElementById("signOut").hidden = !cfg;
  dialog.showModal();
});
document.getElementById("settingsClose").addEventListener("click", () => dialog.close());
document.getElementById("signOut").addEventListener("click", async () => {
  await recorder.stop();
  const unsent = (await Store.recs().catch(() => [])).filter((r) => !r.sent).length;
  if (unsent && !confirm(`${unsent === 1 ? "A recording hasn't" : unsent + " recordings haven't"} been made into notes yet. Sign out and delete ${unsent === 1 ? "it" : "them"}?`)) return;
  if (leave) { const f = leave; leave = null; f(); }
  await Store.wipe().catch(() => {});
  for (const k of Object.keys(localStorage)) if (k.startsWith("lemma.")) localStorage.removeItem(k);
  cfg = null;
  dialog.close();
  history.replaceState(null, "", "#/");
  route();
});

window.addEventListener("hashchange", route);
route();
})();
