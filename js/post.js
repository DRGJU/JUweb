import { normalizeArticle, parseJSON, stripHTML, splitTitle } from './core.js';
import { sanitizeHTML } from './sanitize.js';
import { initTheme, showNotice } from './ui.js';
import { initControls } from './controls.js';
import { initRouter } from './router.js';

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 文章页的数据在构建期内嵌为 JSON，正文同时以静态 HTML 写出。 */
function resolveArticle() {
  const inline = document.getElementById('post-data');
  if (!inline) return null;
  return normalizeArticle(parseJSON(inline.textContent));
}

function render(article) {
  document.title = `${article.title} | DRGJU`;
  const description = document.querySelector('meta[name="description"]');
  if (description) description.setAttribute('content', stripHTML(article.excerpt).slice(0, 160));

  const { main, sub } = splitTitle(article.title);
  document.getElementById('postTitle').textContent = main;
  const subtitle = document.getElementById('postSubtitle');
  if (subtitle) {
    subtitle.textContent = sub;
    subtitle.hidden = !sub;
  }
  document.getElementById('postCategory').textContent = article.category;
  document.getElementById('postDate').textContent = article.date;

  const tags = document.getElementById('postTags');
  tags.replaceChildren();
  article.tags.forEach((tag) => tags.append(node('span', 'post__tag', tag)));

  // 唯一允许插入 HTML 的位置，且必须经过白名单消毒
  document.getElementById('postContent').innerHTML = sanitizeHTML(article.content);

  const host = document.getElementById('postActions');
  if (!host) return;
  host.replaceChildren();

  const back = node('a', 'btn-ghost', '返回目录');
  back.href = '../index.html';
  host.append(back);
}

/** 仅在横向溢出时让容器成为可键盘聚焦的滚动区域；已聚焦的容器不移除 tabindex。 */
function refreshScrollContainers() {
  const body = document.getElementById('postContent');
  if (!body) return;
  body.querySelectorAll('pre, .table-scroll').forEach((el) => {
    const isPre = el.tagName === 'PRE';
    if (el.scrollWidth > el.clientWidth) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
      if (!el.hasAttribute('role')) el.setAttribute('role', 'region');
      if (!el.hasAttribute('aria-label')) {
        el.setAttribute('aria-label', isPre ? '代码块' : '可横向滚动的表格');
      }
    } else if (document.activeElement !== el && el.hasAttribute('tabindex')) {
      el.removeAttribute('tabindex');
      el.removeAttribute('role');
      el.removeAttribute('aria-label');
    }
  });
}

/** 渐进增强：给每个代码块包一层容器并注入复制按钮（button 不在消毒白名单内）。 */
function enhanceCodeBlocks() {
  const body = document.getElementById('postContent');
  if (!body) return;
  body.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('code-block')) return;
    const wrap = document.createElement('div');
    wrap.className = 'code-block';
    pre.parentNode.insertBefore(wrap, pre);
    wrap.appendChild(pre);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.setAttribute('aria-label', '复制代码');
    btn.textContent = '复制';
    btn.addEventListener('click', async () => {
      const text = pre.innerText || pre.textContent || '';
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          if (!ok) throw new Error('copy failed');
        }
        btn.textContent = '已复制';
        btn.setAttribute('aria-label', '代码已复制');
        btn.classList.add('is-copied');
      } catch {
        btn.textContent = '复制失败';
        btn.setAttribute('aria-label', '复制失败，点击重试');
        btn.classList.add('is-error');
      }
      window.setTimeout(() => {
        btn.textContent = '复制';
        btn.setAttribute('aria-label', '复制代码');
        btn.classList.remove('is-copied', 'is-error');
      }, 1800);
    });
    wrap.appendChild(btn);
  });
}

/** 把焦点交给标题（临时 tabindex="-1"，blur 后移除），不触发滚动。 */
function focusHeading(h) {
  const hadTabindex = h.hasAttribute('tabindex');
  if (!hadTabindex) h.setAttribute('tabindex', '-1');
  h.focus({ preventScroll: true });
  if (!hadTabindex) {
    const onBlur = () => {
      h.removeAttribute('tabindex');
      h.removeEventListener('blur', onBlur);
    };
    h.addEventListener('blur', onBlur, { once: true });
  }
}

