importScripts("version.js");

const PAGES = chrome.runtime.getManifest().content_scripts[0].matches;

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const common = { contexts: ["page", "frame", "selection", "link", "editable", "image", "video", "audio"], documentUrlPatterns: PAGES };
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
// Only the version number is checked in the background. New files are installed
// when the user presses the button on update.html or runs AKTUALIZUJ.bat.

const openUpdatePage = () => chrome.tabs.create({ url: "update.html" });

async function checkOnline() {
  const latest = await latestVersion();
  const available = !!latest && isNewer(latest, VERSION);
  chrome.action.setBadgeText({ text: available ? "1" : "" });
  if (!available) return;
  chrome.notifications.create("update", {
    type: "basic",
    iconUrl: "icon.png",
    title: `Social Media Downloader: nowa wersja ${latest}`,
    message: "Kliknij tutaj, aby zaktualizować.",
  });
}

// Files on disk were replaced: restart with the new ones.
async function checkDisk() {
  const onDisk = await versionAt(chrome.runtime.getURL("manifest.json"));
  if (onDisk && onDisk !== VERSION) chrome.runtime.reload();
}

chrome.action.onClicked.addListener(openUpdatePage);
chrome.notifications.onClicked.addListener((id) => {
  if (id === "update") openUpdatePage();
  chrome.notifications.clear(id);
});
chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  if (reason !== "update" || previousVersion === VERSION) return;
  chrome.action.setBadgeText({ text: "" });
  chrome.notifications.create("done", {
    type: "basic",
    iconUrl: "icon.png",
    title: `Zaktualizowano do wersji ${VERSION}`,
    message: "Odśwież otwarte strony (F5), aby używać nowej wersji.",
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  (alarm.name === "online" ? checkOnline() : checkDisk()).catch(() => {}); // offline: try next time
});
chrome.alarms.get("online").then((a) => a || chrome.alarms.create("online", { delayInMinutes: 1, periodInMinutes: 1440 }));
chrome.alarms.get("disk").then((a) => a || chrome.alarms.create("disk", { periodInMinutes: 1 }));
