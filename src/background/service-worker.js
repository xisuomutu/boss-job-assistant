/**
 * 后台协调器（Manifest V3 Service Worker，ESM）
 * 核心职责：
 * 1. 全量 MSG 路由与严格串行 Promise 写队列（防并发写覆盖）
 * 2. 全局单会话互斥锁（120s TTL 防僵尸 + 启动/重启将遗留 sending 转为 unknown_result 绝不续发）
 * 3. PORT_NAMES.SIDEPANEL_LIFECYCLE 侧边栏生命周期追踪，断开即广播 EVT_SIDEPANEL_STATE { open: false } 秒停执行
 * 4. 配置/条件保存自动失效运行中会话并广播 EVT_CONFIG_UPDATED
 * 5. SYNC_CHAT_REPLIES 将聊天页只读扫描到的 HR 回复升级本地 sent -> replied（不存储私密聊天正文）
 * 6. 实时更新扩展图标角标与按 logRetentionDays 清理过期日志（绝不动 RECORDS）
 */

import {
  EXEC_STATUS,
  HARD_LIMITS,
  JOB_STATUS,
  STORAGE_KEYS
} from '../shared/constants.js';
import {
  MSG,
  PORT_NAMES,
  createMessage,
  fail,
  ok
} from '../shared/protocol.js';
import { createStorageAdapter } from '../shared/storage.js';
import { cleanText, formatLocalDate, generateId } from '../shared/utils.js';
import { buildJobIdentity } from '../engine/deduplicator.js';
import { sanitizeDisplaySalary } from '../engine/job-normalizer.js';
import { validateRulesConflict } from '../engine/matcher.js';
import { computeStats } from '../engine/stats.js';

const BOSS_TAB_URL_PATTERNS = [
  'https://*.zhipin.com/*',
  'https://zhipin.com/*',
  'https://*.boss.cn/*',
  'https://boss.cn/*'
];

const VALID_RECORD_STATUSES = new Set(Object.values(JOB_STATUS));
const STALE_SENDING_GRACE_MS =
  Math.max(
    HARD_LIMITS.MODAL_CONFIRM_TIMEOUT_MS,
    HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC * 1000
  ) + 10000;

function normalizeMatchText(str) {
  return cleanText(str)
    .toLowerCase()
    .replace(/[\s·•\-_()（）【】[\]「」/\\|,，.。:：;；]+/g, '');
}

