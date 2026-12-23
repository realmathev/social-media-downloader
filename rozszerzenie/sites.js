// One module per site:
//   linkId(url)      ID of the post a URL points to, or null
//   container        CSS selector of one post in a feed
//   domId(target)    ID from page markup, for posts without a usable link
//   get(id, ctx)     fetch the post in the common shape (see lib.js), or null
// ctx = { keys, url, target } describes the click.
const SITES = (() => {
  const captured = []; // recent data the page loaded, delivered by hook.js
  window.addEventListener("message", (e) => {
    if (e.source !== window || typeof e.data?.smdData !== "string") return;
    captured.push(e.data.smdData);
    if (captured.length > 40) captured.shift();
  });

  const scriptsOf = (doc) => [...doc.querySelectorAll('script[type="application/json"], script[id^="__"]')].map((s) => s.textContent);

  // Search page data for a post; `pick` returns a result or null.
  function search(texts, id, pick) {
    for (const t of texts) {
      if (!t.includes(id)) continue;
      for (const data of SMD.parseLoose(t)) {
        const hit = pick(data);
        if (hit) return hit;
      }
    }
    return null;
  }

  async function fetchDoc(url) {
    const res = await fetch(url, { credentials: "include", headers: { Accept: "text/html" } });
    return new DOMParser().parseFromString(res.ok ? await res.text() : "", "text/html");
  }

  // Already loaded data first, then the post's own page.
  async function lookup(id, pick, pageUrl) {
    return (
      search([...captured].reverse(), id, pick) ||
      search(scriptsOf(document), id, pick) ||
      (pageUrl ? search(scriptsOf(await fetchDoc(pageUrl).catch(() => document)), id, pick) : null)
    );
  }

  const json = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`The site refused the request (${res.status}).`);
    return res.json();
  };
  const pathId = (re) => (url) => url.pathname.match(re)?.[1] || null;

  // --- Instagram -------------------------------------------------------------

  async function igApi(path) {
    const res = await fetch(`/api/v1/${path}`, {
      headers: { "X-IG-App-ID": "936619743392459", "X-Requested-With": "XMLHttpRequest" }, // public ID of the web app
      credentials: "include",
    });
    if (res.status === 429) throw new Error("Instagram is rate-limiting you. Wait a few minutes.");
    if (!res.ok || !res.headers.get("content-type")?.includes("json")) {
      throw new Error("Instagram refused the request. Make sure you are logged in.");
    }
    return res.json();
  }
  async function igMedia(id) {
    const item = (await igApi(`media/${id}/info/`)).items?.[0];
    if (!item) throw new Error("Instagram returned no media for this post.");
    return SMD.fromMeta(item);
  }
  const metaPick = (code) => (data) =>
    SMD.findNode(data, (n) => n.code === code && (n.image_versions2 || n.carousel_media));

  const instagram = {
    name: "Instagram",
    host: /(^|\.)instagram\.com$/,
    container: "article",
    strict: true, // never settle for the on-screen preview
    linkId: (url) => {
      const code = url.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/)?.[1];
      return code && code !== "audio" ? code : null;
    },
    // Stories are identified by the address bar alone.
    story: (url) => {
      let m = url.pathname.match(/^\/stories\/highlights\/(\d+)/);
      if (m) return { highlight: m[1] };
      m = url.pathname.match(/^\/stories\/([\w.]+)(?:\/(\d+))?/);
      return m ? { username: m[1], id: m[2] || null } : null;
    },
    async get(code) {
      try {
        return await igMedia(SMD.shortcodeToId(code));
      } catch (err) {
        const item = await lookup(code, metaPick(code));
        if (item) return SMD.fromMeta(item);
        throw err;
      }
    },
    async getStory(story, { keys }) {
      if (story.id) return igMedia(story.id);
      let reelId = `highlight:${story.highlight}`;
      if (!story.highlight) {
        const info = await igApi(`users/web_profile_info/?username=${encodeURIComponent(story.username)}`);
        reelId = info.data?.user?.id;
      }
      const data = await igApi(`feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`);
      const reel = data.reels?.[reelId] || data.reels_media?.[0];
      const posts = (reel?.items || []).map((i) => SMD.fromMeta(i, reel.user?.username));
      const post = posts.length === 1 ? posts[0] : posts.find((p) => SMD.matchByFile(p.slides, keys) >= 0);
      if (!post) throw new Error("Couldn't tell which story is showing. Pause it and right-click the middle.");
      return post;
    },
  };

  const threads = {
    name: "Threads",
    host: /(^|\.)threads\.(com|net)$/,
    container: "[data-pressable-container]",
    linkId: pathId(/^\/@[\w.]+\/post\/([\w-]+)/),
    async get(code, { url }) {
      const item = await lookup(code, metaPick(code), url);
      return item && SMD.fromMeta(item);
    },
  };

  // --- X ---------------------------------------------------------------------

  const x = {
    name: "X",
    host: /(^|\.)(x|twitter)\.com$/,
    container: 'article[data-testid="tweet"], article',
    linkId: pathId(/^\/\w+\/(?:web\/)?status\/(\d+)/),
    async get(id, { url, keys }) {
      const media = (n) => n.legacy?.extended_entities?.media;
      const post = (n) => {
        const u = n.core?.user_results?.result;
        const user = u?.core?.screen_name || u?.legacy?.screen_name || new URL(url).pathname.split("/")[1];
        return SMD.fromTweet(media(n), { user, id: n.rest_id, created: n.legacy.created_at });
      };
      const own = await lookup(id, (d) => SMD.findNode(d, (n) => n.rest_id === id && media(n)));
      if (own && (!keys.length || SMD.matchByFile(post(own).slides, keys) >= 0)) return post(own);
      // A quoted post's picture belongs to the quoted post, so also look by picture.
      for (const key of keys) {
        const hit = await lookup(key, (d) => SMD.findNode(d, (n) => media(n)?.some((m) => SMD.fileKey(m.media_url_https) === key)));
        if (hit) return post(hit);
      }
      return own ? post(own) : null;
    },
    upgrade: SMD.xOriginal,
  };

  // --- TikTok ----------------------------------------------------------------

  const tiktok = {
    name: "TikTok",
    host: /(^|\.)tiktok\.com$/,
    container: 'article, [data-e2e="recommend-list-item-container"]',
    linkId: pathId(/^\/@[^/]*\/(?:video|photo)\/(\d+)/),
    domId: (el) => {
      for (; el; el = el.parentElement) {
        const wrap = el.matches('[id^="xgwrapper"]') ? el : el.querySelector('[id^="xgwrapper"]');
        const id = wrap?.id.match(/(\d{15,})$/)?.[1];
        if (id) return id;
        if (el.matches("article")) return null;
      }
      return null;
    },
    async get(id, { url }) {
      const page = tiktok.linkId(new URL(url)) === id ? url : `https://www.tiktok.com/@_/video/${id}`;
      const item = await lookup(id, (d) => SMD.findNode(d, (n) => n.id === id && (n.video?.playAddr || n.video?.bitrateInfo || n.imagePost)), page);
      return item && SMD.fromTikTok(item);
    },
  };

  // --- Facebook --------------------------------------------------------------

  const facebook = {
    name: "Facebook",
    host: /(^|\.)facebook\.com$/,
    container: '[role="article"]',
    linkId: (url) =>
      url.pathname.match(/^\/reel\/(\d+)/)?.[1] ||
      url.pathname.match(/\/videos\/(?:[^/]+\/)?(\d+)/)?.[1] ||
      url.pathname.match(/\/photos\/(?:[^/]+\/)?(\d+)/)?.[1] ||
      (/^\/(watch|photo)/.test(url.pathname) ? url.searchParams.get("v") || url.searchParams.get("fbid") : null),
    domId: (el) => el.closest("[data-video-id]")?.dataset.videoId || null,
    async get(id, { url }) {
      const page = facebook.linkId(new URL(url)) === id ? url : `/watch/?v=${id}`;
      // Feeds list photos in several sizes, so compare them all; a video link is final.
      let photo = null;
      const pick = (d) => {
        const slide = SMD.fromFacebook(d, id);
        if (slide && !slide.video && (!photo || SMD.area(slide) > SMD.area(photo))) photo = slide;
        return slide?.video ? slide : null;
      };
      const slide = (await lookup(id, pick, page)) || photo;
      return slide && { user: null, id, time: null, slides: [slide] };
    },
  };

  // --- Reddit ----------------------------------------------------------------

  // The player lists ready-made files with sound; the API only has silent ones.
  function redditPlayer(root) {
    try {
      const data = JSON.parse(root?.querySelector("[packaged-media-json]")?.getAttribute("packaged-media-json"));
      const files = data.playbackMp4s.permutations.map((p) => p.source);
      return files.reduce((a, b) => (b.dimensions.height > a.dimensions.height ? b : a)).url;
    } catch { return null; }
  }

  const reddit = {
    name: "Reddit",
    host: /(^|\.)reddit\.com$/,
    container: "shreddit-post, .thing",
    linkId: pathId(/\/comments\/(\w+)/),
    domId: (el) => el.closest("shreddit-post")?.getAttribute("permalink")?.match(/\/comments\/(\w+)/)?.[1] || null,
    async get(id) {
      const listing = await json(`/comments/${id}.json?raw_json=1&limit=1`);
      const post = SMD.fromReddit(listing[0].data.children[0].data);
      if (post.silent) {
        const here = [...document.querySelectorAll("shreddit-post")].find((p) => p.id === `t3_${id}`);
        const url = redditPlayer(here) || redditPlayer(await fetchDoc(`/comments/${id}/`).catch(() => null));
        if (url) post.slides[0].url = url;
        else post.note = "video only, Reddit gave no version with sound";
      }
      return post;
    },
  };

  // --- Pinterest -------------------------------------------------------------

  const pinterest = {
    name: "Pinterest",
    host: /(^|\.)pinterest\.[a-z.]+$/,
    container: '[data-test-id="pin"]',
    linkId: pathId(/^\/pin\/(?:[^/]*--)?(\d+)/),
    async get(id) {
      const pin = await lookup(id, (d) => SMD.findNode(d, (n) => n.id === id && (n.images?.orig || n.videos)), `/pin/${id}/`);
      return pin && SMD.fromPinterest(pin);
    },
    upgrade: SMD.pinterestOriginal,
  };

  // --- Bluesky ---------------------------------------------------------------

  const bluesky = {
    name: "Bluesky",
    host: /^bsky\.app$/,
    container: '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]',
    linkId: (url) => {
      const m = url.pathname.match(/^\/profile\/([^/]+)\/post\/(\w+)/);
      return m ? `${m[1]}/${m[2]}` : null;
    },
    async get(id) {
      const api = "https://public.api.bsky.app/xrpc/";
      let [author, key] = id.split("/");
      author = decodeURIComponent(author);
      if (!author.startsWith("did:")) author = (await json(`${api}com.atproto.identity.resolveHandle?handle=${encodeURIComponent(author)}`)).did;
      const uri = `at://${author}/app.bsky.feed.post/${key}`;
      const post = (await json(`${api}app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`)).posts[0];
      if (!post) return null;
      const doc = await json(author.startsWith("did:web:") ? `https://${author.slice(8)}/.well-known/did.json` : `https://plc.directory/${author}`);
      const server = doc.service.find((s) => s.id.endsWith("#atproto_pds")).serviceEndpoint;
      return SMD.fromBluesky(post, server);
    },
  };

  // --- Others: whatever is under the cursor, at the largest size offered -----

  const generic = (name, host) => ({ name, host, linkId: () => null, get: async () => null });

  const all = [
    instagram, threads, x, tiktok, facebook, reddit, pinterest, bluesky,
    generic("Tumblr", /(^|\.)tumblr\.com$/),
    generic("LinkedIn", /(^|\.)linkedin\.com$/),
  ];
  return { current: all.find((s) => s.host.test(location.hostname)) };
})();
