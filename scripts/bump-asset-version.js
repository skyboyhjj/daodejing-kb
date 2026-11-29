/**
 * 资产版本号自动注入脚本
 * 将全站 HTML 中静态资源引用的 ?v= 版本号统一更新为当前 git 短 hash，
 * 用于破除 Cloudflare Pages 对 .js/.css 的 CDN 缓存（尤其 .js 硬性 4 小时缓存）。
 *
 * 用法：
 *   node scripts/bump-asset-version.js          # 更新为 git 短 hash
 *   node scripts/bump-asset-version.js --check  # 仅检查（不写文件），返回 0/1
 *
 * 部署前自动执行（见 project_memory 流程约定）。
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

/**
 * 获取版本号：git 短 hash，非 git 环境回退到北京时间日期字符串
 */
function getVersion() {
    try {
        const hash = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf-8' }).trim();
        if (hash) return hash;
    } catch (e) {
        // 非 git 环境，回退到日期
    }
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}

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

const VERSION_PATTERN = /(\?v=)[0-9A-Za-z]+/g;

function bump(files, version) {
    let changed = 0;
    for (const file of files) {
        const content = fs.readFileSync(file, 'utf-8');
        const updated = content.replace(VERSION_PATTERN, '$1' + version);
        if (updated !== content) {
            fs.writeFileSync(file, updated, 'utf-8');
            changed++;
        }
    }
    return changed;
}

// ── 入口 ──
const version = getVersion();
const files = collectHtmlFiles(ROOT);
const isCheck = process.argv.includes('--check');

if (isCheck) {
    // 检查模式：统计若执行会改动的文件数，不写文件
    let pending = 0;
    for (const file of files) {
        const content = fs.readFileSync(file, 'utf-8');
        if (VERSION_PATTERN.test(content)) pending++;
    }
    console.log(`[bump-asset-version] 版本号: ${version}`);
    console.log(`[bump-asset-version] 待更新文件数: ${pending}`);
    process.exit(0);
}

const changed = bump(files, version);
console.log(`[bump-asset-version] 版本号: ${version}`);
console.log(`[bump-asset-version] 已更新文件数: ${changed}/${files.length}`);
