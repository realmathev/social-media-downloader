const $ = (id) => document.getElementById(id);
let latest = null;
let folder = null; // the extension's own folder, once the user has pointed at it

$("mine").textContent = VERSION;

function show(status, button, hint = "") {
  $("status").textContent = status;
  $("go").textContent = button || "Proszę czekać…";
  $("go").disabled = !button;
  $("hint").textContent = hint;
}

// --- Remembering the folder between updates ----------------------------------

function store(mode, action) {
  return new Promise((done, fail) => {
    const open = indexedDB.open("updater", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      try {
        const req = action(open.result.transaction("handles", mode).objectStore("handles"));
        req.onsuccess = () => done(req.result);
        req.onerror = () => fail(req.error);
      } catch (err) { fail(err); }
    };
  });
}
const loadFolder = () => store("readonly", (s) => s.get("folder")).catch(() => null);
const saveFolder = async (dir) => { try { await store("readwrite", (s) => s.put(dir, "folder")); } catch { /* ask again next time */ } };

// --- Files -------------------------------------------------------------------

async function write(dir, name, data) {
  const file = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await file.write(data);
  await file.close();
}

// Is this the very folder Chrome runs the extension from, not just a copy?
async function isOwnFolder(dir) {
  try { await dir.getFileHandle("manifest.json"); } catch { return false; }
  const name = "test-aktualizacji.txt";
  const secret = crypto.randomUUID();
  try {
    await write(dir, name, secret);
    const res = await fetch(chrome.runtime.getURL(name), { cache: "no-store" }).catch(() => null);
    return !!res?.ok && (await res.text()) === secret;
  } finally {
    await dir.removeEntry(name).catch(() => {});
  }
}

async function chooseFolder() {
  if (folder && (await folder.requestPermission({ mode: "readwrite" })) === "granted" && (await isOwnFolder(folder))) return;
  folder = null;
  let dir = await showDirectoryPicker({ id: "rozszerzenie", mode: "readwrite" });
  if (!(await isOwnFolder(dir))) {
    dir = await dir.getDirectoryHandle("rozszerzenie").catch(() => null); // the outer folder was chosen
    if (!dir || !(await isOwnFolder(dir))) throw new Error("To nie jest folder, z którego działa to rozszerzenie. Wskaż folder „rozszerzenie”, który dodano do Chrome.");
  }
  folder = dir;
  await saveFolder(dir);
}

// Files come from the version's tag, so they always belong together.
async function download(version) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/contents/rozszerzenie?ref=v${version}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`GitHub nie odpowiada poprawnie (${res.status}). Spróbuj później.`);
  const list = (await res.json()).filter((f) => f.type === "file");
  const files = await Promise.all(list.map(async (f) => {
    const r = await fetch(`https://raw.githubusercontent.com/${REPO}/v${version}/rozszerzenie/${encodeURIComponent(f.name)}`);
    const data = r.ok ? await r.arrayBuffer() : null;
    if (!data || data.byteLength !== f.size) throw new Error(`Nie udało się pobrać pliku ${f.name}. Nic nie zostało zmienione.`);
    return { name: f.name, data };
  }));
  const manifest = files.find((f) => f.name === "manifest.json");
  if (!manifest || JSON.parse(new TextDecoder().decode(manifest.data)).version !== version) throw new Error("Pobrane wydanie jest niekompletne. Nic nie zostało zmienione.");
  // The manifest goes last: its new version means everything else is in place.
  return [...files.filter((f) => f !== manifest), manifest];
}

// --- Button ------------------------------------------------------------------

async function check() {
  show("Sprawdzam aktualizacje…");
  latest = await latestVersion().catch(() => null);
  if (!latest) return show("Nie udało się sprawdzić aktualizacji.", "Spróbuj ponownie", "Sprawdź połączenie z internetem.");
  if (!isNewer(latest, VERSION)) {
    latest = null;
    return show("Masz najnowszą wersję.", "Sprawdź ponownie");
  }
  show(`Dostępna jest wersja ${latest}.`, `Aktualizuj do ${latest}`, folder
    ? "Chrome może poprosić o zgodę na zapis plików."
    : "Za pierwszym razem Chrome poprosi o wskazanie folderu „rozszerzenie” i zgodę na zapis plików.");
}

async function update() {
  try {
    show("Czekam na wybór folderu i zgodę…");
    await chooseFolder();
    show(`Pobieram wersję ${latest}…`);
    const files = await download(latest);
    show("Zapisuję pliki…");
    for (const f of files) await write(folder, f.name, f.data);
    show("Gotowe. Uruchamiam nową wersję…");
    setTimeout(() => chrome.runtime.reload(), 800); // also closes this page
  } catch (err) {
    const cancelled = err.name === "AbortError" || err.name === "NotAllowedError";
    show(cancelled ? "Aktualizacja przerwana." : "Aktualizacja się nie udała.", "Spróbuj ponownie",
      cancelled ? "Bez wskazania folderu i zgody na zapis nie można podmienić plików." : err.message);
  }
}

$("go").addEventListener("click", () => (latest ? update() : check()));
loadFolder().then((dir) => { folder = dir || null; return check(); });
