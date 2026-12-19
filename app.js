// Lemma web app: record or paste a lecture, write it to the notes repo, read the notes, write ink on them.
// Everything runs inside this IIFE so it cannot clash with the globals that static/vectors.js defines.
(() => {
"use strict";

const DEFAULT_API = "https://api.github.com";
const CLASS_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CFG_KEY = "lemma.cfg";
const DRAFT_KEY = "lemma.draft";
const POLL_MS = 10000;
const POLL_LIMIT_MS = 15 * 60 * 1000;
const SYNC_MS = 15000;
const DRAFT_MS = 5000;
const ERASE_R = 10;
const COLORS = [["Black", "#17191C"], ["Blue", "#2E5BE6"], ["Red", "#D23B3B"], ["Green", "#23905A"]];
const UPLOAD_EXTS = ["pdf", "docx", "pptx", "mp3", "wav"];
const AUDIO_EXTS = ["mp3", "wav"];
const MAX_UPLOAD = 40 * 1024 * 1024;   // GitHub's contents API takes up to 100 MB, but base64 adds a third
const TOKEN_HELP = "https://github.com/settings/personal-access-tokens";

const app = document.getElementById("app");
const crumb = document.getElementById("crumb");
const dialog = document.getElementById("settings");
const exportBtn = document.getElementById("exportBtn");
const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;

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

async function listNotes(cls) {
  const entries = await readDir(`classes/${cls}/lemma`);
  const files = entries.filter((e) => e && e.type === "file" && e.name.endsWith(".json")
    && !e.name.endsWith(".ink.json") && SLUG_RE.test(e.name.slice(0, -5)));
  const items = await Promise.all(files.map(async (e) => {
    const slug = e.name.slice(0, -5);
    try {
      const o = JSON.parse(await readRaw(`classes/${cls}/lemma/${e.name}`));
      const known = ["pending", "done", "failed"];
      return { slug, title: typeof o.title === "string" && o.title ? o.title : "Untitled lecture",
        status: known.includes(o.status) ? o.status : "unreadable" };
    } catch (err) {
      if (err.auth) throw err;
      return { slug, title: slug, status: "unreadable" };
    }
  }));
  return items.sort((a, b) => (a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0));
}

/* ---------- notes ---------- */

function slugify(s) {
  return String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
}

function todayStr() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Writes a pending note under a free slug (adds -2, -3, ... when the name is taken).
async function createNote(cls, title, transcript) {
  const base = `${todayStr()}-${slugify(title) || "lecture"}`;
  for (let n = 1; n <= 99; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const path = `classes/${cls}/lemma/${slug}.json`;
    if (await readFile(path)) continue;
    const obj = { status: "pending", title, transcript, created: new Date().toISOString() };
    const res = await putFile(path, JSON.stringify(obj, null, 2) + "\n", null, `lemma: notes for ${cls}/${slug}`);
    if (!res.conflict) return { slug };
  }
  throw new Error("Couldn't find a free file name for these notes. Try a different title.");
}

// Quick check that the file really is what its extension says, before uploading megabytes.
async function sniff(file, ext) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const ascii = String.fromCharCode(...head);
  if (ext === "pdf") return ascii.startsWith("%PDF");
  if (ext === "docx" || ext === "pptx") return ascii.startsWith("PK");
  if (ext === "wav") return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WAVE";
  if (ext === "mp3") return ascii.startsWith("ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
  return false;
}

// Uploads the file, then writes a pending note that points at it. The Action extracts the text and writes the notes.
async function createUploadNote(cls, title, file, ext) {
  const stem = file.name.replace(/\.[^.]*$/, "");
  const name = title || stem;
  const base = `${todayStr()}-${slugify(name) || "upload"}`;
  const content = await readAsBase64(file);
  for (let n = 1; n <= 99; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const path = `classes/${cls}/lemma/${slug}.json`;
    if (await readFile(path)) continue;
    const srcPath = `classes/${cls}/lemma/${slug}.src.${ext}`;
    const up = await putBytes(srcPath, content, `lemma: upload ${file.name} for ${cls}/${slug}`);
    if (up.conflict) continue;
    const obj = { status: "pending", title: name, source: { name: file.name.slice(0, 120), ext }, created: new Date().toISOString() };
    try {
      const res = await putFile(path, JSON.stringify(obj, null, 2) + "\n", null, `lemma: notes for ${cls}/${slug}`);
      if (!res.conflict) return { slug };
    } catch (e) {
      await deleteFile(srcPath, up.sha, `lemma: remove unused upload for ${cls}/${slug}`).catch(() => {});
      throw e;
    }
    await deleteFile(srcPath, up.sha, `lemma: remove unused upload for ${cls}/${slug}`).catch(() => {});
  }
  throw new Error("Couldn't find a free file name for these notes. Try a different title.");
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

function backLink(href, label) {
  return el("a", { class: "linkbtn", href, "aria-label": `Back to ${label}` }, `← ${label}`);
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
  if (r.name === "class") { crumb.textContent = r.cls; return renderClass(r.cls, seq); }
  if (r.name === "note") { crumb.textContent = r.cls; return renderNote(r.cls, r.slug, seq); }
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

/* ---------- home: record or paste, pick a class ---------- */

function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
    return d && typeof d.text === "string" && d.text.trim() ? d : null;
  } catch { return null; }
}

function renderHome(seq) {
  let rec = null, recording = false, final = "", interim = "", startedAt = 0, lastStart = 0, quick = 0;
  let draftTimer = null, clock = null, bannerHidden = false;

  const banner = el("div");
  const speechBox = el("div");
  const homeBox = el("div");

  const liveFinal = el("span");
  const liveInterim = el("span", { class: "interim" });
  const timer = el("span", { class: "timer" }, "00:00");
  const stopBtn = el("button", { class: "btn", type: "button", onclick: () => endRecording() }, "Stop");
  const live = el("section", { class: "live", hidden: true, "aria-label": "Lecture in progress" },
    el("div", { class: "top" }, el("span", { class: "dot", "aria-hidden": "true" }),
      el("b", {}, "Listening"), timer, stopBtn),
    el("div", { class: "text" }, liveFinal, liveInterim));

  const recBtn = el("button", { class: "recbtn", type: "button", "aria-label": "Start lecture", onclick: () => startRecording() },
    el("span", { "aria-hidden": "true" }));
  const ta = el("textarea", { id: "ta", rows: "6", placeholder: "Paste a lecture transcript, or type a topic such as Dijkstra's algorithm" });
  const sel = el("select", { id: "cls" }, el("option", { value: "", disabled: true, selected: true }, "Loading classes…"));
  const ttl = el("input", { id: "ttl", autocomplete: "off", placeholder: "Optional, e.g. Heaps and priority queues" });
  const composeBox = el("div", { "aria-live": "polite" });
  const fileIn = el("input", { id: "file", type: "file", accept: UPLOAD_EXTS.map((x) => "." + x).join(","),
    onchange: () => uploadNotes() });
  const make = el("button", { class: "btn primary", type: "button", disabled: true, onclick: () => makeNotes() }, "Make notes");
  const compose = el("section", { class: "card compose", "aria-label": "Make notes" },
    el("label", { for: "ta" }, "Paste a transcript or type a topic"), ta,
    el("div", { class: "row" },
      el("div", {}, el("label", { for: "cls" }, "Class"), sel),
      el("div", {}, el("label", { for: "ttl" }, "Title"), ttl),
      make),
    el("p", { class: "hint" }, "Live transcript fills this box when you stop. Notes appear on the note page within a couple of minutes."),
    el("label", { for: "file" }, "Or upload a file"), fileIn,
    el("p", { class: "hint" }, "PDF, Word (.docx), slides (.pptx), or MP3/WAV audio, up to 40 MB. Lemma starts as soon as you choose a file, using the class and title above. Audio takes longer to transcribe."),
    composeBox);

  const folders = el("div", { class: "folders" });
  const folderBox = el("div", { "aria-live": "polite" });

  function paintDraft() {
    banner.replaceChildren();
    const d = readDraft();
    if (!d || bannerHidden || recording) return;
    const words = d.text.split(/\s+/).filter(Boolean).length;
    const when = d.saved ? new Date(d.saved).toLocaleString() : "earlier";
    banner.append(el("div", { class: "card draft", role: "status" },
      el("span", {}, `Unsent lecture from ${when}, about ${words} words.`),
      el("span", { style: "display:flex;gap:8px;flex-wrap:wrap" },
        el("button", { class: "btn primary", type: "button", onclick: () => {
          ta.value = d.text; bannerHidden = true; paintDraft(); ta.focus();
        } }, "Continue"),
        el("button", { class: "btn danger", type: "button", onclick: () => {
          localStorage.removeItem(DRAFT_KEY); paintDraft();
        } }, "Discard"))));
  }

  function saveDraft() {
    if (!final.trim()) return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ text: final.trim(), saved: new Date().toISOString() })); } catch { /* storage full */ }
  }

  function paintLive() {
    liveFinal.textContent = final;
    liveInterim.textContent = interim ? " " + interim : "";
  }

  function tick() {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    timer.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  // Runs when recognition has really stopped (or we stopped it): show the transcript in the compose box.
  function finishUI() {
    clearInterval(draftTimer); clearInterval(clock); draftTimer = clock = null;
    saveDraft();
    live.hidden = true;
    recBtn.disabled = false;
    if (!recording) ta.value = final;
    paintDraft();
  }

  function endRecording() {
    if (!recording) return;
    recording = false;
    try { rec.stop(); } catch { /* already stopped */ }
    finishUI();
  }

  function startRecording() {
    if (!SpeechCtor || recording) return;
    showNotice(homeBox, null);
    final = ta.value.trim();
    interim = "";
    rec = new SpeechCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    rec.onresult = (e) => {
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) final = (final + " " + r[0].transcript).trim();
        else pending += r[0].transcript;
      }
      interim = pending;
      paintLive();
      if (!recording) ta.value = final;
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        recording = false;
        showNotice(homeBox, "Microphone access was blocked, so Lemma can't listen. Paste the transcript instead.");
        finishUI();
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        showNotice(homeBox, `Speech recognition reported "${e.error}". Lemma will keep trying.`, "info");
      }
    };
    rec.onend = () => {
      if (!recording) return finishUI();
      // Browsers end recognition after silence or about a minute. Restart, but stop if it keeps dying at once.
      const now = Date.now();
      quick = now - lastStart < 1000 ? quick + 1 : 0;
      lastStart = now;
      if (quick > 5) {
        recording = false;
        showNotice(homeBox, "Speech recognition keeps stopping, so Lemma stopped listening. Your words so far are kept in the box.");
        return finishUI();
      }
      try { rec.start(); } catch {
        recording = false;
        showNotice(homeBox, "Couldn't restart speech recognition. Your words so far are kept in the box.");
        finishUI();
      }
    };
    recording = true;
    startedAt = Date.now();
    lastStart = startedAt;
    quick = 0;
    try { rec.start(); } catch {
      recording = false;
      showNotice(homeBox, "Couldn't start speech recognition. Paste the transcript instead.");
      return;
    }
    live.hidden = false;
    recBtn.disabled = true;
    bannerHidden = true;
    paintDraft();
    paintLive();
    tick();
    clock = setInterval(tick, 1000);
    draftTimer = setInterval(saveDraft, DRAFT_MS);
  }

  async function uploadNotes() {
    const file = fileIn.files && fileIn.files[0];
    if (!file) return;
    const reset = () => { fileIn.value = ""; };
    const ext = (file.name.match(/\.([A-Za-z0-9]+)$/) || [, ""])[1].toLowerCase();
    const cls = sel.value;
    if (!UPLOAD_EXTS.includes(ext)) { reset(); return showNotice(composeBox, "Lemma can read PDF, Word (.docx), slides (.pptx), MP3 and WAV files. Older .doc and .ppt files need to be saved as .docx or .pptx first."); }
    if (!cls) { reset(); return showNotice(composeBox, "Pick a class first, then choose the file."); }
    if (file.size > MAX_UPLOAD) { reset(); return showNotice(composeBox, `That file is ${(file.size / 1048576).toFixed(0)} MB. The limit is ${MAX_UPLOAD / 1048576} MB.`); }
    if (file.size === 0) { reset(); return showNotice(composeBox, "That file is empty."); }
    if (recording) endRecording();
    make.disabled = true; fileIn.disabled = true;
    showNotice(composeBox, `Uploading ${file.name}…`, "info");
    try {
      if (!(await sniff(file, ext))) throw new Error(`That doesn't look like a real .${ext} file.`);
      const { slug } = await createUploadNote(cls, ttl.value.trim(), file, ext);
      if (seq === routeSeq) location.hash = `#/n/${encodeURIComponent(cls)}/${encodeURIComponent(slug)}`;
    } catch (e) {
      make.disabled = false; fileIn.disabled = false; reset();
      showNotice(composeBox, e);
    }
  }

  async function makeNotes() {
    if (recording) endRecording();
    const text = ta.value.trim();
    const cls = sel.value;
    if (!text) return showNotice(composeBox, "Paste a transcript or type a topic first.");
    if (!cls) return showNotice(composeBox, "Pick a class first.");
    make.disabled = true;
    showNotice(composeBox, "Sending to Lemma…", "info");
    try {
      const { slug } = await createNote(cls, ttl.value.trim(), text);
      try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      if (seq === routeSeq) location.hash = `#/n/${encodeURIComponent(cls)}/${encodeURIComponent(slug)}`;
    } catch (e) {
      make.disabled = false;
      showNotice(composeBox, e);
    }
  }

  async function loadClasses() {
    try {
      const list = await listClasses();
      if (seq !== routeSeq) return;
      sel.replaceChildren();
      folders.replaceChildren();
      folderBox.replaceChildren();
      if (!list.length) {
        sel.append(el("option", { value: "", disabled: true, selected: true }, "No classes yet"));
        make.disabled = true; fileIn.disabled = true;
        folderBox.replaceChildren(el("p", { class: "hint" }, "No classes yet. Add a folder named classes/<class> to your notes repo."));
        return;
      }
      list.forEach((name, i) => {
        sel.append(el("option", { value: name }, name));
        folders.append(el("a", { class: `folder tone-${i % 5}`, href: `#/c/${encodeURIComponent(name)}` },
          el("span", { class: "shape", "aria-hidden": "true" }),
          el("b", {}, name)));
      });
      make.disabled = false;
    } catch (e) {
      if (seq === routeSeq) showNotice(folderBox, e);
    }
  }

  leave = () => { if (recording) endRecording(); };

  if (!SpeechCtor) {
    recBtn.hidden = true;
    showNotice(speechBox, "Live transcript isn't available in this browser (Firefox and some others don't support it). Paste a transcript below instead.", "info");
  }
  const hero = el("section", { class: "card hero", "aria-label": "Record" },
    recBtn,
    el("div", {}, el("h1", {}, "Start lecture"),
      el("p", {}, "One tap and Lemma listens. When you stop, the transcript goes into notes for the class you pick.")));

  setScreen(
    banner, hero, speechBox, live, homeBox,
    el("h2", { class: "section" }, "Make notes"),
    compose,
    el("h2", { class: "section" }, "Classes"),
    folderBox, folders);
  paintDraft();
  loadClasses();
}

