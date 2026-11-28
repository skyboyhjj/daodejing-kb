/**
 * 慧惠 — Vercel Serverless Function
 * POST /api/upload-image → 上传反馈图片到飞书云空间，返回 file_token
 */
import { uploadImageToFeishu } from './_shared/feishu-bitable.js';

var ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
var MAX_BYTES = 5 * 1024 * 1024; // 5MB

// base64 → Uint8Array（运行时无关，不用 Node Buffer）
function base64ToUint8Array(base64) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    var config = {
        appId: process.env.FEISHU_APP_ID,
        appKey: process.env.FEISHU_APP_KEY,
        baseId: process.env.FEISHU_BASE_ID
    };
    if (!config.appId || !config.appKey) {
        return res.status(500).json({ error: '飞书应用凭证未配置' });
    }

    try {
        var body = req.body || {};
        var filename = body.filename || 'image.jpg';
        var mime = body.mime || '';
        var dataBase64 = body.data || '';

        if (ALLOWED_MIME.indexOf(mime) === -1) {
            return res.status(400).json({ error: '仅支持 jpg / png / webp / gif 图片' });
        }
        if (!dataBase64) {
            return res.status(400).json({ error: '缺少图片数据' });
        }

        var bytes;
        try {
            bytes = base64ToUint8Array(dataBase64);
        } catch (e) {
            return res.status(400).json({ error: '图片数据格式错误' });
        }

        if (bytes.length > MAX_BYTES) {
            return res.status(400).json({ error: '图片不能超过 5MB' });
        }

        var fileToken = await uploadImageToFeishu(filename, mime, bytes, config);
        return res.status(200).json({ file_token: fileToken });
    } catch (err) {
        console.error('[Feedback] 图片上传失败:', err.message);
        return res.status(500).json({ error: '图片上传失败: ' + err.message });
    }
}
