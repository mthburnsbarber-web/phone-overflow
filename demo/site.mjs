// A small website for the tests and for trying the tool: "node demo/site.mjs" serves it until you press Ctrl+C.
// The first pages are fine on a phone, although each has something a careless check would stumble over.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const page = (body, css = '', meta = '<meta name="viewport" content="width=device-width, initial-scale=1">') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demo</title>${meta}
<style>*{box-sizing:border-box}body{margin:0;font:16px/1.5 sans-serif}main{padding:16px}.tap{display:inline-flex;min-width:48px;min-height:48px;align-items:center}${css}</style>
</head><body><main>${body}</main></body></html>`;

export const fine = {
  '/': page('<h1>Home</h1><nav><a class="tap" href="/table">Table</a> <a class="tap" href="/code">Code</a></nav>'),
  '/carousel': page('<div class="row"><div>1</div><div>2</div><div>3</div></div>', '.row{display:flex;overflow-x:auto}.row div{flex:0 0 300px;height:80px}'),
  '/decoration': page('<h1>Shape behind the text</h1><div class="blob"></div>', 'body{overflow-x:hidden}.blob{position:absolute;left:200px;width:600px;height:80px;background:#eee}'),
  '/sentence': page('<a class="skip" href="#x">Skip</a><p>Read <a href="/">the first page</a> before you go on.</p>', '.skip{position:absolute;left:-999px}'),
  '/form': page('<label class="tap"><input type="checkbox"> Yes, please</label><button class="icon" aria-label="Close">x</button>', '.icon{position:relative;width:20px;height:20px;padding:0;margin:20px}.icon::after{content:"";position:absolute;inset:-14px}'),
};

export const broken = {
  '/table': page('<div class="box"><table><tr><td>Monday</td><td>Tuesday</td></tr></table></div>', 'table{width:700px}'),
  '/long-word': page(`<p class="key">${'0123456789abcdef'.repeat(5)}</p>`),
  '/code': page('<div class="grid"><section><h2>Install</h2><pre>npm install something-with-a-very-long-name --and-a-long-option</pre></section></div>', '.grid{display:grid}'),
  '/two': page('<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="600" height="40" alt="Wide picture"><p>Text</p><input class="field" aria-label="Name">', '.field{width:450px;height:48px}'),
  '/escaped': page('<div class="cut"><div class="badge">New</div></div>', '.cut{overflow:hidden;height:60px}.badge{position:absolute;left:300px;width:200px;height:40px}'),
  '/late': page('<div style="height:2000px"></div><div id="end"></div><script>new IntersectionObserver((seen,o)=>{if(seen[0].isIntersecting){o.disconnect();document.querySelector("#end").innerHTML=\'<div class="late" style="width:500px;height:20px"></div>\'}}).observe(document.querySelector("#end"))</script>', '#end{height:20px}'),
  '/old': page('<h1>Made for a desk</h1>', '', ''),
  '/small': page('<ul><li><a href="/">Home</a></li><li><a href="/two">Two</a></li></ul><button class="x" aria-label="Close">x</button><input type="checkbox" aria-label="Alone">', 'ul{list-style:none;padding:0}.x{width:24px;height:24px;padding:0}'),
};

/** Starts the site. `log` collects every request, `paths` is what the sitemap lists. */
export async function startSite({ port = 0, forbid = '/private/', paths = [...Object.keys(fine), ...Object.keys(broken)] } = {}) {
  const log = [];
  const server = http.createServer((request, response) => {
    log.push({ path: request.url, agent: request.headers['user-agent'] });
    const send = (status, type, body, headers = {}) => response.writeHead(status, { 'content-type': type, ...headers }).end(body);
    const base = `http://${request.headers.host}`;
    if (request.url === '/robots.txt') return send(200, 'text/plain', `User-agent: *\nDisallow: ${forbid}\n`);
    if (request.url === '/sitemap.xml') {
      const urls = paths.map((p) => `<url><loc>${base}${p}</loc></url>`).join('');
      return send(200, 'application/xml', `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`);
    }
    if (request.url === '/notes.txt') return send(200, 'text/plain', 'Not a page');
    const body = fine[request.url] ?? broken[request.url];
    return body ? send(200, 'text/html; charset=utf-8', body) : send(404, 'text/html', 'not found');
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const site = await startSite({ port: Number(process.argv[2] ?? 8419) });
  console.log(`demo site on ${site.url}/  (Ctrl+C to stop)`);
}