/* ---------- class page ---------- */

async function renderClass(cls, seq) {
  const body = el("div", { "aria-live": "polite" }, el("p", { class: "hint" }, "Loading notes…"));
  setScreen(el("div", {}, backLink("#/", "Classes"), el("h1", { class: "page-title" }, cls)), body);
  try {
    const notes = await listNotes(cls);
    if (seq !== routeSeq) return;
    body.replaceChildren();
    if (!notes.length) {
      body.append(el("p", { class: "hint" }, `No Lemma notes in ${cls} yet. Start a lecture from home, or paste one.`));
      return;
    }
    const labels = { pending: "Writing…", done: "Ready", failed: "Failed", unreadable: "Unreadable" };
    body.append(el("ul", { class: "list" }, notes.map((n) => el("li", {},
      el("a", { href: `#/n/${encodeURIComponent(cls)}/${encodeURIComponent(n.slug)}` }, n.title),
      el("span", { class: `badge ${n.status}` }, labels[n.status]),
      el("span", { class: "meta" }, n.slug.slice(0, 10))))));
  } catch (e) {
    if (seq === routeSeq) showNotice(body, e);
  }
}

/* ---------- note page ---------- */

async function renderNote(cls, slug, seq) {
  const path = `classes/${cls}/lemma/${slug}.json`;
  setScreen(el("div", { class: "pad" }, backLink(`#/c/${encodeURIComponent(cls)}`, cls), el("p", { class: "hint" }, "Loading…")));
  let file;
  try {
    file = await readFile(path);
  } catch (e) {
    if (seq === routeSeq) setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), errorNode(e));
    return;
  }
  if (seq !== routeSeq) return;
  if (!file) {
    return setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), el("p", { class: "hint" }, "This note doesn't exist (any more)."));
  }
  let note;
  try { note = JSON.parse(file.text); } catch {
    return setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), errorNode("This note file isn't valid JSON."));
  }
  if (!note || typeof note !== "object") {
    return setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), errorNode("This note file has no content."));
  }
  if (note.status === "pending") return renderPending(cls, slug, note, seq);
  if (note.status === "failed") return renderFailed(cls, slug, note, seq);
  if (note.status === "done") return renderDone(cls, slug, note, seq);
  setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), errorNode("This note has a status Lemma doesn't know."));
}

