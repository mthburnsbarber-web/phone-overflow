# phone-overflow

Opens every page of a sitemap in a phone-size browser, without a window, and reports three things: pages that scroll sideways, the element that causes it, and buttons and links that are too small for a finger.

```text
$ node phone-overflow.mjs http://127.0.0.1:8419/
http://127.0.0.1:8419/table
  scrolls 341 px sideways
    body > main > div.box > table  700 px wide, from 16 to 716  "Monday Tuesday"

http://127.0.0.1:8419/two
  scrolls 241 px sideways
    body > main > img  600 px wide, from 16 to 616  "Wide picture"
    body > main > input.field  450 px wide, from 16 to 466  "Name"

http://127.0.0.1:8419/small
  4 tap targets under 44 px
    main > ul > li > a  43 x 18  "Home"
    main > ul > li > a  29 x 18  "Two"
    body > main > button.x  24 x 24  "Close"
    body > main > input  12 x 12  "Alone"

...

13 pages checked in webkit at 375 px, 5 fine, 8 with problems
```

That is part of the output for the demo site in this repository.

## What it finds

- **Sideways scrolling.** How many pixels a page moves to the side, and which element is to blame. The tool takes suspects out of the page one at a time and measures again, so it names the table or the long word itself and not the box around it. Things that scroll inside their own box, such as a carousel, and things that are cut off on purpose are fine.
- **Small tap targets.** Links, buttons and form fields with a side under 44 px. A link inside a sentence does not count. A checkbox counts together with its label, and an icon that also reacts to taps around it counts as that larger area.
- **A missing viewport tag.** Without `<meta name="viewport" content="width=device-width, initial-scale=1">` a phone shows the desktop page, shrunk.

## Install

Needs Node.js 20 or newer. [Playwright](https://playwright.dev/) is the only dependency; it needs a browser of its own.

```sh
git clone https://github.com/mthburnsbarber-web/phone-overflow
cd phone-overflow
npm install
npx playwright install webkit
```

Try it on the demo site:

```sh
node demo/site.mjs &
node phone-overflow.mjs http://127.0.0.1:8419/
```

Then on your own:

```sh
node phone-overflow.mjs example.com
```

On Linux, `npx playwright install --with-deps webkit` also installs the system libraries the browser needs.

## Usage

```sh
phone-overflow <site or sitemap address> [options]
phone-overflow --page <address> [--page <address>...] [options]
```

Give it a site (`example.com`) and it finds the sitemap through `robots.txt`, then `/sitemap.xml`. Or give it the address of a sitemap or a sitemap index.

| Option | Meaning |
|---|---|
| `--page <address>` | Check this page instead of a whole sitemap. Can be given more than once. |
| `--browser <name>` | `webkit` (default, the engine of Safari) or `chromium`. |
| `--width <px>` | Width of the phone screen. Default 375. |
| `--min-target <px>` | Smallest side a button or link may have. Default 44; 0 turns this check off. |
| `--wait <ms>` | How long a page may settle after it has loaded. Default 500. |
| `--show <n>` | Elements to print for each page. Default 5; `--json` always has all of them. |
| `--json` | Print the result as JSON. |
| `--delay <ms>` | Pause between two pages. Default 200. |

Exit codes: `0` every page is fine, `1` a page has a problem or could not be opened, `2` wrong usage or no browser.

About the 44 px: that is Apple's advice and the strictest level (AAA) of the web accessibility guidelines. Their middle level (AA) asks for 24 px, and for less when there is enough space around the target. Use `--min-target 24` for that.

### In CI

```yaml
- uses: actions/checkout@v7
  with:
    repository: mthburnsbarber-web/phone-overflow
- run: npm ci
- run: npx playwright install --with-deps webkit
- run: node phone-overflow.mjs https://example.com/sitemap.xml
```

### How it behaves on your site

It opens one page at a time and waits 200 ms between pages. It follows `robots.txt`, including `Crawl-delay`, and stays on the site it was given. Each page loads its own pictures, styles and scripts, as it does for any visitor, so your visitor statistics may count these visits. Its User-Agent is that of a phone with `phone-overflow/<version> (+https://github.com/mthburnsbarber-web/phone-overflow)` at the end.

## Limits

- It is a browser engine in the size of a phone, not a phone. WebKit from Playwright is close to Safari but not the same, and toolbars, notches and keyboards are missing.
- It looks at each page as it is after loading and one scroll to the end. A menu or a dialog that is closed is not checked, and it does not sign in anywhere.
- It tests one width. A page can be fine at 375 px and break at 320; run it again with `--width 320`.
- When several elements together push the page wide, and none of them does it alone, it says that no single element causes it.
- It measures the size of a tap target, not the space around it.
- `npx playwright install` downloads a browser to your computer.

## Tests

```sh
npm test
TEST_BROWSERS=webkit,chromium npm test   # in both browsers
```

The tests start the demo site on 127.0.0.1 and run the command against it. Five of its pages must pass, each with something a careless check would trip over, and eight must fail with the right element named.

## License

MIT
