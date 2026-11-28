/**
 * 慧惠 — Cloudflare Pages Functions
 * POST /api/upload-image → 上传反馈图片到飞书云空间，返回 file_token
 */
import { uploadImageToFeishu } from '../../api/_shared/feishu-bitable.js';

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

export async function onRequest(context) {
    const { request, env } = context;

    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method not allowed' }), {
            status: 405,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }

    var config = {
        appId: env.FEISHU_APP_ID,
        appKey: env.FEISHU_APP_KEY,
        baseId: env.FEISHU_BASE_ID
    };
    if (!config.appId || !config.appKey) {
        return new Response(JSON.stringify({ error: '飞书应用凭证未配置' }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }

    try {
        var body = await request.json();
        var filename = body.filename || 'image.jpg';
        var mime = body.mime || '';
        var dataBase64 = body.data || '';

        if (ALLOWED_MIME.indexOf(mime) === -1) {
            return new Response(JSON.stringify({ error: '仅支持 jpg / png / webp / gif 图片' }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
            });
        }
        if (!dataBase64) {
            return new Response(JSON.stringify({ error: '缺少图片数据' }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
            });
        }

        var bytes;
        try {
            bytes = base64ToUint8Array(dataBase64);
        } catch (e) {
            return new Response(JSON.stringify({ error: '图片数据格式错误' }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
            });
        }

        if (bytes.length > MAX_BYTES) {
            return new Response(JSON.stringify({ error: '图片不能超过 5MB' }), {
                status: 400,
                headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
            });
        }

        var fileToken = await uploadImageToFeishu(filename, mime, bytes, config);
        return new Response(JSON.stringify({ file_token: fileToken }), {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    } catch (err) {
        console.error('[Feedback] 图片上传失败:', err.message);
        return new Response(JSON.stringify({ error: '图片上传失败: ' + err.message }), {
            status: 500,
            headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
        });
    }
}
