/**
 * 零依赖静态构建：由 data/articles.json 生成首页、分页、文章页与 sitemap。
 * 页面在构建期写成静态 HTML，关闭 JavaScript 也能完整阅读。
 * 运行：npm run build
 */
import { readFile, readdir, writeFile, unlink, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ITEMS_PER_PAGE, normalizePayload, sanitizeHTMLString, escapeHTML,
  stripHTML, sortArticles, paginate, totalPages, splitTitle
} from './js/core.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE_URL = 'https://drgju.github.io/JUweb/';
const GITHUB_URL = 'https://github.com/DRGJU';
const TEMPLATES = path.join(ROOT, 'templates');

function fill(template, values) {
  return Object.entries(values).reduce(
    (out, [key, value]) => out.replaceAll(`{{${key}}}`, String(value)),
    template
  );
}

/** 11px 微字号槽位（--fs-micro）只允许纯 ASCII：含中文会掉进 CJK 回退字体，度量不可控 */
function assertMicro(text, where) {
  if (!/^[\x20-\x7E]*$/.test(text)) {
    throw new Error(`--fs-micro 槽位只允许纯 ASCII：${where} → ${JSON.stringify(text)}`);
  }
  return text;
}

const pad2 = (n) => String(n).padStart(2, '0');
const CHEVRON_PREV = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M14.5 6.5 8.5 12l6 5.5"/></svg>';
const CHEVRON_NEXT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 6.5 15.5 12l-6 5.5"/></svg>';

function renderRow(article, base) {
  const href = `${base}posts/${article.id}.html`;
  // 账本行：meta 列（日期 + 期号）/ main 列（主标题 + 副标题 + 摘要），标题整行可点
  const dateLabel = assertMicro(escapeHTML(article.date), 'entry__date').replaceAll('-', '.');
  const dateISO = escapeHTML(article.date);
  const issueNo = assertMicro(`No.${pad2(article.id)}`, 'entry__no');
  const { main, sub } = splitTitle(article.title);
  const titleHTML = sub
    ? `<span class="entry__title-main">${escapeHTML(main)}</span><span class="entry__title-sub">${escapeHTML(sub)}</span>`
    : `<span class="entry__title-main">${escapeHTML(main)}</span>`;
  return `<article class="entry">
          <div class="entry__meta">
            <time class="entry__date" datetime="${dateISO}">${dateLabel}</time>
            <span class="entry__no" aria-hidden="true">${issueNo}</span>
          </div>
          <div class="entry__main">
            <h3 class="entry__title"><a href="${href}">${titleHTML}</a></h3>
            <p class="entry__excerpt">${escapeHTML(article.excerpt)}</p>
          </div>
        </article>`;
}

function pageHref(page, inPageDir) {
  if (page === 1) return inPageDir ? '../index.html' : 'index.html';
  // 从 page/ 目录内部出发，目标页与当前页同级，不能再带 page/ 前缀
  return inPageDir ? `${page}.html` : `page/${page}.html`;
}

/** 整段输出分页外壳：单页时返回空字符串，避免页面上挂一条空 border-top。 */
function renderPagination(current, pages, inPageDir) {
  if (pages <= 1) return '';
  const parts = [];
  parts.push(current > 1
    ? `<a class="pager__step" href="${pageHref(current - 1, inPageDir)}" rel="prev">上一页</a>`
    : '<span class="pager__step is-disabled" aria-hidden="true">上一页</span>');

  const nums = [];
  for (let p = 1; p <= pages; p += 1) {
    const label = assertMicro(pad2(p), 'pager__num');
    nums.push(p === current
      ? `<span class="pager__num" aria-current="page">${label}</span>`
      : `<a class="pager__num" href="${pageHref(p, inPageDir)}" aria-label="第 ${pad2(p)} 页">${label}</a>`);
  }
  parts.push(`<span class="pager__nums">${nums.join('')}</span>`);

  parts.push(current < pages
    ? `<a class="pager__step" href="${pageHref(current + 1, inPageDir)}" rel="next">下一页</a>`
    : '<span class="pager__step is-disabled" aria-hidden="true">下一页</span>');

  return `<nav id="pagination" class="pager" aria-label="文章分页">
          ${parts.join('\n          ')}
        </nav>`;
}

/** 页边快速翻页：桌面静态横排（窄屏 CSS 隐藏），箭头用 inline SVG 摆脱字体度量 */
function renderFloatPager(current, pages, inPageDir) {
  if (pages <= 1) return '';
  const prev = current > 1
    ? `<a class="float-pager__arrow" href="${pageHref(current - 1, inPageDir)}" aria-label="上一页" rel="prev">${CHEVRON_PREV}</a>`
    : `<span class="float-pager__arrow is-disabled" aria-hidden="true">${CHEVRON_PREV}</span>`;
  const next = current < pages
    ? `<a class="float-pager__arrow" href="${pageHref(current + 1, inPageDir)}" aria-label="下一页" rel="next">${CHEVRON_NEXT}</a>`
    : `<span class="float-pager__arrow is-disabled" aria-hidden="true">${CHEVRON_NEXT}</span>`;
  const count = assertMicro(`${pad2(current)} / ${pad2(pages)}`, 'float-pager__count');
  return `<nav class="float-pager" aria-label="快速翻页">
        ${prev}
        <span class="float-pager__count" aria-live="polite">${count}</span>
        ${next}
      </nav>`;
}

