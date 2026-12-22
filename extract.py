"""Turn an uploaded file into plain text for Lemma.

PDF, Word (.docx) and slides (.pptx) become text; audio becomes a transcript.
The text carries markers the notes can cite: "Page 3:", "Slide 3:", and "[12:30]" in transcripts.
Standard library only, except two optional tools that the GitHub Action installs:
  - pdftotext (poppler-utils) for PDFs
  - faster-whisper for audio (model: LEMMA_WHISPER_MODEL, default base.en)
Every problem is raised as ValueError with a message fit to show the user.
"""
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

AUDIO_EXTS = ("mp3", "m4a", "wav", "webm")   # m4a: iPhone Voice Memos; webm and m4a: Lemma's own recorder
SOURCE_EXTS = ("pdf", "docx", "pptx") + AUDIO_EXTS
MAX_FILE_BYTES = 45 * 1024 * 1024
MAX_AUDIO_BYTES = 210 * 1024 * 1024
MAX_XML_BYTES = 50 * 1024 * 1024     # one unpacked XML part
MAX_ZIP_BYTES = 300 * 1024 * 1024    # all parts together (zip-bomb guard)
DOC_EXTS = ("pdf", "docx", "pptx")   # these are also read as page images
MAX_PAGES = 80
MAX_IMAGE_BYTES = 20 * 1024 * 1024   # all page images together; the API request limit is 32 MB

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def _open_zip(path):
    try:
        z = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError):
        raise ValueError("the file is not a valid Office document")
    if sum(i.file_size for i in z.infolist()) > MAX_ZIP_BYTES:
        raise ValueError("the document unpacks to too much data")
    return z


def _xml(z, name):
    try:
        info = z.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MAX_XML_BYTES:
        raise ValueError("part of the document is too large")
    try:
        return ET.fromstring(z.read(info))
    except ET.ParseError:
        raise ValueError("the document's XML is damaged")


def _run_text(el, text_tags, break_tags):
    """Concatenate text under el, in order: text_tags give text, break_tags give a newline or tab."""
    out = []
    for n in el.iter():
        if n.tag in text_tags:
            out.append(n.text or "")
        elif n.tag in break_tags:
            out.append(break_tags[n.tag])
    return "".join(out)


def docx_text(path):
    z = _open_zip(path)
    root = _xml(z, "word/document.xml")
    if root is None:
        raise ValueError("this is not a Word document (word/document.xml is missing)")
    text_tags = {W + "t", M + "t"}
    breaks = {W + "tab": "\t", W + "br": "\n", W + "cr": "\n"}
    paras = [_run_text(p, text_tags, breaks).strip() for p in root.iter(W + "p")]
    return "\n".join(p for p in paras if p)


def _paragraphs(el):
    out = []
    for p in el.iter(A + "p"):
        t = _run_text(p, {A + "t"}, {A + "br": "\n"}).strip()
        if t:
            out.append(t)
    return out


def _notes_for(z, slide_name):
    rels = _xml(z, "ppt/slides/_rels/%s.rels" % Path(slide_name).name)
    if rels is None:
        return []
    for r in rels.iter(R + "Relationship"):
        target = r.get("Target") or ""
        if r.get("Type", "").endswith("/notesSlide"):
            notes = _xml(z, "ppt/notesSlides/" + Path(target).name)
            if notes is None:
                return []
            out = []
            for sp in notes.iter(P + "sp"):   # speaker notes live in the "body" placeholder
                ph = sp.find("./%snvSpPr/%snvPr/%sph" % (P, P, P))
                if ph is not None and ph.get("type") == "body":
                    out.extend(_paragraphs(sp))
            return out
    return []


