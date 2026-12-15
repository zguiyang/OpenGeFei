#!/usr/bin/env node
/**
 * 扫描仓库内容，生成静态站点所需的数据文件：
 *   data/index.json  —— 目录 / 列表 / 推荐阅读路径
 *   data/search.json —— 全文搜索索引（纯文本）
 *
 * 上游合并或自己新增内容后重新运行：node scripts/build-index.mjs
 * （GitHub Actions 会在每次 push 到 dev 时自动运行，无需手动执行）
 * 只读取现有 Markdown 文件，不修改任何上游内容。
 *
 * 自定义内容：把 .md 文件放进 custom/ 目录（可建子目录），
 * 重新构建后会出现在「我的添加」标签页，并进入全文搜索。
 * 文件名可用 YYYY-MM-DD-标题.md 格式携带日期。
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const isMd = (f) => f.endsWith('.md') && f !== 'README.md';
const listMd = (dir) => readdirSync(join(ROOT, dir)).filter(isMd).sort();
const norm = (p) => p.split('\\').join('/');

/** 取正文第一个 `# ` 标题 */
function firstHeading(text, fallback) {
  const m = text.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : fallback;
}

/** 取前 2000 字符里的公众号原文链接 */
function sourceUrl(text) {
  const m = text.slice(0, 2000).match(/\[公众号原文\]\((https?:[^)]+)\)/);
  return m ? m[1] : null;
}

