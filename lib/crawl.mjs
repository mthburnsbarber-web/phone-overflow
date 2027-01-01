// Polite reading of one site: robots.txt first, one request at a time with a pause in between, and a User-Agent that
// names the tool. Requests stay on the site they were started on (example.com and www.example.com count as one site).
import { gunzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';

const MB = 1024 * 1024;
const PAGE_LIMIT = 5 * MB;
const SITEMAP_LIMIT = 50 * MB; // the sitemap protocol's own limit

/** Something the person running the tool has to fix: a wrong address, no sitemap, a bad option. */
export class InputError extends Error {}

/** Turns "example.com" or a full address into a URL. */
export function toUrl(text) {
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new InputError(`not an address: ${text}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new InputError(`only http and https addresses work: ${text}`);
  url.hash = '';
  return url;
}

export const siteOf = (url) => new URL(url).host.replace(/^www\./, '');

const normalPath = (path) =>
  path.replace(/[^\x00-\x7f]+/g, encodeURIComponent).replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase());

function patternMatches(pattern, path) {
  const toEnd = pattern.endsWith('$');
  const parts = (toEnd ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  if (parts.length === 1) return !toEnd || at === path.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = parts.at(-1);
  return toEnd ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
}

/** Reads robots.txt the way RFC 9309 describes: our own group if there is one, else "*"; the longest rule wins. */
export function parseRobots(text, agent) {
  const groups = [];
  const sitemaps = [];
  let group = null;
  let rulesSeen = false;
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '');
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'sitemap') {
      sitemaps.push(value);
    } else if (key === 'user-agent') {
      if (!group || rulesSeen) groups.push((group = { agents: [], rules: [], delay: 0 }));
      rulesSeen = false;
      group.agents.push(value === '*' ? '*' : (value.toLowerCase().match(/^[a-z0-9_-]+/)?.[0] ?? ''));
    } else if (group && (key === 'allow' || key === 'disallow')) {
      rulesSeen = true;
      if (value) group.rules.push({ allow: key === 'allow', pattern: normalPath(value) });
    } else if (group && key === 'crawl-delay') {
      rulesSeen = true;
      group.delay = Math.max(0, Number(value)) || 0;
    }
  }
  const own = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  return {
    sitemaps,
    delay: Math.max(0, ...chosen.map((g) => g.delay)),
    allows(url) {
      const { pathname, search } = new URL(url);
      if (pathname === '/robots.txt') return true;
      let best = { allow: true, length: -1 };
      for (const { allow, pattern } of rules) {
        if (!patternMatches(pattern, normalPath(pathname + search))) continue;
        if (pattern.length > best.length || (pattern.length === best.length && allow)) {
          best = { allow, length: pattern.length };
        }
      }
      return best.allow;
    },
  };
}

async function readBody(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error(`larger than ${Math.round(limit / MB)} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const decodeXml = (text) =>
  text
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec, hex, name) =>
      name
        ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()]
        : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
    )
    .trim();

/** The addresses in a sitemap, a sitemap index or a plain-text sitemap. Image and video addresses are left out. */
export function parseSitemap(text) {
  const xml = text.replace(/<!--[\s\S]*?-->/g, '');
  const root = xml.match(/<((?:[\w-]+:)?)(urlset|sitemapindex)\b/);
  if (root) {
    const loc = new RegExp(`<${root[1]}loc\\b[^>]*>([\\s\\S]*?)</${root[1]}loc\\s*>`, 'g');
    return { index: root[2] === 'sitemapindex', locs: [...xml.matchAll(loc)].map((m) => decodeXml(m[1])).filter(Boolean) };
  }
  const lines = xml.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length && lines.every((line) => /^https?:\/\/\S+$/.test(line))) return { index: false, locs: lines };
  return null;
}