def pptx_text(path):
    z = _open_zip(path)
    slides = sorted((n for n in z.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                    key=lambda n: int(re.search(r"(\d+)\.xml$", n).group(1)))
    if not slides:
        raise ValueError("this is not a slideshow (no slides found)")
    parts = []
    for i, name in enumerate(slides, 1):
        root = _xml(z, name)
        lines = _paragraphs(root) if root is not None else []
        notes = _notes_for(z, name)
        block = ["Slide %d:" % i] + lines
        if notes:
            block += ["Speaker notes:"] + notes
        if len(block) > 1:
            parts.append("\n".join(block))
    return "\n\n".join(parts)


def pdf_text(path):
    exe = shutil.which("pdftotext")
    if not exe:
        raise ValueError("pdftotext is not installed on this machine (install poppler-utils)")
    try:
        proc = subprocess.run([exe, "-enc", "UTF-8", "-q", str(path), "-"], capture_output=True, timeout=180)
    except subprocess.TimeoutExpired:
        raise ValueError("reading the PDF took too long")
    if proc.returncode != 0:
        raise ValueError("couldn't read the PDF (damaged or password-protected)")
    return mark_pages(proc.stdout.decode("utf-8", "replace").split("\f"))


def mark_pages(pages):
    return "\n\n".join("Page %d:\n%s" % (i, t.strip()) for i, t in enumerate(pages, 1) if t.strip())


def _clock(seconds):
    m, s = divmod(int(seconds), 60)
    return "%d:%02d:%02d" % (m // 60, m % 60, s) if m >= 60 else "%d:%02d" % (m, s)


def timed_text(segments, every=30):
    """[(start in seconds, text)] -> lines of about `every` seconds, each starting with its time."""
    lines, start, words = [], 0, []
    for at, text in segments:
        if words and at - start >= every:
            lines.append("[%s] %s" % (_clock(start), " ".join(words)))
            words = []
        if not words:
            start = at
        if text.strip():
            words.append(text.strip())
    if words:
        lines.append("[%s] %s" % (_clock(start), " ".join(words)))
    return "\n".join(lines)


def audio_text(path):
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise ValueError("audio transcription isn't installed here (pip install faster-whisper)")
    model = WhisperModel(os.environ.get("LEMMA_WHISPER_MODEL", "base.en"), device="cpu", compute_type="int8")
    try:
        segments, _info = model.transcribe(str(path), language="en", vad_filter=True)
        return timed_text((seg.start, seg.text) for seg in segments)
    except Exception as e:
        raise ValueError("couldn't transcribe the audio: %s" % str(e)[:150])


def _tidy(text):
    text = re.sub(r"[ \t]+\n", "\n", text.replace("\r\n", "\n"))
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _run_tool(args, what, timeout):
    # These tools parse an uploaded file, so they don't get any credentials from the environment.
    env = {k: v for k, v in os.environ.items() if not re.search("TOKEN|KEY|SECRET", k)}
    try:
        proc = subprocess.run(args, capture_output=True, timeout=timeout, env=env)
    except subprocess.TimeoutExpired:
        raise ValueError("%s took too long" % what)
    if proc.returncode != 0:
        raise ValueError("%s failed (damaged or password-protected file?)" % what)


def page_images(path, ext):
    """The pages of a PDF, Word file or slideshow as JPEG bytes, so code, formulas and figures can be read."""
    ppm = shutil.which("pdftoppm")
    if not ppm:
        raise ValueError("pdftoppm is not installed on this machine (install poppler-utils)")
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        pdf = Path(path).resolve()
        if ext != "pdf":
            office = shutil.which("soffice") or shutil.which("libreoffice")
            if not office:
                raise ValueError("LibreOffice is not installed on this machine, so the slides can't be drawn")
            doc = tmp / ("doc." + ext)
            shutil.copyfile(str(path), str(doc))
            _run_tool([office, "--headless", "-env:UserInstallation=" + (tmp / "profile").as_uri(),
                       "--convert-to", "pdf", "--outdir", str(tmp), str(doc)], "converting the document", 300)
            pdf = tmp / "doc.pdf"
            if not pdf.is_file():
                raise ValueError("converting the document failed")
        _run_tool([ppm, "-jpeg", "-jpegopt", "quality=80", "-scale-to", "1100", "-l", str(MAX_PAGES),
                   str(pdf), str(tmp / "page")], "drawing the pages", 240)
        images, total = [], 0
        for f in sorted(tmp.glob("page*.jpg"), key=lambda p: int(re.search(r"(\d+)\.jpg$", p.name).group(1))):
            data = f.read_bytes()
            total += len(data)
            if total > MAX_IMAGE_BYTES:
                break
            images.append(data)
    if not images:
        raise ValueError("the document has no pages to read")
    return images


def extract_text(path, ext, audio_fn=None, allow_empty=False):
    """Plain text of the file at path. ext is one of SOURCE_EXTS. audio_fn replaces the real transcriber (tests)."""
    path = Path(path)
    if ext not in SOURCE_EXTS:
        raise ValueError("unsupported file type: %s" % ext)
    limit = MAX_AUDIO_BYTES if ext in AUDIO_EXTS else MAX_FILE_BYTES
    if path.stat().st_size > limit:
        raise ValueError("the file is larger than %d MB" % (limit // 1024 // 1024))
    if ext == "docx":
        text = docx_text(path)
    elif ext == "pptx":
        text = pptx_text(path)
    elif ext == "pdf":
        text = pdf_text(path)
    else:
        text = (audio_fn or audio_text)(path)
    text = _tidy(text)
    if not text and not allow_empty:
        if ext == "pdf":
            raise ValueError("the PDF has no selectable text (a scan?). no page images were available")
        if ext in AUDIO_EXTS:
            raise ValueError("no speech was found in the audio")
        raise ValueError("no text was found in the file")
    return text