let cleanups = [];
function cleanupPost() {
  cleanups.forEach((fn) => fn());
  cleanups = [];
}

/** 从正文 h2/h3 生成目录：≥64rem 常驻页边（由 .rail__toc 滚动），<64rem 为浮层面板。 */
function buildTOC() {
  const body = document.getElementById('postContent');
  const toc = document.getElementById('postToc');
  if (!body || !toc) return;
  const toggle = document.getElementById('tocToggle');
  const backdrop = document.getElementById('tocBackdrop');
  const headings = [...body.querySelectorAll('h2, h3')];
  if (!headings.length) {
    // 无目录：面板与触发按钮一并隐藏（G14），避免留下空浮层
    toc.hidden = true;
    if (toggle) toggle.hidden = true;
    return;
  }
  const links = [];
  headings.forEach((h, i) => {
    if (!h.id) h.id = `section-${i + 1}`;
    const a = document.createElement('a');
    const text = h.textContent.trim();
    a.href = `#${h.id}`;
    a.textContent = text;
    // 目录条可自由折行，hover 仍给出全名，读屏读全文
    a.title = text;
    if (h.tagName === 'H3') a.classList.add('post-toc__sub');
    toc.appendChild(a);
    links.push({ a, h });
  });

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const panelMode = () => window.matchMedia('(max-width: 63.999rem)').matches;
  /** 目录真正的滚动容器：桌面是 .rail__toc，窄屏是面板自身 */
  const scroller = () => {
    if (panelMode()) return toc;
    const railToc = toc.parentElement;
    return railToc && railToc.classList.contains('rail__toc') ? railToc : toc;
  };
  /** 最小必要滚动：只在目标越界时调整，直接写 scrollTop（禁 scrollIntoView / smooth） */
  const reveal = (a) => {
    const st = scroller();
    if (!st || !st.clientHeight) return;
    const aRect = a.getBoundingClientRect();
    const sRect = st.getBoundingClientRect();
    const top = aRect.top - sRect.top + st.scrollTop;
    const bottom = top + aRect.height;
    if (top < st.scrollTop + 40) st.scrollTop = Math.max(0, top - 40);
    else if (bottom > st.scrollTop + st.clientHeight - 24) st.scrollTop = bottom - st.clientHeight + 24;
  };

  const closePanel = (returnFocus = false) => {
    if (!toc.classList.contains('is-open')) return;
    toc.classList.remove('is-open');
    if (toggle) {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', '打开文章目录');
    }
    if (backdrop) backdrop.hidden = true;
    if (returnFocus) toggle?.focus();
  };
  const openPanel = () => {
    toc.classList.add('is-open');
    if (toggle) {
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', '关闭文章目录');
    }
    if (backdrop) backdrop.hidden = false;
    // 仅面板形态：焦点落到当前高亮项（无则首条），并保证它在面板可视区内
    if (panelMode()) {
      const target = links.find(({ a }) => a.classList.contains('is-active')) || links[0];
      if (target) {
        target.a.focus({ preventScroll: true });
        reveal(target.a);
      }
    }
  };

  if (toggle) {
    const onToggle = () => {
      if (toc.classList.contains('is-open')) closePanel(true);
      else openPanel();
    };
    toggle.addEventListener('click', onToggle);
    cleanups.push(() => toggle.removeEventListener('click', onToggle));
  }
  if (backdrop) {
    const onBackdrop = () => closePanel(true);
    backdrop.addEventListener('click', onBackdrop);
    cleanups.push(() => backdrop.removeEventListener('click', onBackdrop));
  }
  const onKeydown = (e) => {
    if (e.key === 'Escape' && toc.classList.contains('is-open')) closePanel(true);
  };
  document.addEventListener('keydown', onKeydown);
  cleanups.push(() => document.removeEventListener('keydown', onKeydown));
  // Tab 走出面板：静默收起，不把焦点抢回按钮；relatedTarget 为空（点在面板空白处）时不收起
  const onFocusOut = (e) => {
    if (!toc.classList.contains('is-open')) return;
    const next = e.relatedTarget;
    if (!next) return;
    if (toc.contains(next) || (toggle && toggle.contains(next))) return;
    closePanel(false);
  };
  toc.addEventListener('focusout', onFocusOut);
  cleanups.push(() => toc.removeEventListener('focusout', onFocusOut));

  links.forEach(({ a, h }) => {
    const onLinkClick = (e) => {
      e.preventDefault();
      const wasPanel = panelMode();
      if (wasPanel) closePanel(false);
      h.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      history.replaceState(null, '', `#${h.id}`);
      // 面板形态下点完即收起，并把焦点交给目标标题；桌面常驻栏不受影响
      if (wasPanel) focusHeading(h);
    };
    a.addEventListener('click', onLinkClick);
    cleanups.push(() => a.removeEventListener('click', onLinkClick));
  });

  let ticking = false;
  let activeLink = null;
  const update = () => {
    const line = 120;
    let active = links[0];
    for (const item of links) {
      if (item.h.getBoundingClientRect().top <= line) active = item;
      else break;
    }
    // 仅当激活项变化时才动 DOM，避免每帧改类名与反复重排
    if (active && active.a !== activeLink) {
      activeLink = active.a;
      links.forEach(({ a }) => {
        const on = a === active.a;
        a.classList.toggle('is-active', on);
        if (on) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      });
      reveal(active.a);
    }
    ticking = false;
  };
  const onScroll = () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(update);
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  cleanups.push(() => window.removeEventListener('scroll', onScroll));
  update();

  // 深链兜底：刷新后 hash 命中已生成的标题 ID 时主动定位一次，焦点交给该标题
  if (location.hash) {
    let id = '';
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { id = location.hash.slice(1); }
    const hit = links.find(({ h }) => h.id === id);
    if (hit) {
      hit.h.scrollIntoView({ behavior: 'auto', block: 'start' });
      focusHeading(hit.h);
      update();
    }
  }
}