export function createCrawler({ agent, version, home, delay = 200, timeout = 30_000 }) {
  const userAgent = `${agent}/${version} (+${home})`;
  const robotsByOrigin = new Map();
  let pause = delay;
  let lastRequest = 0;

  /** Runs one piece of work that reads the site, after the pause that is due. */
  async function turn(work) {
    const wait = lastRequest + pause - Date.now();
    if (wait > 0) await sleep(wait);
    try {
      return await work();
    } finally {
      lastRequest = Date.now();
    }
  }

  async function fetchOnce(url, limit) {
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
      });
      const location = response.headers.get('location');
      return {
        url,
        status: response.status,
        headers: response.headers,
        location: location && URL.canParse(location, url) ? new URL(location, url).href : null,
        body: await readBody(response, limit),
      };
    } catch (error) {
      const why = error.name === 'TimeoutError' ? `no answer within ${timeout / 1000} s` : (error.cause?.code ?? error.message);
      return { url, status: 0, error: why };
    }
  }

  async function request(url, limit, retried = false) {
    const result = await turn(() => fetchOnce(url, limit));
    // A server that asks us to slow down gets one wait and one more try.
    if ((result.status === 429 || result.status === 503) && !retried) {
      const seconds = Number(result.headers.get('retry-after')) || 5;
      if (seconds <= 60) {
        await sleep(seconds * 1000);
        return request(url, limit, true);
      }
    }
    return result;
  }

  async function robotsFor(url) {
    const { origin } = new URL(url);
    if (!robotsByOrigin.has(origin)) {
      let answer = await request(`${origin}/robots.txt`, MB);
      for (let hop = 0; hop < 5 && answer.status >= 300 && answer.status < 400 && answer.location; hop++) {
        answer = await request(answer.location, MB);
      }
      // No robots.txt means everything is allowed. A server that cannot answer means nothing is, until it can.
      const unreachable = !answer.status || answer.status === 429 || answer.status >= 500;
      const text = unreachable ? 'User-agent: *\nDisallow: /' : answer.status === 200 ? answer.body.toString('utf8') : '';
      const robots = { ...parseRobots(text, agent), unreachable };
      pause = Math.max(pause, robots.delay * 1000);
      robotsByOrigin.set(origin, robots);
    }
    return robotsByOrigin.get(origin);
  }

  /** Why robots.txt keeps us from this address, or null when it does not. */
  async function blocked(url) {
    const robots = await robotsFor(url);
    if (robots.unreachable) return 'robots.txt could not be read';
    return robots.allows(url) ? null : `robots.txt does not allow ${agent}`;
  }

  /** One page, without following redirects: { status, headers, location, body } or { status: 0, error }. */
  async function get(url, limit = PAGE_LIMIT) {
    const why = await blocked(url);
    return why ? { url, status: 0, blocked: true, error: why } : request(url, limit);
  }

  async function getSitemap(url, site) {
    let answer = await get(url, SITEMAP_LIMIT);
    for (let hop = 0; hop < 5 && answer.status >= 300 && answer.status < 400 && answer.location; hop++) {
      if (siteOf(answer.location) !== site) return { error: `redirects to another site (${answer.location})` };
      answer = await get(answer.location, SITEMAP_LIMIT);
    }
    if (answer.error) return { error: answer.error };
    if (answer.status !== 200) return { error: `answered ${answer.status}` };
    try {
      const packed = answer.body[0] === 0x1f && answer.body[1] === 0x8b;
      const text = (packed ? gunzipSync(answer.body, { maxOutputLength: SITEMAP_LIMIT }) : answer.body).toString('utf8');
      return parseSitemap(text) ?? { error: 'is not a sitemap' };
    } catch (error) {
      return { error: error.message };
    }
  }

  /**
   * Every page address of a site. Give it the site's address (the sitemap is found through robots.txt, then
   * /sitemap.xml) or the address of a sitemap or sitemap index.
   */
  async function sitemap(input) {
    const start = toUrl(input);
    const site = siteOf(start);
    const wholeSite = start.pathname === '/' && !start.search;
    const named = wholeSite ? (await robotsFor(start.href)).sitemaps.filter((s) => URL.canParse(s, start.href)) : [];
    const todo = wholeSite
      ? (named.length ? named : ['/sitemap.xml']).map((s) => new URL(s, start.href).href)
      : [start.href];
    const seen = new Set();
    const urls = new Set();
    const notRead = [];
    while (todo.length) {
      const next = todo.shift();
      if (seen.has(next)) continue;
      seen.add(next);
      if (siteOf(next) !== site) {
        notRead.push({ url: next, reason: 'sitemap on another site' });
        continue;
      }
      const found = await getSitemap(next, site);
      if (found.error) {
        notRead.push({ url: next, reason: `sitemap ${found.error}` });
        continue;
      }
      for (const loc of found.locs) {
        if (!URL.canParse(loc) || !/^https?:/i.test(loc)) notRead.push({ url: loc, reason: 'not a full address' });
        else if (found.index) todo.push(toUrl(loc).href);
        else if (siteOf(loc) !== site) notRead.push({ url: loc, reason: 'on another site' });
        else urls.add(toUrl(loc).href);
      }
    }
    if (!urls.size) {
      const why = notRead.slice(0, 3).map((n) => `\n  ${n.url}: ${n.reason}`).join('');
      throw new InputError(`no page addresses found for ${start.href}${why}`);
    }
    return { site, sitemaps: [...seen], urls: [...urls], notRead };
  }

  return { userAgent, get, blocked, turn, sitemap };
}
