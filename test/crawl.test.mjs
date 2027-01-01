// The polite part: robots.txt rules, sitemap formats, one request at a time, the pause and the User-Agent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { createCrawler, InputError, parseRobots, parseSitemap } from '../lib/crawl.mjs';

const allows = (text, path, agent = 'my-tool') => parseRobots(text, agent).allows(`https://example.com${path}`);

test('robots.txt: the longest rule wins, and Allow wins a tie', () => {
  const text = 'User-agent: *\nDisallow: /shop\nAllow: /shop/open\nDisallow: /a\nAllow: /a';
  assert.equal(allows(text, '/shop/cart'), false);
  assert.equal(allows(text, '/shop/open/1'), true);
  assert.equal(allows(text, '/a'), true);
  assert.equal(allows(text, '/robots.txt'), true);
});

test('robots.txt: "*" and "$" in a path', () => {
  const text = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?sort=\nDisallow: /end$';
  assert.equal(allows(text, '/files/a.pdf'), false);
  assert.equal(allows(text, '/files/a.pdf?x=1'), true);
  assert.equal(allows(text, '/list?sort=price'), false);
  assert.equal(allows(text, '/end'), false);
  assert.equal(allows(text, '/ending'), true);
});

test('robots.txt: a group for this tool replaces the "*" group, and an empty Disallow allows all', () => {
  const text = 'User-agent: *\nDisallow: /\n\nUser-agent: other\nUser-agent: My-Tool/1.0\nDisallow: /private\n';
  assert.equal(allows(text, '/page'), true);
  assert.equal(allows(text, '/private/x'), false);
  assert.equal(allows(text, '/page', 'someone-else'), false);
  assert.equal(allows('User-agent: *\nDisallow:', '/page'), true);
});

test('sitemaps: page addresses only, entities and CDATA decoded, plain text accepted', () => {
  const xml = `<?xml version="1.0"?><urlset xmlns="x" xmlns:image="y"><!-- <url><loc>https://example.com/old</loc></url> -->
    <url><loc> https://example.com/a?b=1&amp;c=2 </loc><image:image><image:loc>https://example.com/a.jpg</image:loc></image:image></url>
    <url><loc><![CDATA[https://example.com/b]]></loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml), { index: false, locs: ['https://example.com/a?b=1&c=2', 'https://example.com/b'] });
  assert.deepEqual(parseSitemap('https://example.com/a\nhttps://example.com/b\n').locs.length, 2);
  assert.equal(parseSitemap('<html><body>Hello</body></html>'), null);
});

// A server with a sitemap index, a packed sitemap, a slow-down answer and a robots.txt with a crawl delay.
let server, base, log, busy, robots;
before(async () => {
  server = http.createServer((request, response) => {
    log.push({ path: request.url, agent: request.headers['user-agent'], start: Date.now(), together: ++busy });
    const send = (status, body, headers = {}) => setTimeout(() => { busy--; response.writeHead(status, headers).end(body); }, 5);
    const urlset = (...paths) => `<urlset xmlns="x">${paths.map((p) => `<url><loc>${p.startsWith('http') ? p : base + p}</loc></url>`).join('')}</urlset>`;
    const visits = log.filter((l) => l.path === request.url).length;
    switch (request.url) {
      case '/robots.txt': return send(robots.status, robots.body);
      case '/sitemap.xml': return send(301, '', { location: '/index.xml' });
      case '/index.xml': return send(200, `<sitemapindex xmlns="x">${['/one.xml', '/two.xml.gz', '/gone.xml'].map((p) => `<sitemap><loc>${base}${p}</loc></sitemap>`).join('')}</sitemapindex>`);
      case '/one.xml': return send(200, urlset('/a', '/b', '/a#part', 'https://elsewhere.example/x'));
      case '/two.xml.gz': return send(200, gzipSync(urlset('/c')));
      case '/busy': return visits === 1 ? send(429, '', { 'retry-after': '1' }) : send(200, 'ok');
      case '/a': return send(200, 'a');
      default: return send(404, '');
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
const fresh = (body = '', status = 200) => { log = []; busy = 0; robots = { body, status }; };
const crawler = (delay = 0) => createCrawler({ agent: 'my-tool', version: '1.2.3', home: 'https://example.com/my-tool', delay });

test('a site address leads through redirects, an index and a packed sitemap to its pages', async () => {
  fresh('', 404);
  const found = await crawler().sitemap(base);
  assert.deepEqual(found.urls, ['/a', '/b', '/c'].map((p) => base + p));
  assert.deepEqual(found.notRead.map((n) => n.reason), ['on another site', 'sitemap answered 404']);
  assert.ok(log.every((l) => l.agent === 'my-tool/1.2.3 (+https://example.com/my-tool)'));
  assert.ok(log.every((l) => l.together === 1), 'never two requests at once');
});

test('an address that is not a sitemap is the caller\'s mistake', async () => {
  fresh();
  await assert.rejects(crawler().sitemap(`${base}/a`), InputError);
  await assert.rejects(crawler().sitemap('ftp://example.com/'), InputError);
});

test('a page robots.txt forbids is never requested', async () => {
  fresh('User-agent: my-tool\nDisallow: /a');
  const answer = await crawler().get(`${base}/a`);
  assert.equal(answer.blocked, true);
  assert.deepEqual(log.map((l) => l.path), ['/robots.txt']);
});

test('when robots.txt answers with a server error, nothing is read', async () => {
  fresh('', 500);
  assert.match((await crawler().get(`${base}/a`)).error, /robots\.txt could not be read/);
});

test('the pause is kept, and a longer Crawl-delay wins', async () => {
  fresh();
  const slow = crawler(120);
  await slow.get(`${base}/a`);
  await slow.get(`${base}/a`);
  assert.ok(log[2].start - log[1].start >= 120, `${log[2].start - log[1].start} ms`);
  fresh('User-agent: *\nCrawl-delay: 0.3');
  const asked = crawler(0);
  await asked.get(`${base}/a`);
  assert.ok(log[1].start - log[0].start >= 300, `${log[1].start - log[0].start} ms`);
});

test('"429 Too Many Requests" gets one wait and one more try', async () => {
  fresh();
  const answer = await crawler().get(`${base}/busy`);
  assert.equal(answer.status, 200);
  const [, first, second] = log;
  assert.ok(second.start - first.start >= 1000);
});
