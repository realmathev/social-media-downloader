// Runs inside the page. Passes copies of the feed data the site itself loads to
// content.js, so posts can be looked up without extra requests. Nothing leaves the tab.
(() => {
  const MEDIA = /"(?:image_versions2|video_versions|extended_entities|playAddr|browser_native_[hs]d_url|progressive_url|viewer_image|video_list|orig)"/;
  const share = (text) => {
    if (typeof text === "string" && MEDIA.test(text)) window.postMessage({ smdData: text }, location.origin);
  };

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const promise = originalFetch.apply(this, args);
    promise.then((res) => {
      if (/json|javascript|text\/(plain|html)/.test(res.headers.get("content-type") || "")) return res.clone().text().then(share);
    }).catch(() => {});
    return promise;
  };

  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", () => {
      try {
        if (this.responseType === "" || this.responseType === "text") share(this.responseText);
        else if (this.responseType === "json") share(JSON.stringify(this.response));
      } catch { /* never disturb the page */ }
    });
    return originalSend.apply(this, args);
  };
})();
