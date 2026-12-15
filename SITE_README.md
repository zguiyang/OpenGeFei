# 静态阅读站说明

本目录下的站点是一个纯静态的文章阅读系统，部署在 GitHub Pages 上，无任何外部依赖（marked / DOMPurify 已本地化到 `assets/vendor/`）。

## 功能

- **目录 + 列表**：文章（405 篇，14 个分类）、教程（15 章）、故事（37 个）、报喜墙（按年份）、社群索引，全部由构建脚本扫描仓库自动生成。
- **排序**：日期（新→旧 / 旧→新）、标题、分类、章节顺序。
- **日期筛选**：起止日期 + 年份快捷选项。
- **全文模糊搜索**：搜索全部正文（不只标题），多关键词空格分隔需同时命中，结果按相关度排序，带上下文摘要和高亮。按 `/` 快速聚焦搜索框，`Esc` 清除。
- **推荐阅读**：按 README 推荐顺序整理为三条路径——新手入门（入门三章 + 30 天行动计划 + 53 篇必读）、进阶（11 步教程 + 各步选读文章）、赚钱故事（可选读）。每条路径带阅读进度。
- **本地存储**：偏好设置存 localStorage；索引缓存、正文缓存、已读状态存 IndexedDB。读过的文章离线也能打开。
- **已读标记**：列表和阅读器中点 ✓ 记录进度。

## 本地预览

```bash
python3 -m http.server 8080
# 打开 http://localhost:8080
```

（不能直接双击 index.html 打开，fetch 需要 HTTP 服务。）

## 内容同步

索引由 `scripts/build-index.mjs` 扫描仓库生成（`data/index.json` + `data/search.json`）。

- **上游更新**：合并上游分支到 `dev` 后 push，GitHub Actions 自动重建索引并部署；
- **自己新增内容**：把 `.md` 放进 `custom/` 目录（可建子目录，文件名可用 `YYYY-MM-DD-标题.md` 携带日期），push 后自动出现在「我的添加」标签页并进入全文搜索；
- **手动重建**：`node scripts/build-index.mjs`（需要 Node 18+，无第三方依赖）。

## 部署到 GitHub Pages

方式一（推荐，自动同步）：仓库 Settings → Pages → Source 选 **GitHub Actions**。
之后每次 push 到 `dev`，`.github/workflows/pages.yml` 会自动重建数据并部署。

方式二（分支部署）：Settings → Pages → Source 选 **Deploy from a branch**，分支选 `dev`、目录选 `/ (root)`。
此方式直接使用已提交的 `data/*.json`，内容更新后需手动运行构建脚本并提交。

## 文件结构（均为新增，不改动上游文件）

```
index.html               页面入口
.nojekyll                禁用 Jekyll 处理
assets/style.css         样式
assets/app.js            应用逻辑
assets/vendor/           本地化的 marked + DOMPurify
data/index.json          目录/列表/阅读路径索引（构建生成）
data/search.json         全文搜索索引（构建生成）
scripts/build-index.mjs  构建脚本
.github/workflows/pages.yml  自动部署
custom/                  （可选）你自己新增的内容
```
