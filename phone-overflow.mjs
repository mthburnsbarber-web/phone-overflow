#!/usr/bin/env node
// phone-overflow: opens every page of a sitemap in a phone-size browser without a window, and reports what scrolls
// sideways, which element causes it, and which buttons and links are too small for a finger.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as playwright from 'playwright';
import { createCrawler, InputError, siteOf, toUrl } from './lib/crawl.mjs';
import { measure } from './lib/measure.mjs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const PHONES = { webkit: 'iPhone 13', chromium: 'Pixel 7' }; // only their User-Agent is used
const HEIGHT = 812;

const HELP = `usage: phone-overflow <site or sitemap address> [options]
       phone-overflow --page <address> [--page <address>...] [options]

  phone-overflow example.com
  phone-overflow --page http://localhost:3000/pricing --browser chromium

  --page <address>       check this page instead of a whole sitemap; can be given more than once
  --browser <name>       webkit (default, the engine of Safari) or chromium
  --width <px>           width of the phone screen (default 375)
  --min-target <px>      smallest side a button or link may have (default 44; 0 turns this check off)
  --wait <ms>            how long a page may settle after it has loaded (default 500)
  --show <n>             elements to print for each page (default 5; --json always has all of them)
  --json                 print the result as JSON
  --delay <ms>           pause between two pages (default 200; a longer Crawl-delay in robots.txt wins)
  --version, --help

exit code: 0 every page is fine, 1 a page has a problem or could not be opened, 2 wrong usage or no browser`;

function readOptions() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        page: { type: 'string', multiple: true, default: [] },
        browser: { type: 'string', default: 'webkit' },
        width: { type: 'string', default: '375' },
        'min-target': { type: 'string', default: '44' },
        wait: { type: 'string', default: '500' },
        show: { type: 'string', default: '5' },
        delay: { type: 'string', default: '200' },
        json: { type: 'boolean', default: false },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new InputError(error.message);
  }
  const { values, positionals } = parsed;
  if (values.help || values.version) return values;
  if (positionals.length + (values.page.length ? 1 : 0) !== 1) throw new InputError('give one site or sitemap address, or --page');
  if (!(values.browser in PHONES)) throw new InputError('--browser is webkit or chromium');
  const number = (name, min = 0) => {
    if (!/^\d+$/.test(values[name]) || Number(values[name]) < min) throw new InputError(`--${name} wants a whole number${min ? ` of ${min} or more` : ''}`);
    return Number(values[name]);
  };
  return {
    input: positionals[0],
    pages: values.page.map((p) => toUrl(p).href),
    json: values.json,
    browser: values.browser,
    width: number('width', 200),
    minTarget: number('min-target'),
    wait: number('wait'),
    show: number('show', 1),
    delay: number('delay'),
  };
}

async function launch(name) {
  try {
    return await playwright[name].launch({ headless: true });
  } catch (error) {
    if (/Executable doesn't exist|playwright install/.test(error.message)) {
      throw new InputError(`Playwright's ${name} is not installed yet. Run: npx playwright install ${name}`);
    }
    throw new InputError(`${name} did not start: ${error.message.split('\n')[0]}`);
  }
}