function errorNode(err) {
  const box = el("div", {});
  showNotice(box, err);
  return box;
}

function noteTitle(note, slug) {
  return typeof note.title === "string" && note.title ? note.title : slug;
}

function renderPending(cls, slug, note, seq) {
  const path = `classes/${cls}/lemma/${slug}.json`;
  const started = Date.now();
  const isAudio = !!(note.source && AUDIO_EXTS.includes(note.source.ext));
  const limit = isAudio ? 3 * POLL_LIMIT_MS : POLL_LIMIT_MS;
  const box = el("div", { class: "pending-box", "aria-live": "polite" },
    el("div", { class: "spinner", "aria-hidden": "true" }),
    el("h1", { class: "page-title" }, noteTitle(note, slug)),
    el("p", {}, isAudio
      ? "Lemma is transcribing your recording and writing the notes. Audio can take 10 to 30 minutes."
      : note.source ? `Lemma is reading ${note.source.name || "your file"} and writing the notes. This usually takes a few minutes.`
        : "Lemma is writing your notes. This usually takes a minute or two."),
    el("p", { class: "hint" }, "This page checks for updates every 10 seconds."));
  setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), box);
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
  setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls),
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

function renderDone(cls, slug, note, seq) {
  const sections = Array.isArray(note.sections) ? note.sections : [];
  const sheet0 = el("article", { class: "sheet", "aria-label": "Lecture notes" });
  const stamp = note.generated || note.created;
  const when = stamp ? new Date(stamp) : null;
  sheet0.append(el("h1", {}, noteTitle(note, slug)),
    el("p", { class: "meta" }, (when && !isNaN(when) ? `Written by Lemma · ${when.toLocaleDateString()}` : "Written by Lemma")
      + (note.source && typeof note.source.name === "string" ? ` · from ${note.source.name}` : "")));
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
  }
  const sheets = el("div", { class: "pages" }, sheet0);
  const toolbar = el("div", { class: "toolbar", role: "toolbar", "aria-label": "Writing tools" });
  const noticeBox = el("div", { "aria-live": "polite" });
  setScreen(backLink(`#/c/${encodeURIComponent(cls)}`, cls), noticeBox, toolbar, sheets);
  for (const d of widgets) window.mountWidget(d);   // widgets.js / vectors.js: DOMContentLoaded would not see this dynamic content
  renderMath(sheet0);
  exportBtn.hidden = false;   // only a finished note can be exported
  openInk(cls, slug, sheets, sheet0, toolbar, noticeBox);
}

