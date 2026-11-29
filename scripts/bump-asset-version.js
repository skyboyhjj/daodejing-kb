/**
 * 资产版本号自动注入脚本（内容哈希版）
 * 将全站 HTML 中静态资源引用的 ?v= 版本号更新为该资源内容的 SHA-256 前 8 位，
 * 用于破除 Cloudflare Pages 对 .js/.css 的 CDN 缓存（尤其 .js 硬性 4 小时缓存）。
 *
 * 特点：版本号跟随「资产内容」而非「提交动作」——
 *       资产未变则 URL 不变（继续命中缓存），只有引用了「已变化资产」的 HTML 才会被改动。
 *
 * 用法：
 *   node scripts/bump-asset-version.js          # 更新为内容哈希
 *   node scripts/bump-asset-version.js --check  # 仅检查（不写文件）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

// 资产所在目录（用于把引用文件名解析为实际文件路径）
const ASSET_DIRS = ['css', 'js', 'data', 'assets'];

// 匹配 HTML 中的资源引用：/css/huihui-chat.css?v=xxx 或 css/help.css?v=xxx
const ASSET_REF_PATTERN = /([\w.-]+\.(?:css|js))\?v=[0-9A-Za-z]+/g;

/**
 * 递归收集 HTML 文件
 */
function collectHtmlFiles(dir, out) {
    out = out || [];
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
        return out;
    }
    for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            collectHtmlFiles(full, out);
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
            out.push(full);
        }
    }
    return out;
}

/**
 * 将引用文件名（如 huihui-chat.css）解析为仓库内实际文件路径
 */
function findAssetFile(name) {
    for (const dir of ASSET_DIRS) {
        const p = path.join(ROOT, dir, name);
        if (fs.existsSync(p)) return p;
    }
    return null;
}

/**
 * 计算文件内容 SHA-256 前 8 位
 */
function contentHash(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
}

/**
 * 计算每个 HTML 需要的改动（不写文件），返回 { changes, changedRefs, hashCache }
 */
function computeChanges(files) {
    const hashCache = {};
    const changes = [];
    let changedRefs = 0;

    for (const file of files) {
        const content = fs.readFileSync(file, 'utf-8');
        let fileChanged = false;
        const updated = content.replace(ASSET_REF_PATTERN, function (match, name) {
            const assetFile = findAssetFile(name);
            if (!assetFile) return match;
            if (!hashCache[name]) hashCache[name] = contentHash(assetFile);
            const newRef = name + '?v=' + hashCache[name];
            if (newRef !== match) {
                fileChanged = true;
                changedRefs++;
            }
            return newRef;
        });
        if (fileChanged) changes.push({ file, updated });
    }

    return { changes, changedRefs, hashCache };
}

// ── 入口 ──
const files = collectHtmlFiles(ROOT);
const isCheck = process.argv.includes('--check');
const { changes, changedRefs, hashCache } = computeChanges(files);

console.log('[bump-asset-version] 资产内容哈希:');
for (const name of Object.keys(hashCache)) {
    console.log('  ' + name.padEnd(20) + '-> ' + hashCache[name]);
}
if (Object.keys(hashCache).length === 0) {
    console.log('  (未发现带 ?v= 的资源引用)');
}

if (isCheck) {
    console.log('[bump-asset-version] --check 模式，不写文件');
    console.log('[bump-asset-version] 待更新文件数: ' + changes.length);
    console.log('[bump-asset-version] 待更新引用数: ' + changedRefs);
} else {
    for (const c of changes) {
        fs.writeFileSync(c.file, c.updated, 'utf-8');
    }
    console.log('[bump-asset-version] 已更新文件数: ' + changes.length + '/' + files.length);
    console.log('[bump-asset-version] 已更新引用数: ' + changedRefs);
}