/** Loads one page, scrolls through it once so that late content arrives, and measures it. */
async function check(context, url, { width, minTarget, wait }) {
  const page = await context.newPage();
  try {
    const answer = await page.goto(url, { waitUntil: 'load', timeout: 45_000 });
    const type = answer?.headers()['content-type'] ?? '';
    if (type && !/html/i.test(type)) return { notHtml: type };
    if (answer && answer.status() !== 200) return { error: `answered ${answer.status()}` };
    if (siteOf(page.url()) !== siteOf(url)) return { error: `goes to another site (${page.url()})` };
    await page.evaluate(async () => {
      for (let y = 0, steps = 0; y < document.documentElement.scrollHeight && steps < 60; y += innerHeight, steps++) {
        scrollTo({ top: y, behavior: 'instant' });
        await new Promise((done) => setTimeout(done, 30));
      }
      scrollTo({ top: 0, behavior: 'instant' });
    });
    await page.waitForTimeout(wait);
    const found = await page.evaluate(measure, { minTarget });
    const problems = [];
    if (found.layoutWidth > width + 1) {
      problems.push({ check: 'viewport', message: `is laid out ${found.layoutWidth} px wide, not ${width}: the viewport meta tag is missing or has a fixed width` });
    }
    if (found.overflow > 1) {
      problems.push({ check: 'sideways', message: `scrolls ${found.overflow} px sideways`, causes: found.causes });
    }
    if (found.smallTargets.length) {
      problems.push({ check: 'tap-target', message: `${plural(found.smallTargets.length, 'tap target')} under ${minTarget} px`, targets: found.smallTargets });
    }
    return { problems };
  } catch (error) {
    if (/Download is starting|net::ERR_ABORTED/.test(error.message)) return { notHtml: 'a download' };
    return { error: error.message.split('\n')[0].replace(/^page\.\w+: /, '') };
  } finally {
    await page.close();
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function run(options) {
  const crawler = createCrawler({ agent: pkg.name, version: pkg.version, home: pkg.homepage, delay: options.delay });
  const { urls, notRead } = options.pages.length ? { urls: [...new Set(options.pages)], notRead: [] } : await crawler.sitemap(options.input);
  const browser = await launch(options.browser);
  const pages = [];
  const notHtml = [];
  try {
    const context = await browser.newContext({
      viewport: { width: options.width, height: HEIGHT },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      acceptDownloads: false,
      userAgent: `${playwright.devices[PHONES[options.browser]].userAgent} ${crawler.userAgent}`,
    });
    for (const [i, url] of urls.entries()) {
      if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${i + 1}/${urls.length} ${url.slice(0, 90)}`);
      const why = await crawler.blocked(url);
      const result = why ? { error: why } : await crawler.turn(() => check(context, url, options));
      if (result.error) notRead.push({ url, reason: result.error });
      else if (result.notHtml) notHtml.push({ url, reason: result.notHtml });
      else pages.push({ url, problems: result.problems });
    }
    if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');
  } finally {
    await browser.close();
  }
  return { browser: options.browser, width: options.width, minTarget: options.minTarget, pages, notRead, notHtml };
}

function print(result, { show }) {
  const list = (items, line) => {
    for (const item of items.slice(0, show)) console.log(`    ${line(item)}${item.text ? `  "${item.text}"` : ''}`);
    if (items.length > show) console.log(`    and ${items.length - show} more`);
  };
  const bad = result.pages.filter((page) => page.problems.length);
  for (const { url, problems } of bad) {
    console.log(url);
    for (const { message, causes, targets } of problems) {
      console.log(`  ${message}`);
      if (causes?.length === 0) console.log('    no single element causes this');
      if (causes) list(causes, (c) => `${c.element}  ${c.width} px wide, from ${c.left} to ${c.right}`);
      if (targets) list(targets, (t) => `${t.element}  ${t.width} x ${t.height}`);
    }
    console.log('');
  }
  if (result.notRead.length) {
    console.log('Could not be opened:');
    for (const { url, reason } of result.notRead) console.log(`  ${url}  ${reason}`);
    console.log('');
  }
  const parts = [`${plural(result.pages.length, 'page')} checked in ${result.browser} at ${result.width} px`, `${result.pages.length - bad.length} fine`];
  if (bad.length) parts.push(`${bad.length} with problems`);
  if (result.notRead.length) parts.push(`${result.notRead.length} not opened`);
  if (result.notHtml.length) parts.push(`${result.notHtml.length} not HTML, left out`);
  console.log(parts.join(', '));
}

try {
  const options = readOptions();
  if (options.help) console.log(HELP);
  else if (options.version) console.log(pkg.version);
  else {
    const result = await run(options);
    if (options.json) console.log(JSON.stringify(result, null, 2));
    else print(result, options);
    process.exitCode = result.notRead.length || result.pages.some((page) => page.problems.length) ? 1 : 0;
  }
} catch (error) {
  if (!(error instanceof InputError)) throw error;
  console.error(`phone-overflow: ${error.message}\nRun phone-overflow --help for the options.`);
  process.exitCode = 2;
}
