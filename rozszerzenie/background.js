const PAGES = chrome.runtime.getManifest().content_scripts[0].matches;

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const common = { contexts: ["all"], documentUrlPatterns: PAGES };
  chrome.contextMenus.create({ ...common, id: "all", title: "Download photos/videos" });
  // Only shown on posts with several items; with one visible item Chrome skips the submenu.
  chrome.contextMenus.create({ ...common, id: "slide", title: "Download only this one", visible: false });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "carousel") chrome.contextMenus.update("slide", { visible: msg.value });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const send = (msg) => chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 });
  let result;
  try {
    result = await send({ type: "resolve", slideOnly: info.menuItemId === "slide" });
  } catch {
    // Tab was open before the extension was installed or reloaded.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => alert("Social Media Downloader: refresh this page once, then try again."),
    });
    return;
  }
  if (!result?.files) return; // the page already showed the error

  const outcomes = await Promise.allSettled(
    result.files.map((f) =>
      chrome.downloads.download({ url: f.url, filename: f.filename, conflictAction: "uniquify" })
    )
  );
  const failed = outcomes.filter((o) => o.status === "rejected");
  failed.forEach((o) => console.error(o.reason));
  const total = outcomes.length + result.saved;
  const text = failed.length
    ? `${failed.length} of ${total} downloads could not start`
    : `Downloading ${total} file${total > 1 ? "s" : ""}` + (result.note ? ` (${result.note})` : "");
  await send({ type: "toast", text, error: failed.length > 0 }).catch(() => {});
});

// --- Updates ----------------------------------------------------------------
// "homepage_url" in the manifest is the GitHub repository. Only the version number
// is read from it; new code arrives solely when the user runs AKTUALIZUJ.bat.
const REPO = chrome.runtime.getManifest().homepage_url;
const VERSION = chrome.runtime.getManifest().version;

function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

const versionAt = async (url) => {
  const res = await fetch(url, { cache: "no-store" });
  return res.ok ? (await res.json()).version : null;
};

// Tell the user about a new release.
async function checkOnline() {
  if (!REPO) return;
  const latest = await versionAt(`${REPO.replace("https://github.com/", "https://raw.githubusercontent.com/")}/main/rozszerzenie/manifest.json`);
  if (!latest || !isNewer(latest, VERSION)) return;
  chrome.notifications.create("update", {
    type: "basic",
    iconUrl: "icon.png",
    title: `Social Media Downloader: nowa wersja ${latest}`,
    message: "Uruchom plik AKTUALIZUJ.bat w folderze rozszerzenia albo kliknij tutaj, aby pobrać paczkę.",
  });
}

// Files on disk were replaced: restart with the new ones.
async function checkDisk() {
  const onDisk = await versionAt(chrome.runtime.getURL("manifest.json"));
  if (onDisk && onDisk !== VERSION) chrome.runtime.reload();
}

chrome.notifications.onClicked.addListener((id) => {
  if (id === "update") chrome.tabs.create({ url: `${REPO}/releases/latest` });
  chrome.notifications.clear(id);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  (alarm.name === "online" ? checkOnline() : checkDisk()).catch(() => {}); // offline: try next time
});
chrome.alarms.get("online").then((a) => a || chrome.alarms.create("online", { delayInMinutes: 1, periodInMinutes: 1440 }));
chrome.alarms.get("disk").then((a) => a || chrome.alarms.create("disk", { periodInMinutes: 1 }));
