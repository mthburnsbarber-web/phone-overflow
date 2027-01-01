// Runs the real command, with a real browser, on the pages in demo/site.mjs.
// TEST_BROWSERS=webkit,chromium runs everything in both; without it only WebKit is used.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { broken, fine, startSite } from '../demo/site.mjs';

const cli = fileURLToPath(new URL('../phone-overflow.mjs', import.meta.url));
const run = (...args) =>
  new Promise((done) => execFile(process.execPath, [cli, ...args], (error, out, err) => done({ code: error?.code ?? 0, out, err })));
const json = async (...args) => {
  const { code, out, err } = await run(...args, '--delay', '0', '--json');
  assert.ok(out, err);
  return { code, ...JSON.parse(out) };
};

for (const browser of (process.env.TEST_BROWSERS ?? 'webkit').split(',')) {
  describe(browser, () => {
    let site, result;
    const problems = (path) => result.pages.find((p) => p.url === site.url + path).problems;
    const causes = (path) => problems(path).find((p) => p.check === 'sideways')?.causes.map((c) => c.element);
    before(async () => {
      site = await startSite();
      result = await json(site.url, '--browser', browser);
    });
    after(() => site.close());

    test('pages that are fine pass, pages that are broken do not', () => {
      assert.deepEqual(result.notRead, []);
      assert.deepEqual(result.pages.filter((p) => !p.problems.length).map((p) => p.url.slice(site.url.length)), Object.keys(fine));
      assert.deepEqual(result.pages.filter((p) => p.problems.length).map((p) => p.url.slice(site.url.length)), Object.keys(broken));
      assert.equal(result.code, 1);
    });

    test('the element that causes the sideways scrolling is named', () => {
      assert.deepEqual(causes('/table'), ['body > main > div.box > table']);
      assert.deepEqual(causes('/long-word'), ['body > main > p.key']);
      assert.deepEqual(causes('/code'), ['main > div.grid > section > pre']);
      assert.deepEqual(causes('/escaped'), ['body > main > div.cut > div.badge']);
      assert.deepEqual(causes('/late'), ['body > main > div#end > div.late']);
    });

    test('two causes on one page are both named', () => {
      assert.deepEqual(causes('/two').sort(), ['body > main > img', 'body > main > input.field']);
    });

    test('how far the page scrolls is measured in pixels', () => {
      const [{ message, causes: [table] }] = problems('/table');
      assert.equal(message, `scrolls ${16 + 700 - 375} px sideways`);
      assert.deepEqual([table.left, table.right, table.width], [16, 716, 700]);
    });

    test('a page without a viewport meta tag is called out', () => {
      assert.match(problems('/old')[0].message, /laid out 980 px wide, not 375/);
    });

    test('small tap targets are listed with their size', () => {
      const [{ check, targets }] = problems('/small');
      assert.equal(check, 'tap-target');
      assert.deepEqual(targets.map((t) => t.element), ['main > ul > li > a', 'main > ul > li > a', 'body > main > button.x', 'body > main > input']);
      assert.deepEqual([targets[2].width, targets[2].height, targets[2].text], [24, 24, 'Close']);
    });

    test('the smallest size can be changed or turned off', async () => {
      const page = ['--page', `${site.url}/small`, '--browser', browser];
      const targets = (r) => r.pages[0].problems.flatMap((p) => p.targets.map((t) => t.element));
      assert.ok(!targets(await json(...page, '--min-target', '24')).includes('body > main > button.x'));
      assert.equal((await json(...page, '--min-target', '0')).code, 0);
    });

    test('a page robots.txt forbids is never opened; other files and missing pages are named', async () => {
      const other = await startSite({ forbid: '/table', paths: ['/', '/table', '/missing', '/notes.txt'] });
      const r = await json(other.url, '--browser', browser);
      await other.close();
      assert.deepEqual(r.notRead.map((n) => n.reason), ['robots.txt does not allow phone-overflow', 'answered 404']);
      assert.deepEqual(r.notHtml.map((n) => n.reason), ['text/plain']);
      assert.equal(r.code, 1);
      assert.ok(!other.log.some((l) => l.path === '/table'));
    });

    test('the server sees a phone that says it is this tool', () => {
      const { agent } = site.log.find((l) => l.path === '/table');
      assert.match(agent, /^Mozilla\/5\.0 \((iPhone|Linux; Android).* phone-overflow\/\d+\.\d+\.\d+ \(\+https:/);
    });

    test('the readable report', async () => {
      const { out } = await run('--page', `${site.url}/table`, '--page', `${site.url}/`, '--browser', browser);
      assert.match(out, /\/table\n {2}scrolls 341 px sideways\n {4}body > main > div\.box > table {2}700 px wide, from 16 to 716/);
      assert.match(out, new RegExp(`\\n2 pages checked in ${browser} at 375 px, 1 fine, 1 with problems\\n$`));
    });
  });
}