/* ---------- export to PDF ---------- */

// The browser's print engine makes the PDF (real text, sharp formulas and diagrams). static/print.css hides the app.
const PRINT_WIDTH = 730;   // CSS px that fit across Letter or A4 inside the 8mm margins
let restorePrint = null;

// Ink is stored at fixed spots on the note, but page breaks and hidden controls move the text in the PDF.
// So each stroke is redrawn inside the block it was written on, and travels with it. Returns an undo function.
function pinInk(sheet) {
  const cv = sheet.querySelector("canvas");
  const strokes = cv && cv.strokes ? cv.strokes() : [];
  if (!strokes.length) return () => {};
  const blocks = [...sheet.querySelectorAll("h1, h2, .meta, p, li, .math-block, .katex-display, .widget")]
    .filter((b) => !b.parentElement.closest(".widget, li, p"))
    .map((b) => ({ b, top: b.offsetTop, left: b.offsetLeft }));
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

/* ---------- ink: pen, eraser, pages, saving ---------- */

function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const okPt = (q) => Array.isArray(q) && q.length === 2 && Number.isFinite(q[0]) && Number.isFinite(q[1]);

// Strokes come from a repo file, so drop any whose numbers the drawing code would choke on; a bad colour falls back to the default ink.
function cleanStroke(s) {
  if (!s || typeof s !== "object" || typeof s.id !== "string" || !Array.isArray(s.pts)) return null;
  if (!Number.isFinite(s.w) || s.w <= 0 || s.w > 50 || !s.pts.every(okPt)) return null;
  const color = typeof s.color === "string" && COLOR_RE.test(s.color) ? s.color : COLORS[0][1];
  return Object.assign({}, s, { color });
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

  /* toolbar */
  const penBtn = el("button", { class: "tool", type: "button", "aria-pressed": "false", title: "Pen (tap again to put it down and use the text and sliders)", onclick: () => pickTool("pen") }, "Pen");
  const eraseBtn = el("button", { class: "tool", type: "button", "aria-pressed": "false", title: "Eraser: wipes whole strokes", onclick: () => pickTool("eraser") }, "Eraser");
  const swatches = COLORS.map(([name, hex]) => el("button", { class: "sw", type: "button", "aria-label": `${name} ink`, "aria-pressed": "false", style: `background:${hex}`,
    onclick: () => { ink.color = hex; ink.tool = "pen"; paintTools(); } }));
  const undoBtn = el("button", { class: "tool", type: "button", "aria-label": "Undo last stroke", onclick: () => undo() }, "Undo");
  const addBtn = el("button", { class: "tool", type: "button", "aria-label": "Add a blank page", title: "Add a blank page", style: "font-size:20px", onclick: () => { ink.pages.push([]); syncSheets(); commit(); } }, "+");
  const status = el("span", { class: "savestate", role: "status" }, "");
  toolbar.replaceChildren(
    el("div", { class: "group" }, penBtn, eraseBtn),
    el("div", { class: "group", role: "group", "aria-label": "Ink colour" }, ...swatches),
    undoBtn, addBtn, status);

  function pickTool(t) { ink.tool = ink.tool === t ? null : t; paintTools(); }

  function paintTools() {
    penBtn.setAttribute("aria-pressed", String(ink.tool === "pen"));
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
    const d = window.devicePixelRatio || 1;
    const W = cv.offsetWidth, H = cv.offsetHeight;
    if (!W || !H) return;
    const w = Math.round(W * d), h = Math.round(H * d);
    if (cv.width === w && cv.height === h) return;
    cv.width = w; cv.height = h;
    cv.getContext("2d").setTransform(d, 0, 0, d, 0, 0);
    redraw(Number(cv.dataset.page));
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
    (ink.pages[page] || []).forEach((s) => drawStroke(cv, s, 0));
  }

  function addCanvas(sheet, page) {
    const cv = el("canvas", { class: "ink", "aria-hidden": "true", "data-page": String(page) });
    cv.addEventListener("pointerdown", onDown);
    cv.addEventListener("pointermove", onMove);
    cv.addEventListener("pointerup", onUp);
    cv.addEventListener("pointercancel", onUp);
    sheet.append(cv);
    canvases[page] = cv;
    cv.strokes = () => ink.pages[page] || [];   // read by the PDF export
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

  const ro = window.ResizeObserver ? new ResizeObserver(() => canvases.forEach((cv) => cv && fit(cv))) : null;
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
    const keep = S.filter((s) => !s.pts.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < ERASE_R + s.w));
    if (keep.length !== S.length) { ink.pages[page] = keep; changed = true; redraw(page); }
  }

  function onDown(e) {
    if (!ink.tool) return;   // pen and eraser off: let the page's text, sliders and widgets take the tap
    const cv = e.currentTarget, page = Number(cv.dataset.page);
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    active = { cv, page };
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

  function onMove(e) {
    if (!active) return;
    const cv = active.cv;
    if (cur) {
      const evs = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
      const list = evs.length ? evs : [e];
      const before = cur.pts.length;
      for (const q of list) cur.pts.push(pt(q, cv));
      drawStroke(cv, cur, Math.max(0, before - 1));
    } else if (erasing) {
      eraseAt(active.page, pt(e, cv));
    }
  }

  function onUp() {
    cur = null;
    erasing = false;
    active = null;
    if (changed) { changed = false; commit(); }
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
    try { localStorage.setItem(localKey, JSON.stringify({ pages: ink.pages })); } catch { /* storage full: keep it on screen */ }
  }

  function commit() {
    saveLocal();
    ink.dirty = true;
    setSave("local");
    scheduleSync();
  }

  function scheduleSync() {
    clearTimeout(ink.timer);
    ink.timer = setTimeout(pushInk, SYNC_MS);
  }

  function mergeRemote(text) {
    let remote = null;
    try { remote = JSON.parse(text).pages; } catch { remote = null; }
    ink.pages = mergePages(ink.pages, cleanPages(remote));
    syncSheets();
    canvases.forEach((_, i) => redraw(i));
    saveLocal();
  }

  async function pushInk() {
    clearTimeout(ink.timer);
    ink.timer = null;
    if (!ink.dirty) return;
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
      if (!navigator.onLine || e instanceof TypeError) setSave("offline");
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
      if (remote) {
        try { remotePages = cleanPages(JSON.parse(remote.text).pages); } catch { remotePages = [[]]; }
      }
      ink.sha = remote ? remote.sha : null;
    } catch (e) {
      if (disposed) return;
      if (e.auth) return showNotice(noticeBox, e);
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
}

/* ---------- settings ---------- */

document.getElementById("settingsBtn").addEventListener("click", () => {
  document.getElementById("settingsRepo").textContent = cfg ? cfg.repo : "not connected";
  document.getElementById("signOut").hidden = !cfg;
  dialog.showModal();
});
document.getElementById("settingsClose").addEventListener("click", () => dialog.close());
document.getElementById("signOut").addEventListener("click", () => {
  if (leave) { const f = leave; leave = null; f(); }
  for (const k of Object.keys(localStorage)) if (k.startsWith("lemma.")) localStorage.removeItem(k);
  cfg = null;
  dialog.close();
  history.replaceState(null, "", "#/");
  route();
});

window.addEventListener("hashchange", route);
route();
})();