function indexValues(template, controlsTemplate, payload, articles, page, inPageDir) {
  const base = inPageDir ? '../' : './';
  const { items } = paginate(articles, page, ITEMS_PER_PAGE);
  return fill(template, {
    BASE: base,
    HOME_HREF: inPageDir ? '../index.html' : 'index.html',
    GITHUB_URL,
    CANONICAL: inPageDir ? `${SITE_URL}page/${page}.html` : SITE_URL,
    VERSION: payload.version,
    UPDATED_AT: escapeHTML(payload.updatedAt || '日期未提供'),
    ARTICLE_COUNT: articles.length,
    FIRST_DATE: escapeHTML(articles[articles.length - 1].date),
    ARTICLE_ROWS: items.map((article) => renderRow(article, base)).join('\n        '),
    PAGINATION: renderPagination(page, totalPages(articles.length, ITEMS_PER_PAGE), inPageDir),
    FLOAT_PAGER: renderFloatPager(page, totalPages(articles.length, ITEMS_PER_PAGE), inPageDir),
    CONTROLS: fill(controlsTemplate, { BASE: base })
  });
}

function postPage(template, controlsTemplate, article, payload) {
  const tags = article.tags
    .map((tag) => `<span class="post__tag">${escapeHTML(tag)}</span>`)
    .join('');
  const { main, sub } = splitTitle(article.title);
  // JSON 中的 "<" 转义，避免提前闭合 script 标签
  const json = JSON.stringify(article).replace(/</g, '\\u003c');

  return fill(template, {
    TITLE: escapeHTML(article.title),
    TITLE_MAIN: escapeHTML(main),
    TITLE_SUB: escapeHTML(sub),
    SUB_HIDDEN: sub ? '' : ' hidden',
    DESCRIPTION: escapeHTML(stripHTML(article.excerpt).slice(0, 160)),
    CANONICAL: `${SITE_URL}posts/${article.id}.html`,
    ISSUE: escapeHTML(String(article.id).padStart(2, '0')),
    DATE: escapeHTML(article.date),
    CATEGORY: escapeHTML(article.category),
    VERSION: payload.version,
    UPDATED_AT: escapeHTML(payload.updatedAt || '日期未提供'),
    TAGS: tags,
    BODY: sanitizeHTMLString(article.content),
    POST_DATA: json,
    CONTROLS: fill(controlsTemplate, { BASE: '../' })
  });
}

async function cleanGenerated(dir) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(dir)) {
    if (file.endsWith('.html')) await unlink(path.join(dir, file));
  }
}

async function main() {
  const raw = await readFile(path.join(ROOT, 'data', 'articles.json'), 'utf8');
  const payload = normalizePayload(JSON.parse(raw));
  const articles = sortArticles(payload.articles);
  if (!articles.length) throw new Error('data/articles.json 中没有有效文章');

  const ids = new Set();
  for (const article of articles) {
    if (ids.has(article.id)) throw new Error(`文章 id 重复：${article.id}`);
    ids.add(article.id);
  }

  const indexTemplate = await readFile(path.join(TEMPLATES, 'index.html'), 'utf8');
  const postTemplate = await readFile(path.join(TEMPLATES, 'post.html'), 'utf8');
  const controlsTemplate = await readFile(path.join(TEMPLATES, 'controls.html'), 'utf8');

  await cleanGenerated(path.join(ROOT, 'posts'));
  await cleanGenerated(path.join(ROOT, 'page'));

  const pages = totalPages(articles.length, ITEMS_PER_PAGE);
  await writeFile(
    path.join(ROOT, 'index.html'),
    indexValues(indexTemplate, controlsTemplate, payload, articles, 1, false),
    'utf8'
  );
  for (let p = 2; p <= pages; p += 1) {
    await writeFile(
      path.join(ROOT, 'page', `${p}.html`),
      indexValues(indexTemplate, controlsTemplate, payload, articles, p, true),
      'utf8'
    );
  }
  for (const article of articles) {
    await writeFile(
      path.join(ROOT, 'posts', `${article.id}.html`),
      postPage(postTemplate, controlsTemplate, article, payload),
      'utf8'
    );
  }

  const urls = [SITE_URL];
  for (let p = 2; p <= pages; p += 1) urls.push(`${SITE_URL}page/${p}.html`);
  for (const article of articles) urls.push(`${SITE_URL}posts/${article.id}.html`);
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((url) => `  <url><loc>${url}</loc></url>`)
    .join('\n')}\n</urlset>\n`;
  await writeFile(path.join(ROOT, 'sitemap.xml'), sitemap, 'utf8');

  console.log(`构建完成：数据 v${payload.version}，${articles.length} 篇文章，${pages} 个索引页，已生成 index.html、posts/*.html 与 sitemap.xml`);
}

main().catch((error) => {
  console.error(`构建失败：${error.message}`);
  process.exitCode = 1;
});
