// What Lemma keeps on this device (IndexedDB), and the lecture recorder that writes to it.
//   recs:   one row per recording {id, started, seconds, text, mime, bytes, cls, sent}
//   chunks: its audio, a few seconds at a time, so a crash or a dead battery loses seconds and not the lecture
//   cache:  note files by path and sha, so lists and search don't download everything again
(function () {
  "use strict";

  let opening = null;
  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const r = indexedDB.open("lemma", 1);
        r.onupgradeneeded = () => {
          r.result.createObjectStore("recs", { keyPath: "id" });
          r.result.createObjectStore("chunks", { keyPath: ["rec", "n"] });
          r.result.createObjectStore("cache", { keyPath: "path" });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => { opening = null; reject(r.error || new Error("This browser won't let Lemma store data.")); };
      });
    }
    return opening;
  }

  // Runs work(store) and resolves with its request's result once the data is safely on disk.
  async function tx(name, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(name, mode);
      const req = work(t.objectStore(name));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = t.onabort = () => reject(t.error || new Error("Couldn't write to this device's storage."));
    });
  }

  // A piece of audio and the row that counts it are written together, so a crash can't leave one without the other.
  async function putChunk(rec, n, data) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(["recs", "chunks"], "readwrite");
      t.objectStore("chunks").put({ rec: rec.id, n, data });
      t.objectStore("recs").put(Object.assign({}, rec, { bytes: rec.bytes + data.size }));
      t.oncomplete = () => { rec.bytes += data.size; resolve(); };
      t.onerror = t.onabort = () => reject(t.error || new Error("Couldn't write to this device's storage."));
    });
  }

  const range = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);
  const Store = {
    put: (name, row) => tx(name, "readwrite", (s) => s.put(row)),
    get: (name, key) => tx(name, "readonly", (s) => s.get(key)),
    recs: async () => (await tx("recs", "readonly", (s) => s.getAll())).sort((a, b) => (a.started < b.started ? 1 : -1)),
    async audio(rec) {
      const rows = await tx("chunks", "readonly", (s) => s.getAll(range(rec.id)));
      return new Blob(rows.map((r) => r.data), { type: rec.mime });
    },
    async removeRec(id) {
      await tx("chunks", "readwrite", (s) => s.delete(range(id)));
      await tx("recs", "readwrite", (s) => s.delete(id));
    },
    async wipe() { for (const name of ["recs", "chunks", "cache"]) await tx(name, "readwrite", (s) => s.clear()); },
  };

  /* ---------- recorder ---------- */

  const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  // Phones and iPads give the microphone to one listener at a time, so there the recording comes first.
  const mobile = /Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
  const BITS = 32000;       // plenty for speech: an 80-minute lecture is about 19 MB
  const CHUNK_MS = 5000;

  function audioMime() {
    if (!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return "";
    return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  }

  // on(event, data): "tick" | "text" | "warn" (message) | "end" ({rec, reason})
  class Recorder {
    constructor(on) { this.on = on; this.rec = null; }

    static supported() { return !!(audioMime() || SpeechCtor); }

    async start(cls) {
      const rec = { id: new Date().toISOString() + "-" + Math.random().toString(36).slice(2, 6), started: new Date().toISOString(),
        seconds: 0, text: "", mime: "", bytes: 0, cls: cls || "", sent: "" };
      const type = audioMime();
      if (type) {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, autoGainControl: true, echoCancellation: false, noiseSuppression: false } });
        this.media = new MediaRecorder(this.stream, { mimeType: type, audioBitsPerSecond: BITS });
        rec.mime = (this.media.mimeType || type).split(";")[0];
      }
      this.rec = rec;
      this.t0 = Date.now();
      this.n = 0;
      this.writes = Promise.resolve();
      this.failed = false;
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      try { await Store.put("recs", rec); } catch (e) { this.release(); this.rec = null; throw e; }
      if (this.media) {
        this.media.ondataavailable = (e) => this.keep(e.data);
        this.media.onstop = () => this.finish("The microphone stopped.");     // finish() ignores this when we stopped it
        this.media.onerror = () => this.finish("The microphone stopped.");
        this.stream.getAudioTracks()[0].addEventListener("ended", () => this.finish("The microphone was disconnected."));
        this.media.start(CHUNK_MS);
      }
      if (SpeechCtor && (!this.media || !mobile)) this.listen();
      this.clock = setInterval(() => {
        rec.seconds = Math.floor((Date.now() - this.t0) / 1000);
        this.on("tick", rec);
        if (rec.seconds % 5 === 0) this.save();
      }, 1000);
      this.awake = () => { if (document.visibilityState === "visible") this.stayAwake(); };
      document.addEventListener("visibilitychange", this.awake);
      this.stayAwake();
      return rec;
    }

    async stayAwake() {
      if (!navigator.wakeLock) return;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (this.rec) this.lock = lock; else lock.release();
      } catch { /* low battery mode refuses: the recording itself is still saved */ }
    }

    keep(data) {
      if (!data || !data.size || !this.rec) return;
      const rec = this.rec, n = this.n++;
      this.writes = this.writes.then(() => putChunk(rec, n, data)).catch(() => {
        if (!this.failed) this.on("warn", "This device is out of storage, so the recording is no longer being saved. Stop, and free up space.");
        this.failed = true;
      });
    }

    save() { const rec = this.rec; if (rec) this.writes = this.writes.then(() => Store.put("recs", rec)).catch(() => {}); }

    // The browser's own live transcript: rough, but instant.
    listen() {
      const sp = this.speech = new SpeechCtor();
      let quick = 0, last = Date.now();
      sp.continuous = sp.interimResults = true;
      sp.lang = "en-US";
      sp.onresult = (e) => {
        if (!this.rec) return;
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) this.rec.text = (this.rec.text + " " + r[0].transcript).trim();
          else interim += r[0].transcript;
        }
        this.on("text", { text: this.rec.text, interim });
      };
      sp.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") this.deaf(); };
      sp.onend = () => {   // browsers end it after silence or about a minute: start again, unless it dies at once every time
        if (!this.rec || this.speech !== sp) return;
        quick = Date.now() - last < 1000 ? quick + 1 : 0;
        last = Date.now();
        if (quick > 5) return this.deaf();
        try { sp.start(); } catch { this.deaf(); }
      };
      try { sp.start(); } catch { this.deaf(); }
    }

    deaf() {
      this.speech = null;
      if (this.media) this.on("warn", "The live transcript stopped. The audio is still recording, and Lemma will transcribe that.");
      else this.finish("Speech recognition stopped.");
    }

    stop() { return this.finish(""); }

    release() {
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      this.stream = this.media = null;
    }

    async finish(reason) {
      const rec = this.rec;
      if (!rec || this.ending) return;
      this.ending = true;
      clearInterval(this.clock);
      document.removeEventListener("visibilitychange", this.awake);
      if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; }
      const sp = this.speech;
      this.speech = null;
      if (sp) try { sp.stop(); } catch { /* already stopped */ }
      const media = this.media;
      if (sp && !media) await new Promise((resolve) => setTimeout(resolve, 600));   // the last words arrive just after stop()
      if (media && media.state !== "inactive") {
        await new Promise((resolve) => { media.onstop = resolve; media.stop(); setTimeout(resolve, 3000); });   // the last chunk arrives before onstop
      }
      this.release();
      rec.seconds = Math.floor((Date.now() - this.t0) / 1000);
      this.save();
      await this.writes;
      this.rec = null;
      this.ending = false;
      this.on("end", { rec, reason });
    }
  }

  window.LemmaDevice = { Store, Recorder };
})();
