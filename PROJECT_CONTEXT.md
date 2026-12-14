# daodejing-kb 项目上下文
## 项目概述
**道德经亲子体验营知识库（daodejing-kb）** — 面向亲子共读《道德经》的静态知识站，内置「慧惠」AI 分层解读聊天组件。
- [hui-skill.org](https://hui-skill.org) — Cloudflare Pages（主入口）
- [huihui-skill.org](https://huihui-skill.org) — Vercel（备用/历史）
- [aidaode.traesite.cn](https://aidaode.traesite.cn) — traesite FunctionWeb（灰度/先行验证）

核心特色：81 章原文古版竖排展示、五步读解、L1-L4 认知分层、慧惠 AI 聊天、SkillUP 认知成长追踪、亲子时光、用户反馈（含图片上传）、网站使用手册（RAG 帮助）。

## 关键文件
| 文件 | 用途 |
|------|------|
| `index.html` | 首页 |
| `chapters/ch01.html` ~ `ch81.html` | 81 章章节页（五步读解 + L1-L4 分层 + 古版竖排） |
| `chapters.html` | 章节索引 |
| `js/huihui-chat.js` | 慧惠聊天组件前端（IIFE，DOM 注入，L1-L4 层级按钮） |
| `css/huihui-chat.css` | 聊天组件样式（水墨道风配色） |
| `api/chat.js` | Vercel Serverless Function — DeepSeek 代理 |
| `functions/api/chat.js` | Cloudflare Pages Function — DeepSeek 代理 |
| `api/family_chat.js` / `functions/api/family_chat.js` | 亲子对话（DeepSeek 代理） |
| `api/family_progress.js` | 亲子进度 |
| `functions/api/metadata-version.js` | 元数据版本 |
| `api/_shared/system-prompt.js` | 慧惠 System Prompt 规范定义（唯一来源，Vercel/Cloudflare/本地共用） |
| `api/_shared/feishu-bitable.js` | 飞书多维表格写入（反馈数据落库） |
| `api/_shared/task-manager.js` | 后台任务系统 |
| `api/_shared/metadata-store.js` | 元数据 CRUD 规范定义 |
| `js/original-vintage.js` | 古版竖排外挂（竖排⇄横排切换，运行时简→繁） |
| `css/original-vintage.css` | 古版竖排样式 |
| `js/s2t-data.js` | 简繁映射数据（**自动生成，勿手改**） |
| `scripts/make-s2t-data.js` | 简繁映射的生成/检查脚本（数据源） |
| `scripts/s2t-known-same.txt` | 同形字（简繁相同）快照 |
| `js/level-filter.js` | 认知层级（L1-L4）筛选 |
| `js/search.js` | 全文搜索 |
| `help.html` | 网站使用手册页（分节手册 + 复用悬浮聊天 RAG 助手） |
| `css/help.css` | 使用手册页样式 |
| `data/help-manual.json` | 手册内容数据源（分节 id/title/keywords/body/url，前端渲染 + 后端 RAG 共用） |
| `api/_shared/help-search.js` | 手册检索（关键词精确匹配 + 字符 bigram 加权评分） |
| `js/skillup-tracker.js` / `skillup-ui.js` / `skillup-consent.js` | SkillUP 认知成长追踪 |
| `js/family.js` / `css/family.css` | 亲子时光 |
| `kongmen-map.html` | 孔门地图页（**归属「袭明每日镜鉴」，本站仅作托管**；不进本站导航，站内无入站链接） |
| `js/kongmen-map.js` / `css/kongmen-map.css` | 孔门地图外挂模块（配套上页；设计依据《孔门地图 V2.0·设计方案》，该文档不在本仓 `docs/`） |
| `rag-admin.html` | RAG 检索配置可视化编辑器（**内部运维工具，不进站内导航**；导出 `data/rag-config.json` 后走 Git 部署，见 `docs/09-首页与使用手册/RAG 检索配置 · 设计方案.md` §五/§六） |
| `js/memorial-512.js` / `css/memorial-512.css` | 5·12 纪念功能 |
| `css/daodejing-styles.css` | 全站主样式 |
| `server.js` | 本地开发服务器（静态 + /api/chat 代理） |
| `docs/` | 设计文档（见 AGENTS.md 预读规则） |
| `scripts/` | 自动化运维工具链（见 package.json scripts） |
| `scripts/bump-asset-version.js` | 资产版本号自动注入（内容哈希，破除 Cloudflare .js 缓存） |
| `_headers` | Cloudflare Pages 响应头（安全 + 缓存策略；.js 缓存硬编码 4h 无法覆盖） |
| `.githooks/pre-commit` | git pre-commit 钩子（提交前自动注入资产版本号） |

## 部署命令
### traesite（aidaode.traesite.cn，灰度/先行验证）
```bash
# FunctionWeb 部署：准备临时 source 目录（build.sh/run.sh + execution-config.json，排除 node_modules/.env）
# trae-deploy CLI：deployments create --site-id 37m6e5vxnkn7bjgcfjr --type function-web
```
### Cloudflare Pages（hui-skill.org，主入口）
```bash
git push   # 触发 Cloudflare Pages 自动部署
# 或手动：
npx wrangler pages deploy .
```
### Vercel（huihui-skill.org，备用/历史）
```bash
cd daodejing-kb
vercel --prod
```
分级发布流程：**traesite 先行验证 → 稳定后同步 hui-skill.org（Cloudflare）**；提交 GitHub 前须确认 traesite 验证通过，本地 commit 可自行执行，git push 须经用户确认。

## 站点架构
三平台共用同一套前端代码，`API_URL = '/api/chat'` 相对路径自动适配；后端分两条实现路径（Cloudflare/Vercel 用 ESM Functions，traesite 用独立 CommonJS `server.js`）：
```
                 GitHub: daodejing-kb
                          │ git push
        ┌─────────────────┴─────────────────┐
        ▼                                   ▼
 Cloudflare Pages                      Vercel
  静态: 根目录                           静态: 根目录
  API:  functions/api/*.js              API:  api/*.js
  🌐 hui-skill.org                      🌐 huihui-skill.org
```

（另：traesite FunctionWeb 通过 trae-deploy CLI 独立部署，Node20 + `server.js` CommonJS 副本，🌐 aidaode.traesite.cn）

## 仓内子项目：twin_ledger/（内容生产，非用户可见面）
- **定位**：《道德经》81 章读解的「生产炉 → 净化 → 回收站 → 回灌」内容生产子项目（Twin Ledger Architecture，双账本），自有 `twin_ledger/PROJECT_CONTEXT.md`、`DEPLOY.md` 与 Git 节奏（每批 commit + push），不经由本站发布流程。
- **与主站关系**：仅**内容上游**（产出五步读解与 SPO 图谱），代码零耦合——主站 `chapters/`、`js/`、`api/` 均不读取它。
- **不参与前端构建**：`scripts/build-index.js` 只扫 `chapters/` + `concepts/` + `docs/`，`scripts/validate.js` 只扫 `chapters/`，均不覆盖 `twin_ledger/`；不进 `docs/` 搜索索引，不属用户可见面。
- **待决策（公开面）**：该目录已入库但站点无访问控制，部署后其 md/json 可被直接访问；「部署排除」或「迁出为独立仓库/submodule」尚未决定，本次不做。

## 静态资源缓存策略
- Cloudflare Pages 对 `.js` 文件**硬编码 `Cache-Control: max-age=14400`（4 小时）**，`_headers` 无法覆盖（同时额外注入 nosniff 导致重复）；`.css`/`.json` 的 `_headers` Cache-Control 可正常生效（`/css/*`=86400、`/data/*.json`=3600）。traesite（server.js）为 no-cache。
- 破缓存方案：静态资源引用加 `?v=<内容哈希>`（新 URL 不命中缓存）。版本号**跟随资产内容**（SHA-256 前 8 位，逐资产独立），资产未变则 URL 不变、零改动，只有引用已变资产的 HTML 才更新版本号。
- 自动化：`scripts/bump-asset-version.js` 扫描全站 HTML 的 `?v=` 引用并按资产内容哈希替换；`.githooks/pre-commit` 钩子（`core.hooksPath=.githooks`）每次 commit 自动执行，无需手动维护版本号。
- 注意：新克隆仓库需先执行 `git config core.hooksPath .githooks`；`.gitattributes` 强制 `.githooks/*` 用 LF 行尾。

## API 架构
- 聊天：`POST /api/chat`（body `{ messages, level, user_id, feedback_type, page_url, attachments }`）→ DeepSeek `deepseek-v4-flash`，L1-L4 分层 System Prompt + 反馈 SOP；`[HELP:QUERY]` 前缀触发网站使用手册 RAG（检索手册分节注入提示词，返回 `_helpSources` 来源）
- 亲子对话：`POST /api/family_chat`
- 亲子进度：`api/family_progress.js`
- 元数据版本：`functions/api/metadata-version.js`
- 安全：`DEEPSEEK_API_KEY` 仅存平台环境变量，前端无 Token

## 简体→繁体（古版竖排）
- 竖排古版**运行时简→繁**，今文横排**保持原文简体**（外挂增强，localStorage 记忆，零服务端）
- `js/s2t-data.js` 自动生成（约 253 对差异字 + 「不谷→不穀」词组特例，二义字按王弼本语境定字）
- 数据源：`scripts/make-s2t-data.js`（MAP）+ `scripts/s2t-known-same.txt`（同形快照）

### 改动原文后的复查流程（必须执行）
改动了 `chapters/*.html` 中 `<div class="original-text">` 的原文后：
1. `npm run s2t:check` — 检查「新增未审核」的字
2. 有新增字 → 简体转繁体补进 `make-s2t-data.js` 的 MAP；同形字执行 `npm run s2t:accept`
3. `npm run s2t` — 重新生成 `js/s2t-data.js` 并核验第一章预览

## 分支管理
`main` 单分支开发，无 master/main 拆分。提交前遵循「版本控制约定」。

## 版本控制约定
每次提交前：
1. 读取 `PROJECT_CONTEXT.md`，与本地实际状态比较
2. 如有冲突（文件缺失、接口变更、架构调整），提示用户处理
3. 无冲突则提交，提交后更新 `PROJECT_CONTEXT.md` 相关条目
4. 本地 commit 可自行执行；git push 须经用户确认后再执行

## 待办 / 已完成 工作流
- 新任务 → 先加入 **待办** 列表
- 完成 → 移入 **已完成**，标注编号、根因/修复/文件
- 更新 `PROJECT_CONTEXT.md` 时检查待办中是否有已完成项一体移动

## 已完成
### 1. 古版竖排展示（外挂增强）
- **实现**：`writing-mode: vertical-rl` 从右向左铺列；「古版·竖排 ⇄ 今文·横排」切换，localStorage 记忆
- **文件**：`js/original-vintage.js`、`css/original-vintage.css`、`scripts/inject-original-vintage.js`

### 2. 竖排繁体转换
- **实现**：竖排视图运行时简→繁，253 对差异字 + 「不谷→不穀」特例；二义字（后/发/复/谷/不谷 等）按王弼本语境定字；横排原文保持简体
- **文件**：`js/s2t-data.js`（生成）、`scripts/make-s2t-data.js`（源）、`js/original-vintage.js`（接入）

### 3. 简繁检查流程固化
- **实现**：`make-s2t-data.js` 三模式（生成 / `--check` / `--accept-same`）+ 同形字快照 `s2t-known-same.txt`；新增 npm scripts `s2t` / `s2t:check` / `s2t:accept`
- **文件**：`scripts/make-s2t-data.js`、`scripts/s2t-known-same.txt`、`package.json`、`AGENTS.md`（第六节）

### 4. 同步部署（古版竖排 + 繁体转换）
- **实现**：古版竖排 + 繁体转换改动已 `git commit` + `push`（commit `3087f6a`），Cloudflare Pages 已同步部署
- **状态**：完成

### 5. 用户反馈功能（反馈 SOP + 图片上传 + 飞书落库）
- **实现**：报错/建议/帮助三类反馈 SOP（逐轮问答 → 汇总确认 → 询问是否加图 → 用户确认后弹独立上传窗 → 自动继续提交）；前端关键词驱动触发弹窗（不依赖 AI 技术标记）；反馈数据落库飞书多维表格，反馈 ID 按 FB-YYYYMMDD-XXX 递增
- **文件**：`js/huihui-chat.js`、`css/huihui-chat.css`、`api/_shared/system-prompt.js`、`api/_shared/feishu-bitable.js`、`functions/api/chat.js`、`api/chat.js`、`server.js`

### 6. 反馈功能修复（落库 / 弹窗 / 缓存）
- **实现**：修正 FEISHU_TABLE_ID 拼写错误（TableIdNotFound）；修复上传弹窗点击误关聊天面板（feedback_type 丢失）；资源引用加版本号 `?v=` 破除 Cloudflare 4 小时缓存（105 个 HTML）
- **文件**：`_headers`、全部 `*.html`、`js/huihui-chat.js`

### 7. 反馈部署流程固化
- **实现**：新增 traesite（aidaode.traesite.cn）作为灰度先行验证环境，发布流程改为「traesite 验证通过 → 本地 commit → 用户确认后 git push 同步 hui-skill.org」
- **状态**：完成

### 8. 网站使用手册（RAG 帮助）
- **实现**：新增 help.html 使用手册页（10 节手册 + 复用悬浮聊天做 RAG 助手）；手册内容单一数据源 data/help-manual.json，前端渲染与后端 RAG 检索共用；后端检测 [HELP:QUERY] 前缀 → 检索手册分节（关键词 + bigram 加权）→ 注入提示词 → 返回 _helpSources 来源链接；帮助页聊天隐藏 L1-L4（CSS body[data-huihui-mode="help"] + !important），普通消息自动走手册 RAG；「我要帮助」入口跳转 help.html
- **文件**：`help.html`、`css/help.css`、`data/help-manual.json`、`api/_shared/help-search.js`、`api/_shared/system-prompt.js`、`functions/api/chat.js`、`server.js`、`js/huihui-chat.js`、`css/huihui-chat.css`

### 9. 静态资源缓存策略（内容哈希版本化）
- **实现**：诊断出 Cloudflare Pages 对 `.js` 硬编码 4 小时缓存（`_headers` 无法覆盖）；版本号从「git 短 hash」升级为「资产内容哈希」（SHA-256 前 8 位，逐资产独立），资产未变零改动、只更新引用已变资产的 HTML；新增 `scripts/bump-asset-version.js` + `.githooks/pre-commit` 钩子（`core.hooksPath=.githooks`）实现提交前自动注入
- **文件**：`scripts/bump-asset-version.js`、`.githooks/pre-commit`、`.gitattributes`、`package.json`、全部 `*.html`

## 待办
- 【A 生僻字注音】方案（暂不实施，仅记录）：在 `chapters/*.html` 原文中给生僻字 / 多音易错字加拼音（`<ruby>` 标签），只注难字、不全文注音；多音字按王弼本语境定音，有争议者标注「或读 X」不抹掉考据；外挂增强实现（独立 JS/CSS + 注音数据），并纳入 s2t 复查流程。实施前需先起草「注音规约」（范围 / 多音字对照 / 争议处理 / 繁体兼容）。

## 新对话快速启动
在新对话中引用此文件即可继续开发：
> "参考 PROJECT_CONTEXT.md 继续开发 daodejing-kb"