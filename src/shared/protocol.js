/**
 * 全扩展统一消息协议（强契约、全闭环、无死常量）
 * 所有响应统一信封：{ ok: boolean, data?: any, error?: string }
 */

export const MSG = Object.freeze({
  // 数据读取与配置保存
  GET_STATE_SNAPSHOT: 'GET_STATE_SNAPSHOT',       // 拉取 profile + rules + execConfig + stats + session + onboarding
  SAVE_PROFILE: 'SAVE_PROFILE',                   // 保存/确认求职条件（同时失效旧会话）
  SAVE_RULES: 'SAVE_RULES',                       // 保存匹配规则（带冲突校验，同时失效旧会话）
  SAVE_EXEC_CONFIG: 'SAVE_EXEC_CONFIG',           // 保存执行配置（总开关、每日上限、40-80s随机间隔等）
  UPDATE_ONBOARDING: 'UPDATE_ONBOARDING',         // 更新首次风险确认 / BOSS默认招呼语确认

  // 台账、去重与回复率
  GET_RECORDS: 'GET_RECORDS',                     // 读取已沟通台账列表
  UPSERT_RECORD: 'UPSERT_RECORD',                 // 写入/更新单条台账（发送中/已发送/失败/结果未知/外部已处理）
  UPDATE_RECORD_STATUS: 'UPDATE_RECORD_STATUS',   // 更新回复状态（sent/replied/interview/rejected）
  SYNC_CHAT_REPLIES: 'SYNC_CHAT_REPLIES',         // 聊天页只读扫描到的 HR 回复批量同步（用于回复率）
  GET_STATS: 'GET_STATS',                         // 获取今日/近7天/累计沟通与回复率统计

  // 运行日志与数据运维
  GET_LOGS: 'GET_LOGS',                           // 读取运行日志
  APPEND_LOG: 'APPEND_LOG',                       // 写入一条运行日志
  CLEAR_LOGS: 'CLEAR_LOGS',                       // 仅清空运行日志（绝不动去重台账）
  CLEAR_RECORDS: 'CLEAR_RECORDS',                 // 单独清空去重台账（需显式 confirmed: true）
  EXPORT_ALL_DATA: 'EXPORT_ALL_DATA',             // 全量导出 JSON
  IMPORT_ALL_DATA: 'IMPORT_ALL_DATA',             // 全量导入校验并恢复

  // 全局单会话互斥锁与运行控制
  ACQUIRE_SESSION_LOCK: 'ACQUIRE_SESSION_LOCK',   // 申请全局单会话锁
  HEARTBEAT_SESSION: 'HEARTBEAT_SESSION',         // 会话锁心跳与状态快照更新
  RELEASE_SESSION_LOCK: 'RELEASE_SESSION_LOCK',   // 释放会话锁
  GET_SIDEPANEL_STATUS: 'GET_SIDEPANEL_STATUS',   // 查询侧边栏当前是否打开

  // SidePanel / Popup <-> Content Script 指令与实时事件
  CMD_SCAN_PAGE: 'CMD_SCAN_PAGE',                 // 触发页面只读扫描当前已加载卡片
  CMD_START_EXEC: 'CMD_START_EXEC',               // 开始持续自动滚动与打招呼
  CMD_PAUSE_EXEC: 'CMD_PAUSE_EXEC',               // 暂停执行
  CMD_RESUME_EXEC: 'CMD_RESUME_EXEC',             // 恢复执行（强制重新执行页面校验）
  CMD_STOP_EXEC: 'CMD_STOP_EXEC',                 // 停止本次执行
  CMD_EMERGENCY_STOP: 'CMD_EMERGENCY_STOP',       // 紧急停止（关闭总开关 + 停会话 + 关标识）
  CMD_HIGHLIGHT_JOB: 'CMD_HIGHLIGHT_JOB',         // 在页面滚动定位到对应职位卡片
  CMD_GET_PAGE_STATUS: 'CMD_GET_PAGE_STATUS',     // 查询当前标签页页面类型、登录态、执行态与扫描列表
  CMD_DISMISS_BLOCKER: 'CMD_DISMISS_BLOCKER',     // 收起/清空内容脚本内存中的阻断或紧急停止告警态

  // Background -> Content / SidePanel 推送通知
  EVT_SIDEPANEL_STATE: 'EVT_SIDEPANEL_STATE',     // 侧边栏打开/关闭实时通知
  EVT_CONFIG_UPDATED: 'EVT_CONFIG_UPDATED',       // 配置/求职条件变更广播（自动中断运行中会话）
  EVT_EXEC_UPDATE: 'EVT_EXEC_UPDATE'              // Content Script 实时推送执行进度、倒计时与职位列表给 SidePanel
});

export const PORT_NAMES = Object.freeze({
  SIDEPANEL_LIFECYCLE: 'bja_sidepanel_lifecycle'
});

export function ok(data = null) {
  return { ok: true, data };
}

export function fail(error) {
  return { ok: false, error: typeof error === 'string' ? error : error?.message || '未知错误' };
}

export function createMessage(type, payload = {}) {
  return { type, payload, timestamp: Date.now() };
}

/** 通用发往 Service Worker 的带轻量错误封装调用 */
export async function sendToBackground(type, payload = {}) {
  try {
    const res = await chrome.runtime.sendMessage(createMessage(type, payload));
    if (!res || typeof res.ok !== 'boolean') {
      return fail('后台无响应或响应格式异常');
    }
    return res;
  } catch (err) {
    return fail(err?.message || '无法连接扩展后台服务');
  }
}

/** 发往指定 Tab Content Script */
export async function sendToTab(tabId, type, payload = {}) {
  if (typeof tabId !== 'number') return fail('无效的标签页 ID');
  try {
    const res = await chrome.tabs.sendMessage(tabId, createMessage(type, payload));
    if (!res || typeof res.ok !== 'boolean') {
      return fail('当前页面未就绪，请确认已打开 BOSS 直聘页面并刷新重试');
    }
    return res;
  } catch (err) {
    return fail('当前标签页未加载助手脚本（仅支持 BOSS 直聘职位页/聊天页）');
  }
}
