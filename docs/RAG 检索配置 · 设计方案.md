# RAG 检索配置 · 设计方案

**版本**：v1.0
**日期**：2026-11-30
**设计依据**：《慧惠数字生命 · 最高产品宪法》v2.1.0

---

## 一、功能定位

将 RAG 检索的**停用词、同义词、权重**从代码中外部化到配置文件，并提供**可视化管理页**，实现「改配置不动代码」。同时引入**领域（Domain）+ 语境（Context）**分层，适应不同业务场景与用户层级的检索差异。

---

## 二、领域与语境分层

### 2.1 领域 Domain —— 业务场景，决定语料库

| ID | 领域 | 语料来源 | 状态 |
|:---|:---|:---|:---|
| `site-help` | 网站使用手册 | `help-manual.json`（10 节） | ✅ 已实现 |
| `daodejing` | 道德经正文/概念 | `search-index.json`（81 章 + 17 概念） | 待接入 |
| `feedback` | 反馈引导 | 反馈 SOP 规则 | 待接入 |

### 2.2 语境 Context —— 认知层级，决定检索策略微调

映射站点 L1-L4 认知分层：

| ID | 语境 | 对应层级 | 检索策略差异 |
|:---|:---|:---|:---|
| `child` | 儿童/亲子 | L1 白话 | 停用词更口语、同义词偏儿童用语、概念权重↑ |
| `learner` | 学习者 | L2 精读 | 默认均衡 |
| `practitioner` | 实践者 | L3 应用 | 应用/操作类权重↑ |
| `researcher` | 研究者 | L4 学术 | 正文/考据权重↑、标题权重↓ |

> 当前 `site-help` 仅用默认语境；接入 `daodejing` 领域后语境差异才会真正生效。

### 2.3 合并规则

「领域默认 → 语境覆盖」：
- **停用词**：语境整表覆盖（非累加）
- **同义词**：逐项合并（语境覆盖同键）
- **权重**：逐项合并（语境覆盖同键）

---

## 三、配置文件：`data/rag-config.json`

```json
{
  "version": 1,
  "defaultDomain": "site-help",
  "domains": {
    "site-help": {
      "name": "网站使用手册",
      "stopwords": ["怎么", "如何", "请问", "……"],
      "synonyms": { "搜": "搜索", "小孩": "儿童", "……" },
      "weights": {
        "keywordTitle": 12,
        "keywordBody": 8,
        "titleExact": 20,
        "bigramTitle": 3,
        "bigramBody": 1
      },
      "contexts": {
        "child": { "stopwords": [], "synonyms": {}, "weights": {} }
      }
    }
  }
}
```

**权重字段含义**：

| 字段 | 含义 |
|:---|:---|
| `keywordTitle` | 关键词命中标题 |
| `keywordBody` | 关键词命中正文 |
| `titleExact` | 标题整句命中 |
| `bigramTitle` | 标题 bigram 命中 |
| `bigramBody` | 正文 bigram 命中 |

---

## 四、检索逻辑接入

| 层 | 文件 | 改动 |
|:---|:---|:---|
| ESM | `api/_shared/help-search.js` | `resolveConfig()` 解析领域+语境；`searchHelpManual(query, limit, domainId, contextId)` 读取配置 |
| CommonJS | `server.js` | `resolveRagConfig()` + `helpSearchManual()` 内联副本同步 |

配置缺失时回退到 `DEFAULT_WEIGHTS`（空停用词/同义词），保证不因配置损坏而崩溃。

---

## 五、可视化管理页：`rag-admin.html`

| 功能 | 说明 |
|:---|:---|
| 领域/语境切换 | 下拉选择 domain + context（含「+ 新增语境」） |
| 停用词编辑 | 标签式增删 |
| 同义词编辑 | 表格（口语词 → 规范词）增删改 |
| 权重编辑 | 数字输入（5 个权重字段） |
| JSON 预览 | 实时预览完整配置 |
| 导出/复制 | 下载 `rag-config.json` 或复制到剪贴板 |
| 从文件加载 | 支持离线加载本地 JSON |

---

## 六、更新机制（Git 部署式）

⚠️ 约束：traesite 与 Cloudflare 文件系统均为**只读**，配置无法运行时写回。

采用 **Git 部署式**：

```
编辑 rag-admin.html → 导出 rag-config.json
  → 替换 data/rag-config.json → git commit → 部署
```

预留「飞书存储式」数据源切换接口（配置读取层抽象），后续需要「改完即时生效」时接入飞书多维表格作为配置存储。

---

## 七、验收标准

- [ ] `data/rag-config.json` 为停用词/同义词/权重的唯一来源
- [ ] `searchHelpManual` 支持 `domainId` / `contextId` 参数
- [ ] 领域默认 + 语境覆盖的合并规则正确
- [ ] rag-admin.html 可编辑并导出合法 JSON
- [ ] 配置损坏时检索回退默认、不崩溃
