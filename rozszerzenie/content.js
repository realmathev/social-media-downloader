(() => {
  const site = SITES.current;
  if (!site) return;
  let clicked = null;

  // --- What was right-clicked ------------------------------------------------

  const linkOf = (a) => { // also accepts `location`
    try {
      const url = new URL(a.href, location.href);
      const id = url.origin === location.origin ? site.linkId(url) : null;
      return id && { id, url: url.href };
    } catch { return null; } // SVG links have no plain href
  };
  const linksIn = (el) => {
    const byId = new Map();
    for (const a of el.querySelectorAll("a[href]")) {
      const link = linkOf(a);
      if (link && !byId.has(link.id)) byId.set(link.id, link);
    }
    return [...byId.values()];
  };

  function findPost(target) {
    // 1. A thumbnail in a grid is itself a link to the post.
    for (let a = target.closest("a[href]"); a; a = a.parentElement?.closest("a[href]")) {
      const link = linkOf(a);
      if (link) return link;
    }
    // 2. Markup that names the post.
    const domId = site.domId?.(target);
    if (domId) return { id: domId, url: location.href };
    // 3. A feed post: its timestamp links to it.
    const box = site.container && target.closest(site.container);
    if (box) {
      const stamp = box.querySelector("a[href] time")?.closest("a");
      const link = (stamp && linkOf(stamp)) || linksIn(box)[0];
      if (link) return link;
    }
    // 4. A post's own page or a dialog over the feed.
    const here = linkOf(location);
    if (here) return here;
    // 5. Nearest surrounding block that links to exactly one post.
    for (let el = target; el; el = el.parentElement) {
      const links = linksIn(el);
      if (links.length) return links.length === 1 ? links[0] : null;
    }
    return null;
  }

  // Pictures and videos at a point, including ones hidden under click-catching layers.
  function mediaAt(x, y) {
    const stack = document.elementsFromPoint(x, y);
    const covered = [...document.querySelectorAll("img, video")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 100 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
    return { stack, media: [...new Set([...stack.filter((el) => el.matches("img, video")), ...covered])] };
  }

  // Best file obtainable from the elements alone.
  function visibleSlide(media) {
    const ok = (u) => typeof u === "string" && u.startsWith("https:");
    const video = media.find((el) => el.tagName === "VIDEO" && el.offsetWidth >= 100);
    if (video) {
      let listed = [];
      try { // LinkedIn
        listed = JSON.parse(video.dataset.sources || "[]").sort((a, b) => (b["data-bitrate"] || 0) - (a["data-bitrate"] || 0)).map((s) => s.src);
      } catch { /* not a list */ }
      const url = [...listed, video.currentSrc, video.src, ...[...video.querySelectorAll("source")].map((s) => s.src)].find((u) => ok(u) && !/\.m3u8|\.mpd/.test(u));
      return url ? { url, video: true, keys: [] } : { streamed: true };
    }
    const img = media.find((el) => el.tagName === "IMG" && el.offsetWidth >= 100);
    const url = img && SMD.bestSrc(img.currentSrc || img.src, img.srcset);
    return ok(url) ? { url, video: false, keys: [] } : null;
  }

  function capture(e) {
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return false;
    const { stack, media } = mediaAt(e.clientX, e.clientY);
    const keys = media
      .flatMap((el) => [el.currentSrc, el.src, el.poster])
      .filter((s) => typeof s === "string" && s.startsWith("http"))
      .map(SMD.fileKey)
      .filter(Boolean);

    // Instagram's carousel slides are <li>s placed side by side with translateX.
    const slide = stack.map((el) => el.closest("li[style*='translateX']")).find(Boolean);
    let position = null;
    if (slide?.offsetWidth) {
      const x = parseFloat(slide.style.transform.match(/translateX\((-?[\d.]+)px/)?.[1]);
      if (x >= 0) position = Math.round(x / slide.offsetWidth);
    }
    const story = site.story?.(location) || null;
    // Overlays can sit outside the post, so also try from the picture itself.
    const post = story ? null : findPost(target) || (media[0] ? findPost(media[0]) : null);
    const onPostPage = post && post.id === linkOf(location)?.id;
    const urlIndex = onPostPage ? parseInt(new URLSearchParams(location.search).get("img_index"), 10) : NaN;
    if (position === null && urlIndex > 0) position = urlIndex - 1;

    // Taken now because stories and videos can advance while the menu is open.
    clicked = { story, post, keys, position, visible: visibleSlide(media) };

    const box = site.container && target.closest(site.container);
    const several = !!box && [...box.querySelectorAll("img, video")].filter((el) => el.offsetWidth >= 100).length > 1;
    return !!slide || urlIndex > 0 || several;
  }

  // The button press comes before the menu opens, leaving time to update it.
  window.addEventListener("pointerdown", (e) => {
    if (e.button !== 2) return;
    const value = capture(e);
    try { chrome.runtime.sendMessage({ type: "carousel", value }).catch(() => {}); } catch { /* extension was reloaded */ }
  }, true);
  window.addEventListener("contextmenu", (e) => {
    capture(e);
    e.stopImmediatePropagation(); // keep the page from suppressing the menu
  }, true);

  // --- Turning the click into files ------------------------------------------

  async function findMedia({ story, post, keys, visible }) {
    if (story) return site.getStory(story, { keys });
    let error = null;
    if (post) {
      try {
        const found = await site.get(post.id, { keys, url: post.url });
        if (found?.slides.length) return found;
      } catch (err) { error = err; }
      if (site.strict) throw error || new Error("This post has no downloadable media.");
    }
    if (site.strict) throw new Error("No post found here. Right-click directly on a photo or video.");
    if (visible?.url) {
      const better = !visible.video && site.upgrade?.(visible.url);
      if (better && (await loads(better))) visible = { ...visible, url: better };
      const id = (post?.id || SMD.fileKey(visible.url)).split("/").pop().slice(0, 60);
      return { user: null, id, time: null, slides: [visible], note: post ? "as shown on the page" : "" };
    }
    if (visible?.streamed) throw new Error("This video is streamed in pieces, so there is no file to download.");
    throw error || new Error("No photo or video found here. Right-click directly on one.");
  }

  // Some full-size addresses are guesses, so check them before use.
  const loads = (url) =>
    new Promise((done) => {
      const img = new Image();
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = url;
    });

  // For files that are only served to the site's own pages.
  async function saveFromPage(file) {
    const res = await fetch(file.url, { credentials: "include" });
    if (!res.ok) throw new Error(`${site.name} refused the download (${res.status}).`);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = file.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  async function resolve(slideOnly) {
    if (!clicked) throw new Error("Right-click directly on a photo or video.");
    const { keys, position } = clicked;
    const post = await findMedia(clicked);
    const { slides } = post;
    let index = null;
    let note = post.note || "";
    if (slideOnly && slides.length > 1) {
      index = SMD.matchByFile(slides, keys);
      if (index < 0) index = position !== null && position < slides.length ? position : null;
      if (index === null) note = "couldn't tell which one, so all of them";
    }
    const files = SMD.toFiles(post, site.name, index);
    if (!files.length) throw new Error("This post has no downloadable media.");
    const viaPage = files.filter((f) => f.viaPage);
    for (const f of viaPage) await saveFromPage(f);
    return { files: files.filter((f) => !f.viaPage), saved: viaPage.length, note };
  }

  // --- Messages from the menu ------------------------------------------------

  function toast(text, error = false) {
    document.getElementById("smd-toast")?.remove();
    const el = document.createElement("div");
    el.id = "smd-toast";
    el.setAttribute("role", "status");
    el.textContent = text;
    el.style.cssText = `position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;
      padding:12px 18px;border-radius:8px;font:14px system-ui,sans-serif;color:#fff;pointer-events:none;
      background:${error ? "#b3261e" : "#262626"};box-shadow:0 4px 16px rgba(0,0,0,.35)`;
    document.body.append(el);
    if (!/…$/.test(text)) setTimeout(() => el.remove(), error ? 6000 : 3000);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "toast") return void toast(msg.text, msg.error);
    if (msg.type !== "resolve") return;
    toast("Getting the best quality…");
    resolve(msg.slideOnly).then(reply, (err) => {
      toast(err.message, true);
      reply({ error: err.message });
    });
    return true; // reply arrives later
  });
})();
