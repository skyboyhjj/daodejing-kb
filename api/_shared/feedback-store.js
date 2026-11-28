/**
 * 慧惠 反馈数据存储 — 规范定义
 * 这是反馈数据的唯一存储入口。
 *
 * Phase 1: console.log 临时存储（已完成）
 * Phase 3: 接入飞书 Bitable 持久化存储（已实现，见 feishu-bitable.js）
 *
 * 使用者:
 *   api/chat.js             — 反馈确认时调用 saveFeedback()
 *   functions/api/chat.js   — 反馈确认时调用 saveFeedback()
 *   api/admin/feedback.js   — 管理后台调用 listFeedback() / updateFeedback()（预留）
 */
import { buildFeedbackFields, appendFeedbackRecord, getNextFeedbackId } from './feishu-bitable.js';

/**
 * 保存反馈记录到飞书多维表格
 * @param {object} ctx - { messages, feedbackType, aiContent, userId, pageUrl, attachments, config }
 *   config: { appId, appKey, baseId, tableId }
 * @returns {object} { id, record }
 */
export async function saveFeedback(ctx) {
    var id;
    try {
        id = await getNextFeedbackId(ctx.config);
    } catch (e) {
        console.warn('[Feedback] 获取反馈序号失败，回退时间戳ID:', e.message);
    }

    var fields = buildFeedbackFields(
        ctx.messages,
        ctx.feedbackType,
        ctx.aiContent,
        ctx.userId,
        ctx.pageUrl,
        ctx.attachments,
        id
    );

    try {
        var result = await appendFeedbackRecord(fields, ctx.config);
        console.log('[Feedback] 已写入飞书多维表格:', fields['反馈ID']);
        return { id: fields['反馈ID'], record: result };
    } catch (err) {
        // 兜底：写入彻底失败时，用结构化日志保留完整数据，便于人工补录
        console.error('[Feedback] 写入飞书多维表格失败（已重试），进入兜底记录:', err.message);
        console.log('[Feedback-FALLBACK] ' + JSON.stringify(fields));
        console.log('[Feedback-FALLBACK-ERROR] ' + (err && err.stack ? err.stack : String(err)));
        throw err;
    }
}

/**
 * 查询反馈列表（预留接口，Phase 3 实现）
 */
export async function listFeedback(options) {
    // Phase 3: 接入数据库查询
    console.log('[FeedbackStore] listFeedback 暂未实现');
    return [];
}

/**
 * 更新反馈状态（预留接口，Phase 3 实现）
 */
export async function updateFeedback(id, updates) {
    // Phase 3: 接入数据库更新
    console.log('[FeedbackStore] updateFeedback 暂未实现, id=' + id);
    return null;
}