/** 创建可依赖注入的后台协调控制器（便于浏览器运行与 Node.js 单测） */
export function createBackgroundController({
  storage,
  broadcastToBossTabs = async () => {},
  broadcastRuntimeEvent = async () => {},
  updateActionBadge = async () => {},
  isTabAlive = async () => true,
  nowFn = () => Date.now()
}) {
  // 严格串行写队列，确保所有 storage 读写修改原子顺序执行
  let writeChain = Promise.resolve();
  function enqueueWrite(task) {
    const next = writeChain.then(task, task);
    writeChain = next.catch(() => {});
    return next;
  }

  // 活跃侧边栏端口表：portId -> { port, tabId, connectedAt }
  const sidePanelPorts = new Map();

  function getSidePanelStatus() {
    const activeTabIds = [];
    for (const info of sidePanelPorts.values()) {
      if (typeof info.tabId === 'number') activeTabIds.push(info.tabId);
    }
    return {
      open: sidePanelPorts.size > 0,
      count: sidePanelPorts.size,
      activeTabIds: [...new Set(activeTabIds)]
    };
  }

  async function appendLogInternal(entry = {}) {
    const now = nowFn();
    const logs = await storage.getLogs();
    const logItem = {
      id: entry.id || generateId('log'),
      timestamp: entry.timestamp || now,
      level: entry.level || 'info',
      event: cleanText(entry.event || 'general'),
      sessionId: entry.sessionId || null,
      jobKey: entry.jobKey || null,
      title: cleanText(entry.title || ''),
      company: cleanText(entry.company || ''),
      score: typeof entry.score === 'number' ? entry.score : null,
      status: entry.status || null,
      reason: cleanText(entry.reason || entry.message || ''),
      detail: entry.detail ?? null
    };
    const nextLogs = [...logs, logItem].slice(-HARD_LIMITS.MAX_LOGS_COUNT);
    await storage.saveLogs(nextLogs);
    return logItem;
  }

  async function refreshBadgeInternal(recordsMap = null, execConfig = null) {
    const [records, cfg] = await Promise.all([
      recordsMap ? Promise.resolve(recordsMap) : storage.getRecordsMap(),
      execConfig ? Promise.resolve(execConfig) : storage.getExecConfig()
    ]);
    const stats = computeStats(records, cfg, nowFn());
    await updateActionBadge(stats);
    return stats;
  }

  async function getValidSessionInternal() {
    const session = await storage.getSession();
    if (!session) return null;
    const now = nowFn();
    const lastBeat = Number(session.lastHeartbeatAt || session.startedAt || 0);
    if (now - lastBeat >= HARD_LIMITS.SESSION_LOCK_TTL_MS) {
      await storage.saveSession(null);
      return null;
    }
    if (typeof session.tabId === 'number') {
      const alive = await isTabAlive(session.tabId);
      if (!alive) {
        await storage.saveSession(null);
        return null;
      }
    }
    return session;
  }

  /**
   * 启动 / SW 重启恢复：
   * - forceAllSending = true（扩展重装/浏览器冷启动）：无条件将所有 sending 转为 unknown_result 并清锁
   * - forceAllSending = false（SW 休眠唤醒）：清理过期锁，并将无有效锁或超时的 sending 转为 unknown_result
   * - 顺带按 logRetentionDays 裁剪过期运行日志（绝不动 RECORDS）
   */
  async function recoverOnStartup(forceAllSending = false) {
    return enqueueWrite(async () => {
      const now = nowFn();
      let activeSession = await storage.getSession();

      if (forceAllSending) {
        if (activeSession) {
          await storage.saveSession(null);
          activeSession = null;
        }
      } else {
        activeSession = await getValidSessionInternal();
      }

      const recordsMap = await storage.getRecordsMap();
      let recoveredCount = 0;

      for (const [key, rec] of Object.entries(recordsMap)) {
        if (!rec || rec.status !== JOB_STATUS.SENDING) continue;
        const ageMs = now - Number(rec.updatedAt || rec.createdAt || 0);
        if (forceAllSending || !activeSession || ageMs > STALE_SENDING_GRACE_MS) {
          recordsMap[key] = {
            ...rec,
            status: JOB_STATUS.UNKNOWN_RESULT,
            updatedAt: now,
            reason:
              '后台重启或中断时发现未确认的发送中记录，已自动标记为结果未知（禁止自动重发）'
          };
          recoveredCount += 1;
        }
      }

      if (recoveredCount > 0) {
        await storage.saveRecordsMap(recordsMap);
        await appendLogInternal({
          level: 'warn',
          event: 'startup_recovery',
          status: JOB_STATUS.UNKNOWN_RESULT,
          reason: `启动恢复：已将 ${recoveredCount} 条遗留发送中记录转为结果未知（绝不自动续发）`
        });
      }

      const execConfig = await storage.getExecConfig();
      await storage.pruneExpiredLogs(execConfig.logRetentionDays);
      await refreshBadgeInternal(recordsMap, execConfig);

      return { recoveredCount };
    });
  }

  /** 侧边栏端口接入追踪 */
  function registerSidePanelPort(port) {
    const portId = generateId('sp');
    const info = { port, tabId: null, connectedAt: nowFn() };
    sidePanelPorts.set(portId, info);

    const statusNow = getSidePanelStatus();
    broadcastToBossTabs(MSG.EVT_SIDEPANEL_STATE, statusNow);

    if (port?.onMessage?.addListener) {
      port.onMessage.addListener((msg) => {
        if (msg && typeof msg.tabId === 'number') {
          info.tabId = msg.tabId;
        }
      });
    }

    if (port?.onDisconnect?.addListener) {
      port.onDisconnect.addListener(async () => {
        sidePanelPorts.delete(portId);
        const nextStatus = getSidePanelStatus();
        if (!nextStatus.open) {
          // 侧边栏已完全关闭：立刻通知所有 BOSS 页面秒停自动执行并释放会话锁
          await broadcastToBossTabs(MSG.EVT_SIDEPANEL_STATE, {
            open: false,
            count: 0,
            activeTabIds: [],
            reason: 'sidepanel_closed'
          });
          await enqueueWrite(async () => {
            const sess = await storage.getSession();
            if (sess) {
              await storage.saveSession(null);
              await appendLogInternal({
                level: 'warn',
                event: 'sidepanel_closed_stop',
                sessionId: sess.sessionId,
                reason: '检测到侧边栏关闭，已自动终止并释放运行会话锁'
              });
            }
          });
        }
      });
    }

    return portId;
  }

  /** 统一消息分发器 */
  async function handleMessage(message, sender = {}) {
    const type = message?.type;
    const payload = message?.payload && typeof message.payload === 'object' ? message.payload : {};
    if (!type) return fail('无效消息：缺少 type');

    try {
      switch (type) {
        case MSG.GET_STATE_SNAPSHOT: {
          const [profile, rules, execConfig, recordsMap, onboarding, session] = await Promise.all([
            storage.getProfile(),
            storage.getRules(),
            storage.getExecConfig(),
            storage.getRecordsMap(),
            storage.getOnboarding(),
            getValidSessionInternal()
          ]);
          const stats = computeStats(recordsMap, execConfig, nowFn());
          await updateActionBadge(stats);
          return ok({
            profile,
            rules,
            execConfig,
            stats,
            session,
            onboarding,
            recordsCount: Object.keys(recordsMap).length,
            sidePanel: getSidePanelStatus()
          });
        }

        case MSG.SAVE_PROFILE: {
          return await enqueueWrite(async () => {
            const [currentProfile, currentRules] = await Promise.all([
              storage.getProfile(),
              storage.getRules()
            ]);

            const rawCandidate = {
              ...currentProfile,
              ...payload
            };
            const normalized = storage.normalizeProfile(rawCandidate);
            normalized.notes = cleanText(normalized.notes || '').slice(0, 500);
            if (normalized.confirmed && normalized.targetPositions.length === 0) {
              return fail('请至少填写 1 个目标岗位关键词后再确认生效');
            }

            // 用未钳位的薪资做倒挂校验，再与规则做冲突校验
            const conflictCheck = validateRulesConflict(
              {
                ...normalized,
                minSalaryK: payload.minSalaryK ?? normalized.minSalaryK,
                maxSalaryK: payload.maxSalaryK ?? normalized.maxSalaryK
              },
              currentRules
            );
            if (!conflictCheck.valid) {
              return fail(conflictCheck.errors.join('；'));
            }

            normalized.version = (Number(currentProfile.version) || 0) + 1;
            const saved = await storage.saveProfile(normalized);

            // 保存条件后自动失效当前运行会话
            const oldSession = await storage.getSession();
            if (oldSession) {
              await storage.saveSession(null);
            }

            await appendLogInternal({
              level: 'info',
              event: 'profile_saved',
              reason: `已保存求职条件（v${saved.version}，${saved.confirmed ? '已确认生效' : '草稿'}）`
            });

            const evtPayload = {
              reason: 'profile_updated',
              profile: saved,
              invalidateSession: true
            };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);

            return ok({
              profile: saved,
              warnings: conflictCheck.warnings,
              sessionInvalidated: Boolean(oldSession)
            });
          });
        }

        case MSG.SAVE_RULES: {
          return await enqueueWrite(async () => {
            const [currentProfile, currentRules] = await Promise.all([
              storage.getProfile(),
              storage.getRules()
            ]);

            // 合并嵌套结构但先保留原始输入值，确保冲突/全0权重/阈值倒挂校验不被提前钳位掩盖
            const candidateRules = {
              enableBuiltinPositionAliases:
                payload.enableBuiltinPositionAliases !== undefined
                  ? Boolean(payload.enableBuiltinPositionAliases)
                  : currentRules.enableBuiltinPositionAliases,
              weights: { ...currentRules.weights, ...(payload.weights || {}) },
              required: { ...currentRules.required, ...(payload.required || {}) },
              exclude: { ...currentRules.exclude, ...(payload.exclude || {}) },
              thresholds: { ...currentRules.thresholds, ...(payload.thresholds || {}) },
              customAliases: {
                positions: payload.customAliases?.positions ?? currentRules.customAliases.positions,
                skills: payload.customAliases?.skills ?? currentRules.customAliases.skills,
                cities: payload.customAliases?.cities ?? currentRules.customAliases.cities
              }
            };

            const conflictCheck = validateRulesConflict(currentProfile, candidateRules);
            if (!conflictCheck.valid) {
              return fail(conflictCheck.errors.join('；'));
            }

            const saved = await storage.saveRules(candidateRules);

            const oldSession = await storage.getSession();
            if (oldSession) {
              await storage.saveSession(null);
            }

            await appendLogInternal({
              level: 'info',
              event: 'rules_saved',
              reason: '已保存匹配规则并失效旧运行会话'
            });

            const evtPayload = {
              reason: 'rules_updated',
              rules: saved,
              invalidateSession: true
            };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);

            return ok({
              rules: saved,
              warnings: conflictCheck.warnings,
              sessionInvalidated: Boolean(oldSession)
            });
          });
        }

        case MSG.SAVE_EXEC_CONFIG: {
          return await enqueueWrite(async () => {
            const current = await storage.getExecConfig();
            const payloadKeys = Object.keys(payload);
            const isThemeOnlyUpdate = payloadKeys.length === 1 && payloadKeys[0] === 'uiTheme';
            const mergedInput = { ...current, ...payload };

            if (
              !isThemeOnlyUpdate &&
              payload.masterEnabled === true &&
              (!mergedInput.riskAcknowledged || !mergedInput.bossGreetingConfirmed)
            ) {
              return fail('请先在侧边栏完成「账号风险确认」与「BOSS 默认招呼语确认」后再开启自动总开关');
            }

            const saved = await storage.saveExecConfig(mergedInput);

            if (isThemeOnlyUpdate) {
              if (saved.uiTheme !== current.uiTheme) {
                await appendLogInternal({
                  level: 'info',
                  event: 'ui_theme_changed',
                  reason: `界面主题已切换为：${saved.uiTheme}`
                });
              }
              const stats = computeStats(await storage.getRecordsMap(), saved, nowFn());
              const evtPayload = {
                reason: 'ui_theme_changed',
                execConfig: saved,
                invalidateSession: false
              };
              await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
              await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);
              return ok({ execConfig: saved, stats });
            }

            const invalidateSession = !saved.masterEnabled;
            if (invalidateSession) {
              await storage.saveSession(null);
            }

            await storage.pruneExpiredLogs(saved.logRetentionDays);
            const stats = await refreshBadgeInternal(null, saved);

            await appendLogInternal({
              level: 'info',
              event: 'exec_config_saved',
              reason: `已更新执行配置（总开关：${saved.masterEnabled ? '开启' : '关闭'}，每日上限：${saved.dailyLimit}，本次上限：${saved.sessionLimit}，冷却：${saved.minIntervalSec}~${saved.maxIntervalSec}s，空滚上限：${saved.maxEmptyScrolls}次）`
            });

            const evtPayload = {
              reason: 'exec_config_updated',
              execConfig: saved,
              invalidateSession
            };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);

            return ok({ execConfig: saved, stats });
          });
        }

        case MSG.UPDATE_ONBOARDING: {
          return await enqueueWrite(async () => {
            const [currentCfg, currentOnboarding] = await Promise.all([
              storage.getExecConfig(),
              storage.getOnboarding()
            ]);

            const hasRiskChange = typeof payload.riskAcknowledged === 'boolean';
            const hasGreetingChange = typeof payload.bossGreetingConfirmed === 'boolean';
            const hasDisclaimerChange = typeof payload.disclaimerAccepted === 'boolean';
            const hasGuideChange = typeof payload.guideViewed === 'boolean';
            const hasCompletedChange = typeof payload.completed === 'boolean';

            const nextDisclaimerAccepted = hasDisclaimerChange
              ? payload.disclaimerAccepted
              : currentOnboarding.disclaimerAccepted;

            // 后端强顺序门禁：必须先同意免责声明，才允许确认已看完使用说明
            if (payload.guideViewed === true && !nextDisclaimerAccepted) {
              return fail('请先阅读并同意免责声明后再确认使用说明');
            }

            const nextGuideViewed = nextDisclaimerAccepted
              ? hasGuideChange
                ? payload.guideViewed
                : currentOnboarding.guideViewed
              : false;

            const nextCfgInput = { ...currentCfg };
            if (hasRiskChange) {
              nextCfgInput.riskAcknowledged = payload.riskAcknowledged;
            }
            if (hasGreetingChange) {
              nextCfgInput.bossGreetingConfirmed = payload.bossGreetingConfirmed;
            }
            const execConfig =
              hasRiskChange || hasGreetingChange
                ? await storage.saveExecConfig(nextCfgInput)
                : currentCfg;

            const now = nowFn();
            const nextCompleted = hasCompletedChange
              ? payload.completed
              : hasRiskChange || hasGreetingChange
                ? Boolean(execConfig.riskAcknowledged && execConfig.bossGreetingConfirmed)
                : currentOnboarding.completed;

            const onboarding = await storage.saveOnboarding({
              completed: nextCompleted,
              completedAt: nextCompleted ? currentOnboarding.completedAt || now : null,
              disclaimerAccepted: nextDisclaimerAccepted,
              disclaimerAcceptedAt: nextDisclaimerAccepted
                ? currentOnboarding.disclaimerAcceptedAt || now
                : null,
              guideViewed: nextGuideViewed,
              guideViewedAt: nextGuideViewed ? currentOnboarding.guideViewedAt || now : null
            });

            const invalidateSession =
              (hasRiskChange || hasGreetingChange) && !execConfig.masterEnabled;
            if (invalidateSession) {
              await storage.saveSession(null);
            }

            if (nextDisclaimerAccepted && !currentOnboarding.disclaimerAccepted) {
              await appendLogInternal({
                level: 'info',
                event: 'onboarding_disclaimer_accepted',
                reason: '用户已阅读并同意首次使用免责声明'
              });
            }
            if (nextGuideViewed && !currentOnboarding.guideViewed) {
              await appendLogInternal({
                level: 'info',
                event: 'onboarding_guide_completed',
                reason: '用户已完整查看使用说明与免责声明，解锁插件正式使用'
              });
            }

            const evtPayload = {
              reason: 'onboarding_updated',
              execConfig,
              onboarding,
              invalidateSession
            };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);

            return ok({ onboarding, execConfig });
          });
        }

        case MSG.GET_RECORDS: {
          const recordsMap = await storage.getRecordsMap();
          const statusFilter = payload.status ? String(payload.status) : '';
          const search = cleanText(payload.search || '').toLowerCase();

          let list = Object.entries(recordsMap).map(([key, rec]) => ({
            ...rec,
            jobKey: rec?.jobKey || key
          }));

          if (statusFilter && statusFilter !== 'all') {
            list = list.filter((r) => r.status === statusFilter);
          }
          if (search) {
            list = list.filter((r) =>
              `${r.title || ''} ${r.company || ''} ${r.city || ''}`.toLowerCase().includes(search)
            );
          }
          list.sort((a, b) => Number(b.updatedAt || b.sentAt || 0) - Number(a.updatedAt || a.sentAt || 0));

          const limit = Number(payload.limit);
          const sliced = Number.isFinite(limit) && limit > 0 ? list.slice(0, limit) : list;
          return ok({
            records: sliced,
            recordsMap,
            total: Object.keys(recordsMap).length,
            filteredTotal: list.length
          });
        }

        case MSG.UPSERT_RECORD: {
          return await enqueueWrite(async () => {
            const rawRec = payload.record && typeof payload.record === 'object' ? payload.record : payload;
            const identity = buildJobIdentity(rawRec);
            const jobKey = cleanText(rawRec.jobKey || payload.jobKey || '') || identity.jobKey;
            const status = rawRec.status || JOB_STATUS.SENT;
            if (!VALID_RECORD_STATUSES.has(status)) {
              return fail(`无效的台账状态：${status}`);
            }

            const now = nowFn();
            const recordsMap = await storage.getRecordsMap();
            const existing = recordsMap[jobKey] || {};

            // 仅保留精简台账白名单字段，绝不写入 element / description / tags 等页面大对象，同时清理私用区乱码薪资
            const resolvedCity = cleanText(
              rawRec.city || rawRec.cityRaw || existing.city || existing.cityRaw || ''
            );
            const resolvedSalary = sanitizeDisplaySalary(
              rawRec.salaryRaw !== undefined ? rawRec.salaryRaw : existing.salaryRaw
            );
            const resolvedScore =
              typeof rawRec.score === 'number'
                ? rawRec.score
                : typeof existing.score === 'number'
                  ? existing.score
                  : null;
            const resolvedCompleteness =
              typeof rawRec.completeness === 'number'
                ? rawRec.completeness
                : typeof existing.completeness === 'number'
                  ? existing.completeness
                  : null;

            const merged = {
              jobKey,
              urlJobId: rawRec.urlJobId ?? existing.urlJobId ?? identity.urlJobId,
              domJobId: rawRec.domJobId ?? existing.domJobId ?? identity.domJobId,
              fingerprint: rawRec.fingerprint ?? existing.fingerprint ?? identity.fingerprint,
              fingerprintKey:
                rawRec.fingerprintKey ?? existing.fingerprintKey ?? identity.fingerprintKey,
              title: cleanText(rawRec.title ?? existing.title ?? ''),
              company: cleanText(rawRec.company ?? existing.company ?? ''),
              city: resolvedCity,
              salaryRaw: resolvedSalary,
              url: cleanText(rawRec.url ?? existing.url ?? ''),
              score: resolvedScore,
              completeness: resolvedCompleteness,
              status,
              reason:
                rawRec.reason !== undefined
                  ? cleanText(rawRec.reason)
                  : status === JOB_STATUS.SENT
                    ? ''
                    : existing.reason || '',
              createdAt: existing.createdAt || rawRec.createdAt || now,
              updatedAt: now
            };

            if (rawRec.sentAt || existing.sentAt) {
              merged.sentAt = rawRec.sentAt || existing.sentAt;
            }
            if (rawRec.repliedAt || existing.repliedAt) {
              merged.repliedAt = rawRec.repliedAt || existing.repliedAt;
            }
            if (rawRec.interviewAt || existing.interviewAt) {
              merged.interviewAt = rawRec.interviewAt || existing.interviewAt;
            }
            if (typeof rawRec.note === 'string') {
              merged.note = cleanText(rawRec.note).slice(0, 200);
            } else if (typeof existing.note === 'string') {
              merged.note = existing.note;
            }
            if (rawRec.replySource || existing.replySource) {
              merged.replySource = rawRec.replySource || existing.replySource;
            }

            if (status === JOB_STATUS.SENT && !merged.sentAt) {
              merged.sentAt = now;
            }
            if (status === JOB_STATUS.REPLIED && !merged.repliedAt) {
              merged.repliedAt = now;
            }
            if (status === JOB_STATUS.INTERVIEW) {
              if (!merged.repliedAt) merged.repliedAt = now;
              if (!merged.interviewAt) merged.interviewAt = now;
            }

            recordsMap[jobKey] = merged;
            await storage.saveRecordsMap(recordsMap);
            const stats = await refreshBadgeInternal(recordsMap);

            return ok({ record: merged, stats });
          });
        }

        case MSG.UPDATE_RECORD_STATUS: {
          return await enqueueWrite(async () => {
            const jobKey = cleanText(payload.jobKey || '');
            const nextStatus = payload.status;
            if (!jobKey) return fail('缺少 jobKey');
            if (!VALID_RECORD_STATUSES.has(nextStatus)) {
              return fail(`不支持的状态值：${nextStatus}`);
            }

            const recordsMap = await storage.getRecordsMap();
            const existing = recordsMap[jobKey];
            if (!existing) return fail('未找到对应的沟通台账记录');

            const now = nowFn();
            const updated = {
              ...existing,
              status: nextStatus,
              updatedAt: now
            };

            if (typeof payload.note === 'string') {
              updated.note = cleanText(payload.note).slice(0, 200);
            }

            if (nextStatus === JOB_STATUS.SENT) {
              updated.sentAt = updated.sentAt || now;
              delete updated.repliedAt;
              delete updated.interviewAt;
            } else if (nextStatus === JOB_STATUS.REPLIED) {
              updated.sentAt = updated.sentAt || existing.createdAt || now;
              updated.repliedAt = updated.repliedAt || now;
              delete updated.interviewAt;
            } else if (nextStatus === JOB_STATUS.INTERVIEW) {
              updated.sentAt = updated.sentAt || existing.createdAt || now;
              updated.repliedAt = updated.repliedAt || now;
              updated.interviewAt = updated.interviewAt || now;
            } else if (nextStatus === JOB_STATUS.REJECTED) {
              updated.sentAt = updated.sentAt || existing.createdAt || now;
            }

            recordsMap[jobKey] = updated;
            await storage.saveRecordsMap(recordsMap);
            const stats = await refreshBadgeInternal(recordsMap);

            await appendLogInternal({
              level: 'info',
              event: 'record_status_updated',
              jobKey,
              title: updated.title,
              company: updated.company,
              status: nextStatus,
              reason: `人工更新台账状态为 ${nextStatus}`
            });

            return ok({ record: updated, stats });
          });
        }

        case MSG.SYNC_CHAT_REPLIES: {
          return await enqueueWrite(async () => {
            const items = Array.isArray(payload.items) ? payload.items : [];
            const recordsMap = await storage.getRecordsMap();
            const now = nowFn();
            const updatedJobKeys = [];

            const repliedItems = items.filter((it) => it && it.hasHrReply === true);
            if (repliedItems.length > 0) {
              for (const [key, rec] of Object.entries(recordsMap)) {
                if (!rec || rec.status !== JOB_STATUS.SENT) continue;
                const recCompany = normalizeMatchText(rec.company);
                const recTitle = normalizeMatchText(rec.title);
                if (!recCompany) continue;

                const matched = repliedItems.some((item) => {
                  // 1. 优先用显式 jobId 匹配
                  const itemId = cleanText(item.jobId || '');
                  if (
                    itemId &&
                    (itemId === rec.urlJobId ||
                      itemId === rec.domJobId ||
                      `job:${itemId}` === key)
                  ) {
                    return true;
                  }
                  // 2. 公司名与职位名归一化匹配（绝不保存任何聊天文本内容）
                  const itemCompany = normalizeMatchText(item.company);
                  const itemTitle = normalizeMatchText(item.title);
                  if (!itemCompany) return false;
                  const companyMatch =
                    itemCompany === recCompany ||
                    (itemCompany.length >= 2 &&
                      recCompany.length >= 2 &&
                      (itemCompany.includes(recCompany) || recCompany.includes(itemCompany)));
                  if (!companyMatch) return false;
                  if (!itemTitle || !recTitle) return true;
                  return (
                    itemTitle === recTitle ||
                    itemTitle.includes(recTitle) ||
                    recTitle.includes(itemTitle)
                  );
                });

                if (matched) {
                  recordsMap[key] = {
                    ...rec,
                    status: JOB_STATUS.REPLIED,
                    repliedAt: rec.repliedAt || now,
                    updatedAt: now,
                    replySource: 'chat_readonly_sync'
                  };
                  updatedJobKeys.push(key);
                }
              }
            }

            if (updatedJobKeys.length > 0) {
              await storage.saveRecordsMap(recordsMap);
              await appendLogInternal({
                level: 'info',
                event: 'chat_replies_synced',
                status: JOB_STATUS.REPLIED,
                reason: `聊天页只读同步：自动将 ${updatedJobKeys.length} 条已发送记录更新为已回复`
              });
            }

            const stats = await refreshBadgeInternal(recordsMap);
            if (updatedJobKeys.length > 0) {
              await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, {
                reason: 'chat_replies_synced',
                updatedCount: updatedJobKeys.length,
                updatedJobKeys,
                stats
              });
            }

            return ok({
              updatedCount: updatedJobKeys.length,
              updatedJobKeys,
              stats
            });
          });
        }

        case MSG.GET_STATS: {
          const stats = await refreshBadgeInternal();
          return ok(stats);
        }

        case MSG.GET_LOGS: {
          const logs = await storage.getLogs();
          const level = payload.level ? String(payload.level) : '';
          const todayOnly = Boolean(payload.todayOnly);
          const dateFilter = payload.date
            ? String(payload.date).trim()
            : todayOnly
              ? formatLocalDate(nowFn())
              : '';
          let list = [...logs].reverse();
          if (dateFilter) {
            list = list.filter(
              (item) => item?.timestamp && formatLocalDate(item.timestamp) === dateFilter
            );
          }
          const scopedTotal = list.length;
          if (level && level !== 'all') {
            list = list.filter((item) => item.level === level);
          }
          const limit = Number(payload.limit);
          if (Number.isFinite(limit) && limit > 0) {
            list = list.slice(0, limit);
          }
          if (dateFilter) {
            return ok({
              logs: list,
              total: scopedTotal,
              allTotal: logs.length,
              scope: todayOnly ? 'today' : 'date',
              date: dateFilter
            });
          }
          return ok({ logs: list, total: logs.length });
        }

        case MSG.APPEND_LOG: {
          return await enqueueWrite(async () => {
            const entry = await appendLogInternal(payload);
            return ok({ entry });
          });
        }

        case MSG.CLEAR_LOGS: {
          return await enqueueWrite(async () => {
            await storage.saveLogs([]);
            return ok({ cleared: true });
          });
        }

        case MSG.CLEAR_RECORDS: {
          if (payload.confirmed !== true) {
            return fail('清空已沟通去重台账属于高风险操作，必须显式二次确认（confirmed: true）');
          }
          return await enqueueWrite(async () => {
            await storage.saveRecordsMap({});
            await appendLogInternal({
              level: 'warn',
              event: 'records_cleared',
              reason: '用户已二次确认并清空全部已沟通去重台账'
            });
            const stats = await refreshBadgeInternal({});
            return ok({ cleared: true, stats });
          });
        }

        case MSG.EXPORT_ALL_DATA: {
          const bundle = await storage.exportAll();
          return ok(bundle);
        }

        case MSG.IMPORT_ALL_DATA: {
          return await enqueueWrite(async () => {
            const bundle = payload.bundle ?? payload;
            const summary = await storage.importAll(bundle);
            await appendLogInternal({
              level: 'info',
              event: 'data_imported',
              reason: `已导入备份（台账 ${summary.recordsCount} 条，日志 ${summary.logsCount} 条，自动总开关已强制关闭）`
            });
            const stats = await refreshBadgeInternal();
            const evtPayload = { reason: 'data_imported', invalidateSession: true };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);
            return ok({ ...summary, stats });
          });
        }

        case MSG.ACQUIRE_SESSION_LOCK: {
          return await enqueueWrite(async () => {
            const [profile, execConfig, currentSession] = await Promise.all([
              storage.getProfile(),
              storage.getExecConfig(),
              getValidSessionInternal()
            ]);

            if (!execConfig.masterEnabled) {
              return fail('自动总开关未开启，禁止启动自动执行');
            }
            if (!profile.confirmed) {
              return fail('请先在侧边栏「求职条件」中确认求职条件后再启动自动执行');
            }

            const spStatus = getSidePanelStatus();
            if (!spStatus.open && payload.allowWithoutSidePanel !== true) {
              return fail('侧边栏未处于打开状态，监督模式下禁止后台静默执行');
            }

            const requestedId = cleanText(payload.sessionId || '') || generateId('sess');
            const tabId = typeof payload.tabId === 'number' ? payload.tabId : sender?.tab?.id ?? null;

            if (currentSession && currentSession.sessionId !== requestedId) {
              return fail('已有其他 BOSS 标签页正在运行自动任务，全局同时仅允许单会话执行');
            }

            const now = nowFn();
            const session = {
              sessionId: requestedId,
              tabId,
              url: cleanText(payload.url || sender?.tab?.url || ''),
              status: EXEC_STATUS.RUNNING,
              profileVersion: profile.version,
              startedAt: now,
              lastHeartbeatAt: now
            };

            await storage.saveSession(session);
            await appendLogInternal({
              level: 'info',
              event: 'session_started',
              sessionId: requestedId,
              reason: `获取全局单会话互斥锁成功（Tab ${tabId ?? '未知'}）`
            });

            return ok({ session });
          });
        }

        case MSG.HEARTBEAT_SESSION: {
          return await enqueueWrite(async () => {
            const sessionId = cleanText(payload.sessionId || '');
            if (!sessionId) return fail('缺少 sessionId');

            const current = await getValidSessionInternal();
            if (!current || current.sessionId !== sessionId) {
              return fail('当前会话锁已失效或已被其他操作终止');
            }

            const execConfig = await storage.getExecConfig();
            if (!execConfig.masterEnabled) {
              await storage.saveSession(null);
              return fail('自动总开关已关闭，会话已终止');
            }

            const updated = {
              ...current,
              status: payload.status || current.status,
              lastHeartbeatAt: nowFn(),
              progress: payload.progress ?? current.progress ?? null
            };
            await storage.saveSession(updated);
            return ok({
              session: updated,
              sidePanelOpen: sidePanelPorts.size > 0
            });
          });
        }

        case MSG.RELEASE_SESSION_LOCK: {
          return await enqueueWrite(async () => {
            const sessionId = cleanText(payload.sessionId || '');
            const current = await storage.getSession();
            if (!current || !sessionId || current.sessionId === sessionId) {
              await storage.saveSession(null);
              if (current) {
                await appendLogInternal({
                  level: 'info',
                  event: 'session_released',
                  sessionId: current.sessionId,
                  reason: cleanText(payload.reason || '正常释放会话锁')
                });
              }
            }
            return ok({ released: true });
          });
        }

        case MSG.GET_SIDEPANEL_STATUS: {
          return ok(getSidePanelStatus());
        }

        case MSG.CMD_EMERGENCY_STOP: {
          return await enqueueWrite(async () => {
            const currentCfg = await storage.getExecConfig();
            const savedCfg = await storage.saveExecConfig({
              ...currentCfg,
              masterEnabled: false
            });
            const oldSess = await storage.getSession();
            await storage.saveSession(null);

            await appendLogInternal({
              level: 'warn',
              event: 'emergency_stop',
              sessionId: oldSess?.sessionId || null,
              reason: '触发紧急停止：已关闭自动总开关、终止会话并通知所有 BOSS 页面停机'
            });

            await broadcastToBossTabs(MSG.CMD_EMERGENCY_STOP, {
              reason: 'emergency_stop'
            });
            const evtPayload = {
              reason: 'emergency_stop',
              execConfig: savedCfg,
              invalidateSession: true
            };
            await broadcastToBossTabs(MSG.EVT_CONFIG_UPDATED, evtPayload);
            await broadcastRuntimeEvent(MSG.EVT_CONFIG_UPDATED, evtPayload);

            return ok({ stopped: true, execConfig: savedCfg });
          });
        }

        case MSG.EVT_EXEC_UPDATE: {
          // Content Script 广播实时进度：顺带返回成功避免未消费告警，同时通知所有已连接的侧边栏端口
          for (const { port } of sidePanelPorts.values()) {
            try {
              port?.postMessage?.(createMessage(MSG.EVT_EXEC_UPDATE, payload));
            } catch {
              // 忽略已断开端口
            }
          }
          return ok({ received: true });
        }

        default:
          return fail(`未识别的后台消息类型：${type}`);
      }
    } catch (err) {
      if (type !== MSG.APPEND_LOG) {
        try {
          await enqueueWrite(() =>
            appendLogInternal({
              level: 'error',
              event: 'sw_message_error',
              reason: err?.message || '后台处理异常',
              detail: {
                msgType: type || null,
                stack: String(err?.stack || '').slice(0, 400)
              }
            })
          );
        } catch {
          // 忽略二级日志异常
        }
      }
      return fail(err?.message || '后台处理异常');
    }
  }

  return {
    enqueueWrite,
    recoverOnStartup,
    registerSidePanelPort,
    getSidePanelStatus,
    handleMessage
  };
}