/** Markdown → 纯文本（供全文搜索） */
function toPlainText(md) {
  return md
    .replace(/^```.*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const searchDocs = [];
function addSearchDoc(item, kind, text) {
  searchDocs.push({ path: item.path, title: item.title, kind, text: toPlainText(text) });
}

/* ---------- articles ---------- */
const articlesReadme = read('articles/README.md');

// 新人必读清单（按 README 中的顺序）
const mustReadSection = articlesReadme.split('## 新人必读')[1]?.split(/\n## /)[0] ?? '';
const mustReadPaths = [...mustReadSection.matchAll(/\]\(([^)]+?\.md)\)/g)].map((m) =>
  norm(join('articles', m[1]))
);
const mustReadOrder = new Map(mustReadPaths.map((p, i) => [p, i]));

const categories = [];
const articles = [];
for (const cat of readdirSync(join(ROOT, 'articles')).sort()) {
  const catDir = join('articles', cat);
  if (!statSync(join(ROOT, catDir)).isDirectory()) continue;
  const label = firstHeading(read(join(catDir, 'README.md')), cat);
  const files = listMd(catDir);
  categories.push({ id: cat, label, count: files.length });
  for (const f of files) {
    const path = norm(join(catDir, f));
    const text = read(path);
    const dateMatch = f.match(/^(\d{4}-\d{2}-\d{2})-/);
    const item = {
      path,
      title: firstHeading(text, f.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')),
      date: dateMatch ? dateMatch[1] : null,
      category: cat,
      categoryLabel: label,
      mustRead: mustReadOrder.has(path),
      mustReadOrder: mustReadOrder.get(path) ?? null,
      sourceUrl: sourceUrl(text),
    };
    articles.push(item);
    addSearchDoc(item, 'articles', text);
  }
}

/* ---------- guide ---------- */
const guide = listMd('guide').map((f) => {
  const path = norm(join('guide', f));
  const text = read(path);
  const order = parseInt(f.match(/^(\d+)/)?.[1] ?? '99', 10);
  const item = { path, title: firstHeading(text, f), order };
  addSearchDoc(item, 'guide', text);
  return item;
}).sort((a, b) => a.order - b.order);

/* ---------- stories ---------- */
const stories = listMd('stories').map((f) => {
  const path = norm(join('stories', f));
  const text = read(path);
  const order = parseInt(f.match(/^(\d+)/)?.[1] ?? '99', 10);
  const author = text.match(/^>\s*\*\*(.+?)\*\*/m)?.[1] ?? null;
  const item = { path, title: firstHeading(text, f), order, author };
  addSearchDoc(item, 'stories', text);
  return item;
}).sort((a, b) => a.order - b.order);

/* ---------- wall ---------- */
const wall = listMd('wall').map((f) => {
  const path = norm(join('wall', f));
  const text = read(path);
  const year = f.match(/^(\d{4})/)?.[1] ?? f;
  const count = parseInt(text.match(/(\d+)\s*条/)?.[1] ?? '0', 10);
  const item = { path, title: firstHeading(text, f), year, count };
  addSearchDoc(item, 'wall', text);
  return item;
}).sort((a, b) => a.year.localeCompare(b.year));

/* ---------- community ---------- */
const community = listMd('community').map((f) => {
  const path = norm(join('community', f));
  const text = read(path);
  const count = parseInt(text.match(/共\s*(\d+)\s*篇/)?.[1] ?? '0', 10);
  const item = { path, title: firstHeading(text, f), count };
  addSearchDoc(item, 'community', text);
  return item;
});

/* ---------- custom（用户自己新增的内容，可选目录） ---------- */
const custom = [];
if (existsSync(join(ROOT, 'custom'))) {
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir)).sort()) {
      const rel = norm(join(dir, name));
      if (statSync(join(ROOT, rel)).isDirectory()) { walk(rel); continue; }
      if (!isMd(name)) continue;
      const text = read(rel);
      const dateMatch = name.match(/^(\d{4}-\d{2}-\d{2})-/);
      const item = {
        path: rel,
        title: firstHeading(text, name.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '')),
        date: dateMatch ? dateMatch[1] : null,
        group: dir === 'custom' ? '' : dir.slice('custom/'.length),
      };
      custom.push(item);
      addSearchDoc(item, 'custom', text);
    }
  };
  walk('custom');
}

/* ---------- 推荐阅读路径 ---------- */
const byPath = new Map([...articles, ...guide, ...stories, ...wall].map((x) => [x.path, x]));
const trackItem = (path, kind, note, optional = false) => {
  const x = byPath.get(path);
  return { ...(x ?? { path, title: path }), kind, note, optional };
};

// 新手入门：README 推荐顺序（入门三章 → 30 天行动计划 → 53 篇新人必读）
const starterItems = [
  ...guide.filter((g) => g.order <= 2).map((g) => trackItem(g.path, 'guide', '入门三章')),
  ...guide.filter((g) => g.order === 14).map((g) => trackItem(g.path, 'guide', '30 天行动计划')),
  ...mustReadPaths.map((p) => trackItem(p, 'articles', byPath.get(p)?.categoryLabel ?? '')),
];

// 进阶：11 步教程，每步附对应分类的文章作为选读
const stepCategory = {
  3: '01-direction', 4: '02-keywords', 5: '03-build', 6: '04-onpage',
  7: '05-ranking', 8: '05-ranking', 9: '06-links', 10: '07-data',
  11: '08-monetize', 12: '09-payment', 13: '10-scale',
};
const advancedGroups = guide.filter((g) => g.order >= 3 && g.order <= 13).map((g) => {
  const cat = stepCategory[g.order];
  const related = articles
    .filter((a) => a.category === cat)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .map((a) => trackItem(a.path, 'articles', a.mustRead ? '⭐ 必读' : '', true));
  return {
    title: `第 ${g.order - 2} 步 · ${g.title}`,
    items: [trackItem(g.path, 'guide', '教程章节'), ...related],
  };
});

// 赚钱故事：群友复盘 + 报喜墙（可选读）
const storyGroups = [
  { title: '群友完整复盘', items: stories.map((s) => trackItem(s.path, 'stories', s.author ?? '')) },
  { title: '群聊报喜墙', items: wall.map((w) => trackItem(w.path, 'wall', `${w.count} 条`)) },
];

const tracks = [
  {
    id: 'starter', label: '新手入门', optional: false,
    desc: '按主 README 推荐顺序：先读入门三章和 30 天行动计划，再用 53 篇新人必读打底。',
    groups: [{ title: '入门路线', items: starterItems }],
  },
  {
    id: 'advanced', label: '进阶', optional: true,
    desc: '11 步实操教程，每步附对应分类的全部文章（选读，可展开）。',
    groups: advancedGroups,
  },
  {
    id: 'stories', label: '赚钱故事', optional: true,
    desc: '37 个群友完整复盘和 1282 条群聊报喜。看看别人怎么做到的，可选读。',
    groups: storyGroups,
  },
];

/* ---------- 输出 ---------- */
const index = {
  generatedAt: new Date().toISOString(),
  counts: {
    articles: articles.length,
    guide: guide.length,
    stories: stories.length,
    wall: wall.length,
    community: community.length,
    custom: custom.length,
    mustRead: mustReadPaths.length,
    wallEntries: wall.reduce((s, w) => s + w.count, 0),
  },
  categories,
  sections: { articles, guide, stories, wall, community, custom },
  tracks,
};

mkdirSync(join(ROOT, 'data'), { recursive: true });
writeFileSync(join(ROOT, 'data/index.json'), JSON.stringify(index));
writeFileSync(join(ROOT, 'data/search.json'), JSON.stringify({
  generatedAt: index.generatedAt,
  docs: searchDocs,
}));

console.log('data/index.json + data/search.json 已生成：');
console.log(`  文章 ${articles.length} 篇（新人必读 ${mustReadPaths.length} 篇，分类 ${categories.length} 个）`);
console.log(`  教程 ${guide.length} 章 / 故事 ${stories.length} 个 / 报喜墙 ${wall.length} 年（${index.counts.wallEntries} 条）/ 社群索引 ${community.length} 类 / 自定义 ${custom.length} 篇`);
console.log(`  全文搜索索引 ${searchDocs.length} 篇文档`);
const missing = mustReadPaths.filter((p) => !articles.some((a) => a.path === p));
if (missing.length) {
  console.warn('警告：新人必读清单中以下路径未找到对应文件：');
  missing.forEach((p) => console.warn('  ' + p));
  process.exitCode = 1;
}
