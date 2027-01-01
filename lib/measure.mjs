// Runs inside the page. Measures whether it scrolls sideways, finds out which element is to blame by taking suspects
// out of the layout one by one, and measures the things a finger has to hit.

export function measure({ minTarget }) {
  const root = document.documentElement;
  const body = document.body;
  const screen = root.clientWidth;
  const rtl = getComputedStyle(body).direction === 'rtl';
  const pageWidth = () => document.scrollingElement.scrollWidth;
  const children = (el) => [...(el.shadowRoot?.children ?? []), ...el.children];
  const textOf = (el) => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.alt || el.value || el.placeholder || '').toString().replace(/\s+/g, ' ').trim().slice(0, 40);

  const label = (el) => {
    const classes = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => `.${c}`).join('');
    return el.tagName.toLowerCase() + (el.id ? `#${el.id}` : classes);
  };
  const where = (el) => {
    const path = [];
    for (let n = el; n && n !== root && path.length < 4; n = n.parentElement ?? n.getRootNode().host) path.unshift(label(n));
    return path.join(' > ');
  };

  // ---- sideways scrolling ----

  // What is set on <html> counts for the page; when nothing is, what is set on <body> does.
  const rootOverflow = getComputedStyle(root).overflowX;
  const overflow = rootOverflow === 'visible' ? getComputedStyle(body).overflowX : rootOverflow;
  const over = ['hidden', 'clip'].includes(overflow) ? 0 : Math.max(0, pageWidth() - screen);

  const sticksOut = (r) => (r.width > 0 || r.height > 0) && (rtl ? -r.left : r.right - screen) > 1;

  /** The outermost elements that reach past the edge, and elements whose own text does. */
  function suspects() {
    const found = [];
    const walk = (el) => {
      const style = getComputedStyle(el);
      if (style.display === 'none') return;
      if (sticksOut(el.getBoundingClientRect())) {
        found.push(el);
        return;
      }
      if (style.overflowX !== 'visible' && el !== body) return; // whatever is in here scrolls or is cut off inside it
      for (const node of el.childNodes) {
        if (node.nodeType !== 3 || !node.data.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some(sticksOut)) {
          found.push(el);
          return;
        }
      }
      for (const child of children(el)) walk(child);
    };
    walk(body);
    return found;
  }

  /** Takes elements out of the layout while `work` runs. */
  function without(elements, work) {
    const before = elements.map((el) => [el, el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
    for (const el of elements) el.style.setProperty('display', 'none', 'important');
    try {
      return work();
    } finally {
      for (const [el, value, priority] of before) el.style.setProperty('display', value, priority);
    }
  }

  /** Goes down from an element for as long as one single child is responsible for the width. A table is named as a whole: its rows are only as wide as it is. */
  function narrowDown(el, target) {
    for (let depth = 0; depth < 30 && el.tagName !== 'TABLE'; depth++) {
      const next = children(el).slice(0, 300).find((child) => without([child], pageWidth) <= target);
      if (!next) return el;
      el = next;
    }
    return el;
  }

  const causes = [];
  if (over > 1) {
    scrollTo(0, 0);
    const report = (el) => {
      if (causes.some((c) => c.el === el)) return;
      const r = el.getBoundingClientRect();
      causes.push({ el, element: where(el), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), text: textOf(el) });
    };
    const found = suspects();
    for (const suspect of found.slice(0, 20)) {
      // With every other suspect gone, is the page still too wide, and is it narrower once this one goes too?
      const culprit = without(found.filter((el) => el !== suspect), () => {
        const alone = pageWidth();
        const gone = without([suspect], pageWidth);
        return alone - screen > 1 && gone < alone ? narrowDown(suspect, gone) : null;
      });
      if (culprit) report(culprit);
    }
    if (!causes.length) {
      const culprit = narrowDown(body, screen + 1);
      if (culprit !== body) report(culprit);
    }
  }

  // ---- tap targets ----

  const TARGETS =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem]';
  const shown = (el) => (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true);

  /** The area that reacts to a tap: the element, what is inside it, and the labels of a form field. */
  function boxOf(el) {
    const parts = [el, ...[...el.querySelectorAll('*')].slice(0, 100), ...(el.labels ?? [])];
    const rects = parts.map((p) => p.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length) return null;
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    return { left, top, width: Math.max(...rects.map((r) => r.right)) - left, height: Math.max(...rects.map((r) => r.bottom)) - top };
  }

  const letters = (text) => (text ?? '').replace(/[\s|·•/,;:–—<>«»‹›→←()[\]-]+/g, '');

  /** A link inside a sentence cannot be made taller without tearing the lines apart, so it does not count. */
  function inSentence(el) {
    if (getComputedStyle(el).display !== 'inline') return false;
    let block = el.parentElement;
    while (block && block !== body && getComputedStyle(block).display === 'inline') block = block.parentElement;
    if (!block) return false;
    const links = [...block.querySelectorAll(TARGETS)].filter((t) => !t.parentElement.closest(TARGETS));
    return letters(block.textContent).length > links.reduce((sum, t) => sum + letters(t.textContent).length, 0);
  }

  /** Some small icons catch taps around them (padding on ::after, for example). Ask the page what a tap there hits. */
  function reactsAround(el, width, height) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const box = boxOf(el);
    if (!box) return false;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const reach = minTarget / 2 - 1;
    const points = [];
    if (width < minTarget) points.push([x - reach, y], [x + reach, y]);
    if (height < minTarget) points.push([x, y - reach], [x, y + reach]);
    return points.every(([px, py]) => {
      const hit = el.getRootNode().elementFromPoint(px, py);
      return hit && (el.contains(hit) || [...(el.labels ?? [])].some((l) => l.contains(hit)));
    });
  }

  const smallTargets = [];
  for (const el of minTarget ? document.querySelectorAll(TARGETS) : []) {
    if (el.disabled || el.parentElement?.closest(TARGETS) || !shown(el) || inSentence(el)) continue;
    const box = boxOf(el);
    if (!box || box.width <= 1 || box.height <= 1) continue; // hidden on purpose, like a skip link
    if (box.left + box.width <= 0 || box.left >= screen || box.top + box.height + scrollY <= 0) continue;
    if (box.width >= minTarget - 0.5 && box.height >= minTarget - 0.5) continue;
    if (reactsAround(el, box.width, box.height)) continue;
    smallTargets.push({ element: where(el), width: Math.round(box.width), height: Math.round(box.height), text: textOf(el) });
  }

  return {
    layoutWidth: screen,
    overflow: Math.round(over),
    causes: causes.map(({ el, ...rest }) => rest),
    smallTargets,
  };
}