// ================== Chrome MV3 Service Worker 绑定 ==================

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.storage?.local) {
  const storage = createStorageAdapter(chrome.storage.local);

  async function broadcastToBossTabs(type, payload) {
    if (!chrome.tabs?.query) return;
    try {
      const tabs = await chrome.tabs.query({ url: BOSS_TAB_URL_PATTERNS });
      const msg = createMessage(type, payload);
      await Promise.allSettled(
        tabs
          .filter((tab) => typeof tab.id === 'number')
          .map((tab) => chrome.tabs.sendMessage(tab.id, msg))
      );
    } catch {
      // 忽略无可用标签页时的错误
    }
  }

  async function broadcastRuntimeEvent(type, payload) {
    try {
      await chrome.runtime.sendMessage(createMessage(type, payload));
    } catch {
      // 无打开的 Popup / SidePanel / Options 页面时会抛出无接收端错误，安全忽略
    }
  }

  async function updateActionBadge(stats) {
    if (!chrome.action?.setBadgeText) return;
    try {
      const count = stats?.today?.greetedCount || 0;
      const limit = stats?.today?.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT;
      await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
      if (chrome.action.setBadgeBackgroundColor) {
        const color = count >= limit ? '#d97706' : '#0e7490';
        await chrome.action.setBadgeBackgroundColor({ color });
      }
    } catch {
      // 忽略角标更新异常
    }
  }

  async function isTabAlive(tabId) {
    if (!chrome.tabs?.get) return true;
    try {
      await chrome.tabs.get(tabId);
      return true;
    } catch {
      return false;
    }
  }

  const controller = createBackgroundController({
    storage,
    broadcastToBossTabs,
    broadcastRuntimeEvent,
    updateActionBadge,
    isTabAlive
  });

  // 监听侧边栏生命周期长连接
  if (chrome.runtime.onConnect) {
    chrome.runtime.onConnect.addListener((port) => {
      if (port?.name === PORT_NAMES.SIDEPANEL_LIFECYCLE) {
        controller.registerSidePanelPort(port);
      }
    });
  }

  // 监听所有发往后台的异步消息
  if (chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      // 仅处理发往后台的消息，不拦截纯页面指令（但处理 CMD_EMERGENCY_STOP 与 EVT_EXEC_UPDATE）
      const type = message?.type;
      if (
        !type ||
        (type.startsWith('CMD_') && type !== MSG.CMD_EMERGENCY_STOP) ||
        (type.startsWith('EVT_') && type !== MSG.EVT_EXEC_UPDATE)
      ) {
        return false;
      }

      controller
        .handleMessage(message, sender)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse(fail(err?.message || '后台执行异常')));
      return true;
    });
  }

  // 扩展安装/更新与浏览器启动时：强制恢复遗留 sending -> unknown_result 并清理过期日志
  if (chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
      controller.recoverOnStartup(true);
    });
  }
  if (chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      controller.recoverOnStartup(true);
    });
  }

  // 捕获后台 Service Worker 未处理的运行时异常并落盘，方便离线排障
  if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
    let lastSwErrAt = 0;
    const recordSwError = (eventName, err) => {
      const now = Date.now();
      if (now - lastSwErrAt < 2000) return;
      lastSwErrAt = now;
      controller
        .handleMessage(
          createMessage(MSG.APPEND_LOG, {
            level: 'error',
            event: eventName,
            reason: err?.message || String(err || '后台未捕获异常'),
            detail: { stack: String(err?.stack || '').slice(0, 400) }
          }),
          {}
        )
        .catch(() => {});
    };
    self.addEventListener('error', (ev) => {
      recordSwError('sw_uncaught_error', ev?.error || new Error(ev?.message || '后台脚本错误'));
    });
    self.addEventListener('unhandledrejection', (ev) => {
      const reason = ev?.reason;
      recordSwError(
        'sw_unhandled_rejection',
        reason instanceof Error ? reason : new Error(String(reason || '后台未处理异步异常'))
      );
    });
  }

  // Service Worker 每次被唤醒时执行一次安全巡检（不误杀正在活跃的会话）
  controller.recoverOnStartup(false);
}
