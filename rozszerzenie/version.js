// Shared by background.js and update.js. "homepage_url" is the GitHub repository.
const REPO = chrome.runtime.getManifest().homepage_url.replace("https://github.com/", "");
const VERSION = chrome.runtime.getManifest().version;

function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

async function versionAt(url) {
  const res = await fetch(url, { cache: "no-store" });
  return res.ok ? (await res.json()).version : null;
}

const latestVersion = () => versionAt(`https://raw.githubusercontent.com/${REPO}/main/rozszerzenie/manifest.json`);