/** 文章页完整增强：供直接加载与软导航（juweb:navigated）共用，先清理旧绑定。 */
export function enhancePost() {
  cleanupPost();
  const article = resolveArticle();
  if (article) render(article);
  else showNotice('文章数据未能读取，正文仍以静态内容显示。', 'error');
  enhanceCodeBlocks();
  buildTOC();

  refreshScrollContainers();
  let cancelled = false;
  let resizeTimer = null;
  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(refreshScrollContainers, 120);
  };
  window.addEventListener('resize', onResize, { passive: true });
  document.fonts?.ready?.then(() => {
    if (!cancelled) refreshScrollContainers();
  });
  cleanups.push(() => {
    cancelled = true;
    window.clearTimeout(resizeTimer);
    window.removeEventListener('resize', onResize);
  });
}

// 「跳到正文」：配合 #postContent 的 tabindex="-1" 把焦点真正移入正文
function focusSkipTarget() {
  if (location.hash === '#postContent') {
    document.getElementById('postContent')?.focus({ preventScroll: true });
  }
}

function initPostShell() {
  initTheme();
  initControls();
  initRouter();

  window.addEventListener('hashchange', () => window.setTimeout(focusSkipTarget, 20));
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href="#postContent"]');
    if (!a) return;
    const target = document.getElementById('postContent');
    if (!target) return;
    e.preventDefault();
    history.replaceState(null, '', '#postContent');
    focusSkipTarget();
    target.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start'
    });
  });
  window.addEventListener('load', () => window.setTimeout(focusSkipTarget, 20));
}

// 软导航只替换 body：由 router.js 按需动态导入本模块；导入只注册一次导航监听，
// 首次直接打开文章页时由下方分支完成壳层初始化与增强。
document.addEventListener('juweb:navigated', () => {
  if (document.querySelector('main.post')) enhancePost();
  else cleanupPost();
});

if (!globalThis[Symbol.for('juweb.shellReady')]) {
  initPostShell();
  enhancePost();
}
