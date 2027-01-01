// What the command does before it needs a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startSite } from '../demo/site.mjs';

const cli = fileURLToPath(new URL('../phone-overflow.mjs', import.meta.url));
const run = (...args) =>
  new Promise((done) => execFile(process.execPath, [cli, ...args], (error, out, err) => done({ code: error?.code ?? 0, out, err })));

test('wrong usage and a missing sitemap exit with 2', async () => {
  const site = await startSite();
  const wrong = [[], ['a', 'b'], ['a', '--page', 'b'], [site.url, '--browser', 'netscape'], [site.url, '--width', '20'], [site.url, '--nope'], [`${site.url}/nope.xml`]];
  for (const args of wrong) {
    const { code, err } = await run(...args);
    assert.equal(code, 2, args.join(' '));
    assert.match(err, /^phone-overflow: /);
  }
  await site.close();
});

test('--help and --version', async () => {
  const help = await run('--help');
  assert.equal(help.code, 0);
  assert.match(help.out, /--browser <name>/);
  assert.match((await run('--version')).out, /^\d+\.\d+\.\d+\n$/);
});
