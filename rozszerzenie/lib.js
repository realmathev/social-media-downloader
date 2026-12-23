// Pure helpers, no DOM or network, so they can be tested in Node.
//
// Every site module turns its own data into one common shape:
//   post  = { user, id, time, slides: [slide], note? }
//   slide = { url, video, keys, ext?, viaPage? }
// "keys" are image file names used to recognise which slide was clicked.
const SMD = (() => {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

  // Instagram's shortcode is the numeric media ID in base64.
  function shortcodeToId(code) {
    const core = code.length > 28 ? code.slice(0, -28) : code; // private posts carry a 28-char suffix
    let id = 0n;
    for (const c of core) id = id * 64n + BigInt(ALPHABET.indexOf(c));
    return id.toString();
  }

  // File name without extension or "@format" suffix: the same picture has the
  // same key at every size.
  const fileKey = (url) => {
    try { return new URL(url).pathname.split("/").pop().replace(/[.@].*$/, ""); } catch { return ""; }
  };

  const area = (v) => (v.width || 0) * (v.height || 0);
  const largest = (list) => list.reduce((a, b) => (area(b) > area(a) ? b : a));

  function extension(slide) {
    if (slide.ext) return slide.ext;
    if (slide.video) return "mp4";
    const u = new URL(slide.url);
    // Meta's CDN converts formats on request, so "stp" beats the path's extension.
    const converted = (u.searchParams.get("stp") || "").match(/dst-(jpg|webp|png)/)?.[1] || u.searchParams.get("format");
    const ext = (converted || u.pathname.match(/\.(jpe?g|webp|png|gifv?|heic|avif)$/i)?.[1] || "jpg").toLowerCase();
    return /^(jpe?g|webp|png|gif|heic|avif)$/.test(ext) ? ext : "jpg";
  }

  const matchByFile = (slides, keys) => slides.findIndex((s) => s.keys.some((k) => k && keys.includes(k)));

  function toFiles(post, siteName, index = null) {
    const d = new Date(Number(post.time) * 1000);
    const date = Number(post.time) > 0 && [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    const user = String(post.user || "").replace(/^\.+/, "").slice(0, 60);
    const base = [user, date, post.id].filter(Boolean).join("_").replace(/[^\w.-]/g, "_");
    return post.slides
      .map((s, i) => {
        if (!/^https:/.test(s.url || "") || (index !== null && i !== index)) return null;
        const n = post.slides.length > 1 ? `_${String(i + 1).padStart(2, "0")}` : "";
        return { url: s.url, viaPage: !!s.viaPage, filename: `${siteName}_${base}${n}.${extension(s)}` };
      })
      .filter(Boolean);
  }

  // First object anywhere inside parsed JSON that passes the test.
  function findNode(node, test) {
    if (!node || typeof node !== "object") return null;
    if (!Array.isArray(node) && test(node)) return node;
    for (const v of Object.values(node)) {
      const hit = findNode(v, test);
      if (hit) return hit;
    }
    return null;
  }

  // JSON, or several JSON documents on separate lines (Facebook).
  function parseLoose(text) {
    text = text.replace(/^for \(;;\);/, "");
    try { return [JSON.parse(text)]; } catch { /* try line by line */ }
    return text.split("\n").flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  }

  // --- Site data -> common shape ---------------------------------------------

  // Instagram and Threads
  function fromMeta(item, fallbackUser) {
    const slides = (item.carousel_media?.length ? item.carousel_media : [item]).map((m) => {
      const images = m.image_versions2?.candidates || [];
      const ratio = m.original_width / m.original_height;
      // Skip cropped variants when an uncropped one exists.
      const uncropped = images.filter((c) => Math.abs(c.width / c.height / ratio - 1) < 0.02);
      const video = m.video_versions?.length ? largest(m.video_versions).url : null;
      const image = images.length ? largest(uncropped.length ? uncropped : images).url : null;
      return { url: video || image, video: !!video, keys: images.map((c) => fileKey(c.url)) };
    });
    return { user: item.user?.username || fallbackUser, id: item.code || item.pk, time: item.taken_at, slides: slides.filter((s) => s.url) };
  }

  // X: "media" has the same shape in the site's own data and in the embed service.
  function fromTweet(media, { user, id, created }) {
    const slides = media.map((m) => {
      const keys = [fileKey(m.media_url_https)];
      const mp4 = (m.video_info?.variants || []).filter((v) => v.content_type === "video/mp4");
      if (mp4.length) return { url: mp4.reduce((a, b) => ((b.bitrate || 0) > (a.bitrate || 0) ? b : a)).url, video: true, keys };
      const [, base, ext] = m.media_url_https.match(/^(.*)\.(\w+)$/) || [];
      return { url: base ? `${base}?format=${ext}&name=orig` : m.media_url_https, video: false, keys };
    });
    return { user, id, time: Date.parse(created) / 1000, slides };
  }

  function fromTikTok(item) {
    const base = { user: item.author?.uniqueId || item.author, id: item.id, time: item.createTime };
    if (item.imagePost?.images?.length) {
      return { ...base, slides: item.imagePost.images.map((i) => ({ url: i.imageURL.urlList[0], video: false, keys: i.imageURL.urlList.map(fileKey) })) };
    }
    const versions = (item.video.bitrateInfo || [])
      .filter((b) => b.PlayAddr?.UrlList?.length && !/h266|vvc|bytevc2/i.test(b.CodecType || ""))
      .map((b) => ({ url: b.PlayAddr.UrlList[0], width: b.PlayAddr.Width, height: b.PlayAddr.Height, h264: /h264/i.test(b.CodecType || ""), bitrate: b.Bitrate || 0 }))
      // Resolution first, then H.264 because it plays everywhere, then bitrate.
      .sort((a, b) => area(b) - area(a) || b.h264 - a.h264 || b.bitrate - a.bitrate);
    const url = versions[0]?.url || item.video.playAddr || item.video.downloadAddr;
    return { ...base, slides: url ? [{ url, video: true, keys: [], viaPage: true }] : [] };
  }

  // Facebook nests the file links at varying depth below the object with the ID.
  function fromFacebook(data, id) {
    let photo = null;
    const walk = (n, inside) => {
      if (!n || typeof n !== "object") return null;
      inside = inside || n.id === id || n.video_id === id || n.videoId === id;
      if (inside) {
        const progressive = n.progressive_urls?.filter((p) => p.progressive_url) || [];
        const url =
          n.browser_native_hd_url || n.playable_url_quality_hd ||
          (progressive.find((p) => p.metadata?.quality === "HD") || progressive[0])?.progressive_url ||
          n.browser_native_sd_url || n.playable_url;
        if (url) return url;
        if (n.id === id) {
          for (const img of [n.viewer_image, n.image, n.photo_image]) {
            if (img?.uri && (!photo || area(img) > area(photo))) photo = img;
          }
        }
      }
      for (const v of Object.values(n)) {
        const hit = walk(v, inside);
        if (hit) return hit;
      }
      return null;
    };
    const video = walk(data, false);
    if (video) return { url: video, video: true, keys: [] };
    return photo ? { url: photo.uri, video: false, keys: [fileKey(photo.uri)], width: photo.width, height: photo.height } : null;
  }

  function fromReddit(d) {
    d = d.crosspost_parent_list?.[0] || d;
    const base = { user: d.author, id: d.id, time: d.created_utc };
    if (d.gallery_data?.items) {
      const slides = d.gallery_data.items.map(({ media_id }) => {
        const m = d.media_metadata?.[media_id];
        if (!m?.s) return null;
        if (m.s.mp4 && !m.s.gif) return { url: m.s.mp4, video: true, keys: [media_id] };
        const ext = m.m?.split("/")[1]?.replace("jpeg", "jpg") || "jpg";
        return { url: `https://i.redd.it/${media_id}.${ext}`, video: false, keys: [media_id] };
      });
      return { ...base, slides: slides.filter(Boolean) };
    }
    const v = (d.secure_media || d.media)?.reddit_video;
    if (v) return { ...base, silent: v.has_audio !== false, slides: [{ url: v.fallback_url, video: true, keys: [] }] };
    const direct = /^https:\/\/i\.redd\.it\//.test(d.url || "") ? d.url : d.preview?.images?.[0]?.source?.url;
    return { ...base, slides: direct ? [{ url: direct, video: false, keys: [fileKey(direct)] }] : [] };
  }

  function fromPinterest(pin) {
    const media = (o) => {
      const mp4 = Object.values(o.videos?.video_list || o.video?.video_list || {}).filter((v) => /\.mp4/.test(v.url));
      if (mp4.length) return { url: largest(mp4).url, video: true, keys: [] };
      const image = (o.images || o.image?.images)?.orig || (o.images || o.image?.images)?.originals;
      return image?.url ? { url: image.url, video: false, keys: [fileKey(image.url)] } : null;
    };
    const blocks = (pin.story_pin_data?.pages || []).flatMap((p) => p.blocks || []).map(media).filter(Boolean);
    const slots = (pin.carousel_data?.carousel_slots || []).map(media).filter(Boolean);
    const own = media(pin);
    const slides = own?.video ? [own] : slots.length ? slots : blocks.length ? blocks : own ? [own] : [];
    return { user: pin.pinner?.username, id: pin.id, time: Date.parse(pin.created_at) / 1000, slides };
  }

  const xOriginal = (url) => {
    const u = new URL(url);
    if (u.hostname !== "pbs.twimg.com" || !u.searchParams.has("name")) return url;
    u.searchParams.set("name", "orig");
    return u.href;
  };

  const pinterestOriginal = (url) => url.replace(/(\/\/i\.pinimg\.com\/)\d+x\d*(_RS)?\//, "$1originals/");

  // Bluesky: links to the untouched uploads on the author's own server.
  function fromBluesky(post, server) {
    let e = post.record?.embed || {};
    if (e.media) e = e.media; // quote post with media
    const blob = (b, video) => ({
      url: `${server}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(post.author.did)}&cid=${b.ref.$link}`,
      video,
      ext: { "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" }[b.mimeType] || (video ? "mp4" : "jpg"),
      keys: [b.ref.$link],
    });
    const slides = e.video ? [blob(e.video, true)] : (e.images || []).map((i) => blob(i.image, false));
    return { user: post.author.handle, id: post.uri.split("/").pop(), time: Date.parse(post.record?.createdAt) / 1000, slides };
  }

  function bestSrc(src, srcset) {
    const options = [...(srcset || "").matchAll(/(\S+)\s+([\d.]+)[wx](?:,|$)/g)].map((m) => [m[1], parseFloat(m[2])]);
    return options.length ? options.reduce((a, b) => (b[1] > a[1] ? b : a))[0] : src;
  }

  return {
    shortcodeToId, fileKey, matchByFile, toFiles, findNode, parseLoose, bestSrc, pinterestOriginal, xOriginal, area,
    fromMeta, fromTweet, fromTikTok, fromFacebook, fromReddit, fromPinterest, fromBluesky,
  };
})();
if (typeof module !== "undefined") module.exports = SMD;
