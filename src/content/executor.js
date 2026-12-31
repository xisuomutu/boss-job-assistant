/**
 * 受监督持续自动执行引擎（9 态状态机 + 全链路安全熔断 + 可依赖注入单测）
 * 严格遵循：
 * - 零 AI、纯规则评分、仅触发 BOSS 官方「立即沟通」默认招呼语
 * - 点击前全门禁校验 + 防串岗强校验 + 按钮唯一性与危险语义黑名单校验
 * - 先落盘 sending → 点击「立即沟通」→ 等「已向BOSS发送消息」(6s) → 落盘 sent → 点击「留在此页」(3s)
 * - 未见到确认弹窗一律记 unknown_result 并立即熔断，永不自动重试
 * - 40.0~80.0s（1 位小数）随机冷却倒计时（每 100ms 刷新）
 * - 列表扫完自动滚动加载（4.5s 等待），连续 5 次空滚动自动 completed 结束
 * - 15s 会话锁心跳，异常/退出必释放锁并清理所有定时器
 */

import {
  DEFAULT_EXEC_CONFIG,
  EXEC_STATUS,
  EXEC_STATUS_LABELS,
  HARD_LIMITS,
  JOB_STATUS,
  JOB_STATUS_LABELS,
  PAGE_TYPES
} from '../shared/constants.js';
import {
  clamp,
  cleanText,
  formatCountdownSec,
  generateId,
  pickRandomIntervalSec,
  sleep
} from '../shared/utils.js';
import { buildJobIdentity } from '../engine/deduplicator.js';
import { sanitizeDisplaySalary } from '../engine/job-normalizer.js';
import { evaluateJob, sortMatchedJobs, validateRulesConflict } from '../engine/matcher.js';
import { computeStats } from '../engine/stats.js';

const ACTIVE_EXEC_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING
]);

/** 属于页面安全风控/登录失效/平台上限类的强阻断门禁（命中时进入 BLOCKED 态） */
const BLOCKING_GATE_KINDS = new Set([
  'risk_control',
  'communication_limit',
  'communication_quota_warning',
  'login_required',
  'resume_prompt',
  'unknown_modal'
]);

const LONG_ADDRESS_RE = /(区|县|路|号|楼|层|室|大厦|园|广场|街道|镇|大道|幢|栋|座|中心|门)/;

/** 合并卡片城市与详情地址时，避免右侧详细门牌号覆盖左侧干净的短城市标签 */
function pickPreferredCityRaw(cardCityRaw, detailCityRaw) {
  const cardCity = cleanText(cardCityRaw || '');
  const detailCity = cleanText(detailCityRaw || '');
  if (!cardCity) return detailCity;
  if (!detailCity) return cardCity;

  const detailLooksLongAddress = detailCity.length > 10 && LONG_ADDRESS_RE.test(detailCity);
  const cardLooksShortClean = cardCity.length <= 10 || cardCity.includes('·');
  if (detailLooksLongAddress && cardLooksShortClean) {
    return cardCity;
  }
  return detailCity;
}

function isAbortError(err) {
  return err?.name === 'AbortError';
}

function buildDefaultTimings(overrides = {}) {
  return {
    detailSyncTimeoutMs: overrides.detailSyncTimeoutMs ?? HARD_LIMITS.DETAIL_SYNC_TIMEOUT_MS,
    modalConfirmTimeoutMs: overrides.modalConfirmTimeoutMs ?? HARD_LIMITS.MODAL_CONFIRM_TIMEOUT_MS,
    modalCloseTimeoutMs: overrides.modalCloseTimeoutMs ?? HARD_LIMITS.MODAL_CLOSE_TIMEOUT_MS,
    scrollWaitTimeoutMs: overrides.scrollWaitTimeoutMs ?? HARD_LIMITS.SCROLL_WAIT_TIMEOUT_MS,
    cardSwitchDelayMs: overrides.cardSwitchDelayMs ?? HARD_LIMITS.CARD_SWITCH_DELAY_MS,
    sessionHeartbeatMs: overrides.sessionHeartbeatMs ?? HARD_LIMITS.SESSION_HEARTBEAT_MS,
    pollIntervalMs: overrides.pollIntervalMs ?? 120,
    countdownTickMs: overrides.countdownTickMs ?? 100,
    cooldownScale: overrides.cooldownScale ?? 1,
    maxEmptyScrolls: overrides.maxEmptyScrolls ?? HARD_LIMITS.MAX_CONSECUTIVE_EMPTY_SCROLLS,
    maxParseFailures: overrides.maxParseFailures ?? HARD_LIMITS.MAX_CONSECUTIVE_PARSE_FAILURES
  };
}

function buildBlockerPayload({ kind, title, what, sentStatus, nextStep, now }) {
  return {
    kind: kind || 'unknown',
    title: title || '自动执行已暂停',
    what: what || '检测到异常状态，已触发安全保护',
    sentStatus: sentStatus || '未向对方发送消息',
    nextStep: nextStep || '请检查 BOSS 页面状态后，确认安全再决定是否恢复',
    message: what || title || '自动执行已暂停',
    timestamp: now
  };
}

function serializeEvaluatedJob(entry) {
  if (!entry) return null;
  return {
    jobKey: entry.jobKey,
    cardIndex: entry.cardIndex,
    jobId: entry.identity?.canonicalId || entry.jobId || '',
    title: entry.title || '',
    company: entry.company || '',
    city: entry.city || '',
    salaryRaw: sanitizeDisplaySalary(entry.salaryRaw || ''),
    experienceRaw: entry.experienceRaw || '',
    educationRaw: entry.educationRaw || '',
    url: entry.url || '',
    status: entry.status,
    statusLabel: JOB_STATUS_LABELS[entry.status] || entry.status || '',
    eligibleForAuto: Boolean(entry.eligibleForAuto),
    totalScore: entry.totalScore ?? 0,
    completeness: entry.completeness ?? 0,
    dimensions: entry.dimensions || {},
    matchedKeywords: Array.isArray(entry.matchedKeywords) ? entry.matchedKeywords : [],
    missingFields: Array.isArray(entry.missingFields) ? entry.missingFields : [],
    skipReasons: Array.isArray(entry.skipReasons) ? entry.skipReasons : [],
    excludeReasons: Array.isArray(entry.excludeReasons) ? entry.excludeReasons : [],
    dedup: entry.dedup
      ? {
          blocked: Boolean(entry.dedup.blocked),
          collision: Boolean(entry.dedup.collision),
          reason: entry.dedup.reason || '',
          externalProcessed: Boolean(entry.dedup.externalProcessed),
          existingStatus: entry.dedup.existingRecord?.status || null
        }
      : null
  };
}

export class AutoExecutor {
  /**
   * @param {object} options
   * @param {object} options.adapter - DOM 页面适配器（page-adapter.js createDomPageAdapter 或单测 mock）
   * @param {object} options.bridge - 后台存储与推送通信桥
   * @param {object} [options.badgeOverlay] - 页面角标管理器
   * @param {object} [options.timings] - 超时与轮询参数（生产默认取 HARD_LIMITS，单测可加速注入）
   * @param {Function} [options.rng] - 随机数发生器
   * @param {Function} [options.nowFn] - 时间戳提供函数
   * @param {boolean} [options.sidePanelOpen] - 初始侧边栏开启态
   */
  constructor({
    adapter,
    bridge,
    badgeOverlay = null,
    timings = {},
    rng = Math.random,
    nowFn = () => Date.now(),
    sidePanelOpen = false
  }) {
    if (!adapter) throw new Error('AutoExecutor 缺少 adapter');
    if (!bridge) throw new Error('AutoExecutor 缺少 bridge');

    this.adapter = adapter;
    this.bridge = bridge;
    this.badgeOverlay = badgeOverlay;
    this.explicitTimings = { ...(timings || {}) };
    this.timings = buildDefaultTimings(timings);
    this.rng = rng;
    this.nowFn = nowFn;

    this.status = EXEC_STATUS.IDLE;
    this.sessionId = null;
    this.sidePanelOpen = Boolean(sidePanelOpen);
    this.profile = null;
    this.rules = null;
    this.execConfig = { ...DEFAULT_EXEC_CONFIG };
    this.recordsMap = {};
    this.latestStats = null;

    this.blocker = null;
    this.currentJob = null;
    this.cooldown = this._createEmptyCooldown();
    this.cooldownDeadlineAt = 0;
    this.cooldownDisplayTotalMs = 0;
    this.cooldownTotalSec = 0;
    this.scrollInfo = {
      emptyScrollCount: 0,
      maxEmptyScrolls: this._getEffectiveTimings().maxEmptyScrolls,
      totalScrolls: 0
    };

    /** @type {Map<string, object>} jobKey -> evaluated result (without element) */
    this.evaluatedJobsMap = new Map();
    /** @type {Map<string, Element>} jobKey -> latest DOM element reference */
    this.cardElementsMap = new Map();
    /** @type {Set<string>} 本会话已完整处理过的 jobKey */
    this.processedCardKeys = new Set();

    this.sessionSentCount = 0;
    this.consecutiveParseFailures = 0;
    this.startUrl = '';
    this.isProgrammaticClicking = false;
    this.destroyed = false;

    /** @type {AbortController|null} */
    this.abortController = null;
    /** @type {ReturnType<typeof setInterval>|null} */
    this.heartbeatTimer = null;
    /** @type {Promise<void>|null} */
    this.loopPromise = null;
    this.interruptReason = null;
  }

  _createEmptyCooldown() {
    return {
      active: false,
      totalSec: 0,
      totalMs: 0,
      remainingMs: 0,
      remainingText: '0.0s',
      progress: 0
    };
  }

  isActive() {
    return ACTIVE_EXEC_STATUSES.has(this.status);
  }

  /** 供测试或调用方等待当前运行循环完整退出 */
  async waitForIdle() {
    if (this.loopPromise) {
      await this.loopPromise;
    }
  }

  /** 构建推送给 SidePanel / Popup 的可序列化完整状态快照 */
  getSnapshot() {
    const page = this.adapter.detectPage();
    const sortedJobs = sortMatchedJobs(Array.from(this.evaluatedJobsMap.values()));

    let eligible = 0;
    let candidate = 0;
    let needsConfirm = 0;
    let skipped = 0;
    let excluded = 0;
    let sentInList = 0;
    let unknown = 0;
    let failed = 0;
    let externalProcessed = 0;
    let parseFailed = 0;

    for (const item of sortedJobs) {
      if (item.eligibleForAuto || item.status === JOB_STATUS.READY) eligible += 1;
      else if (item.status === JOB_STATUS.CANDIDATE) candidate += 1;
      else if (item.status === JOB_STATUS.NEEDS_CONFIRM) needsConfirm += 1;
      else if (item.status === JOB_STATUS.SKIPPED) skipped += 1;
      else if (item.status === JOB_STATUS.EXCLUDED) excluded += 1;
      else if (item.status === JOB_STATUS.SENT || item.status === JOB_STATUS.REPLIED || item.status === JOB_STATUS.INTERVIEW) {
        sentInList += 1;
      } else if (item.status === JOB_STATUS.UNKNOWN_RESULT) unknown += 1;
      else if (item.status === JOB_STATUS.FAILED) failed += 1;
      else if (item.status === JOB_STATUS.EXTERNAL_PROCESSED) externalProcessed += 1;
      else if (item.status === JOB_STATUS.PARSE_FAILED) parseFailed += 1;
    }

    const effectiveTimings = this._getEffectiveTimings();
    const sessionLimit = this._getEffectiveSessionLimit();

    return {
      status: this.status,
      statusLabel: EXEC_STATUS_LABELS[this.status] || this.status,
      sessionId: this.sessionId,
      sidePanelOpen: this.sidePanelOpen,
      page,
      currentJob: this.currentJob ? { ...this.currentJob } : null,
      cooldown: { ...this.cooldown },
      blocker: this.blocker ? { ...this.blocker } : null,
      counts: {
        scanned: sortedJobs.length,
        eligible,
        ready: eligible,
        candidate,
        needsConfirm,
        skipped: skipped + excluded + externalProcessed,
        rawSkipped: skipped,
        excluded,
        externalProcessed,
        sent: Math.max(this.sessionSentCount, sentInList),
        sessionSent: this.sessionSentCount,
        sessionLimit,
        unknown,
        failed,
        parseFailed
      },
      scroll: {
        ...this.scrollInfo,
        maxEmptyScrolls: effectiveTimings.maxEmptyScrolls
      },
      stats: this.latestStats,
      jobs: sortedJobs,
      updatedAt: this.nowFn()
    };
  }

  _emitUpdate() {
    if (this.destroyed) return;
    try {
      const snapshot = this.getSnapshot();
      this.bridge.onUpdate?.(snapshot);
    } catch {
      // 推送异常不影响核心状态机安全
    }
  }

  _syncBadges() {
    if (!this.badgeOverlay) return;
    const allowShow =
      this.sidePanelOpen &&
      this.execConfig?.showPageBadges !== false &&
      this.status !== EXEC_STATUS.STOPPED;

    this.badgeOverlay.setEnabled(allowShow);
    if (!allowShow) return;

    const items = [];
    for (const [jobKey, job] of this.evaluatedJobsMap.entries()) {
      const el = this.cardElementsMap.get(jobKey);
      if (!el) continue;
      items.push({
        element: el,
        status: job.status,
        score: job.totalScore,
        reason: job.skipReasons?.[0] || ''
      });
    }
    this.badgeOverlay.renderBadges(items);
  }

  async _log(entry) {
    try {
      await this.bridge.appendLog?.({
        sessionId: this.sessionId,
        timestamp: this.nowFn(),
        ...entry
      });
    } catch {
      // 日志写入失败不阻断核心安全流程
    }
  }

  /** 安全采集脱敏 DOM 诊断快照（用于测试与异常排查） */
  _safeDiagnostics(extra = null) {
    let diag = null;
    try {
      if (typeof this.adapter?.collectDomDiagnostics === 'function') {
        diag = this.adapter.collectDomDiagnostics();
      }
    } catch {
      diag = null;
    }
    if (extra && typeof extra === 'object') {
      return diag ? { ...diag, ...extra } : { ...extra };
    }
    return diag;
  }

  /** 拉取最新配置、规则、求职条件与已沟通台账 */
  async _refreshRemoteState() {
    const snapRes = await this.bridge.getStateSnapshot();
    if (!snapRes?.ok || !snapRes.data) {
      return { ok: false, error: snapRes?.error || '无法读取扩展配置快照' };
    }

    const recRes = await this.bridge.getRecords();
    if (!recRes?.ok || !recRes.data) {
      return { ok: false, error: recRes?.error || '无法读取已沟通去重台账' };
    }

    const { profile, rules, execConfig, stats, sidePanel } = snapRes.data;
    this.profile = profile;
    this.rules = rules;
    this.execConfig = { ...DEFAULT_EXEC_CONFIG, ...(execConfig || {}) };
    this.scrollInfo.maxEmptyScrolls = this._getEffectiveTimings().maxEmptyScrolls;
    this.recordsMap = recRes.data.recordsMap || {};
    this.latestStats = stats || computeStats(this.recordsMap, this.execConfig, this.nowFn());
    if (sidePanel && typeof sidePanel.open === 'boolean') {
      this.sidePanelOpen = sidePanel.open;
    }

    return { ok: true };
  }

  /**
   * 合并构造显式 timings 覆盖与 execConfig 动态参数：
   * - 构造显式传入的 timings 键始终最高优先（保障单元测试加速超时不受影响）
   * - 其余 6 项运行参数动态从 execConfig 读取并严格钳位
   */
  _getEffectiveTimings() {
    const cfg = this.execConfig || DEFAULT_EXEC_CONFIG;
    const exp = this.explicitTimings || {};

    const resolveInt = (expKey, cfgVal, min, max, fallback) => {
      if (exp[expKey] !== undefined) return this.timings[expKey];
      if (cfgVal === null || cfgVal === undefined || cfgVal === '') return fallback;
      const num = Number(cfgVal);
      if (!Number.isFinite(num)) return fallback;
      return clamp(Math.round(num), min, max, fallback);
    };

    const resolveSecMs = (expKey, cfgSecVal, minSec, maxSec, fallbackSec) => {
      if (exp[expKey] !== undefined) return this.timings[expKey];
      if (cfgSecVal === null || cfgSecVal === undefined || cfgSecVal === '') {
        return Math.round(fallbackSec * 1000);
      }
      const num = Number(cfgSecVal);
      const clampedSec = Number.isFinite(num)
        ? clamp(Math.round(num * 10) / 10, minSec, maxSec, fallbackSec)
        : fallbackSec;
      return Math.round(clampedSec * 1000);
    };

    return {
      ...this.timings,
      maxEmptyScrolls: resolveInt(
        'maxEmptyScrolls',
        cfg.maxEmptyScrolls,
        HARD_LIMITS.MIN_EMPTY_SCROLLS,
        HARD_LIMITS.MAX_EMPTY_SCROLLS,
        DEFAULT_EXEC_CONFIG.maxEmptyScrolls
      ),
      maxParseFailures: resolveInt(
        'maxParseFailures',
        cfg.maxConsecutiveParseFailures,
        HARD_LIMITS.MIN_PARSE_FAILURES,
        HARD_LIMITS.MAX_PARSE_FAILURES,
        DEFAULT_EXEC_CONFIG.maxConsecutiveParseFailures
      ),
      cardSwitchDelayMs: resolveSecMs(
        'cardSwitchDelayMs',
        cfg.cardSwitchDelaySec,
        HARD_LIMITS.MIN_CARD_SWITCH_DELAY_SEC,
        HARD_LIMITS.MAX_CARD_SWITCH_DELAY_SEC,
        DEFAULT_EXEC_CONFIG.cardSwitchDelaySec
      ),
      detailSyncTimeoutMs: resolveSecMs(
        'detailSyncTimeoutMs',
        cfg.detailSyncTimeoutSec,
        HARD_LIMITS.MIN_DETAIL_SYNC_TIMEOUT_SEC,
        HARD_LIMITS.MAX_DETAIL_SYNC_TIMEOUT_SEC,
        DEFAULT_EXEC_CONFIG.detailSyncTimeoutSec
      ),
      modalConfirmTimeoutMs: resolveSecMs(
        'modalConfirmTimeoutMs',
        cfg.modalConfirmTimeoutSec,
        HARD_LIMITS.MIN_MODAL_CONFIRM_TIMEOUT_SEC,
        HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC,
        DEFAULT_EXEC_CONFIG.modalConfirmTimeoutSec
      ),
      scrollWaitTimeoutMs: resolveSecMs(
        'scrollWaitTimeoutMs',
        cfg.scrollWaitTimeoutSec,
        HARD_LIMITS.MIN_SCROLL_WAIT_TIMEOUT_SEC,
        HARD_LIMITS.MAX_SCROLL_WAIT_TIMEOUT_SEC,
        DEFAULT_EXEC_CONFIG.scrollWaitTimeoutSec
      )
    };
  }

  /** 读取当前生效的本次执行沟通上限（默认 150，范围 1~150，对齐单账号每日最多 150 位 HR 限制） */
  _getEffectiveSessionLimit() {
    const raw = this.execConfig?.sessionLimit;
    if (raw === null || raw === undefined || raw === '') {
      return DEFAULT_EXEC_CONFIG.sessionLimit;
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) {
      return DEFAULT_EXEC_CONFIG.sessionLimit;
    }
    return clamp(
      Math.round(num),
      HARD_LIMITS.MIN_SESSION_LIMIT,
      HARD_LIMITS.MAX_SESSION_LIMIT,
      DEFAULT_EXEC_CONFIG.sessionLimit
    );
  }

  /** 检查本次执行会话是否已达到单次沟通上限 */
  _hasReachedSessionLimit() {
    const limit = this._getEffectiveSessionLimit();
    return limit !== null && this.sessionSentCount >= limit;
  }

  /** 包装程序自身发起的 DOM 点击，避免触发“用户手动点击冲突”误报 */
  _performProgrammaticClick(el, role) {
    if (!el) return false;
    this.isProgrammaticClicking = true;
    try {
      if (typeof this.adapter.clickElement === 'function') {
        this.adapter.clickElement(el, role);
      } else if (typeof el.click === 'function') {
        el.click();
      } else {
        return false;
      }
      return true;
    } finally {
      this.isProgrammaticClicking = false;
    }
  }

  /** 结合 execConfig.onlyCompleteJobs 生成生效规则（关闭时将完整度门槛降为 0） */
  _getEffectiveRules() {
    const baseRules = this.rules || {};
    if (this.execConfig?.onlyCompleteJobs === false) {
      return {
        ...baseRules,
        thresholds: {
          ...(baseRules.thresholds || {}),
          minCompleteness: 0
        }
      };
    }
    return baseRules;
  }

  /**
   * 只读扫描当前已加载卡片并评估打分（不点击卡片、不触发发送）
   */
  async scanCurrentPage() {
    const stateRes = await this._refreshRemoteState();
    if (!stateRes.ok) {
      return { ok: false, error: stateRes.error };
    }

    const page = this.adapter.detectPage();
    if (!page.supported) {
      return { ok: false, error: page.reason || '当前页面不支持职位扫描' };
    }

    if (page.pageType === PAGE_TYPES.CHAT) {
      const chatError =
        '当前位于 BOSS 聊天页（仅支持只读检测回复率），请先切换到 BOSS 职位列表页（/web/geek/jobs）后再扫描职位';
      this.evaluatedJobsMap.clear();
      this.cardElementsMap.clear();
      this.badgeOverlay?.clearAll();
      await this._log({
        level: 'info',
        event: 'scan_chat_page_hint',
        status: this.status,
        reason: '当前位于 BOSS 聊天页（仅支持只读检测 HR 回复率），请切换到 BOSS 职位列表页后再扫描职位',
        detail: this._safeDiagnostics()
      });
      this._emitUpdate();
      return { ok: false, error: chatError, data: this.getSnapshot() };
    }

    const prevStatus = this.status;
    this.blocker = null;
    if (!this.isActive()) {
      this.status = EXEC_STATUS.SCANNING;
      this._emitUpdate();
    }

    try {
      const blockerCheck = this.adapter.detectRiskOrBlocker();
      if (blockerCheck.blocked) {
        this.blocker = buildBlockerPayload({
          kind: blockerCheck.kind,
          title: '扫描时检测到页面风险/阻断提示',
          what: blockerCheck.message,
          sentStatus: '本次为只读扫描，未向任何招聘者发送消息',
          nextStep: '请在 BOSS 页面手工处理当前弹窗或验证后再操作',
          now: this.nowFn()
        });
      }

      const activeDetail = this.adapter.readRightDetail();
      this.evaluatedJobsMap.clear();
      this.cardElementsMap.clear();

      const effectiveRules = this._getEffectiveRules();

      if (page.pageType === PAGE_TYPES.JOB_DETAIL && activeDetail) {
        const evalRes = evaluateJob(activeDetail, this.profile, effectiveRules, this.recordsMap);
        const serialized = serializeEvaluatedJob(evalRes);
        this.evaluatedJobsMap.set(serialized.jobKey, serialized);
      } else if (page.pageType === PAGE_TYPES.JOB_DETAIL && !activeDetail) {
        await this._log({
          level: 'warn',
          event: 'scan_empty_result',
          reason: '详情页未识别到职位详情面板（页面可能尚未加载完成或选择器未命中）',
          detail: this._safeDiagnostics()
        });
      } else {
        const cards = this.adapter.scanJobCards();
        if (cards.length === 0) {
          await this._log({
            level: 'warn',
            event: 'scan_empty_result',
            reason: '列表页未识别到任何可见职位卡片（页面可能尚未加载完成或选择器未命中）',
            detail: this._safeDiagnostics()
          });
        }
        for (const card of cards) {
          let mergedRaw = card;
          // 只读复用当前已打开的右侧详情（仅当防串岗匹配时）
          if (activeDetail && this.adapter.verifyDetailMatchesCard(card, activeDetail).matched) {
            mergedRaw = {
              ...card,
              jobId: activeDetail.jobId || card.jobId,
              title: activeDetail.title || card.title,
              company: activeDetail.company || card.company,
              salaryRaw: activeDetail.salaryRaw || card.salaryRaw,
              cityRaw: pickPreferredCityRaw(card.cityRaw, activeDetail.cityRaw),
              experienceRaw: activeDetail.experienceRaw || card.experienceRaw,
              educationRaw: activeDetail.educationRaw || card.educationRaw,
              tags: Array.from(new Set([...(card.tags || []), ...(activeDetail.tags || [])])),
              description: activeDetail.description || '',
              alreadyCommunicated: Boolean(card.alreadyCommunicated || activeDetail.alreadyCommunicated)
            };
          }

          const evalRes = evaluateJob(mergedRaw, this.profile, effectiveRules, this.recordsMap);
          const serialized = serializeEvaluatedJob(evalRes);
          this.evaluatedJobsMap.set(serialized.jobKey, serialized);
          if (card.element) {
            this.cardElementsMap.set(serialized.jobKey, card.element);
          }
        }
      }

      if (!this.isActive()) {
        this.status = prevStatus === EXEC_STATUS.PAUSED || prevStatus === EXEC_STATUS.BLOCKED
          ? prevStatus
          : EXEC_STATUS.IDLE;
      }

      this._syncBadges();
      const snapshot = this.getSnapshot();
      this._emitUpdate();
      return { ok: true, data: snapshot };
    } catch (err) {
      if (!this.isActive()) {
        this.status = EXEC_STATUS.IDLE;
      }
      await this._log({
        level: 'error',
        event: 'scan_error',
        reason: err?.message || '扫描当前页面失败',
        detail: this._safeDiagnostics({ stack: String(err?.stack || '').slice(0, 300) })
      });
      this._emitUpdate();
      return { ok: false, error: err?.message || '扫描当前页面失败' };
    }
  }

  /** 启动前与恢复前强制全量门禁校验 */
  _validatePreFlightGates() {
    if (!this.execConfig?.riskAcknowledged || !this.execConfig?.bossGreetingConfirmed) {
      return {
        ok: false,
        kind: 'onboarding_incomplete',
        title: '尚未完成首次安全与默认招呼语确认',
        what: '请先确认账号风险提示与 BOSS 默认招呼语已配置',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '在侧边栏顶部引导卡片完成两项勾选确认后再启动'
      };
    }

    if (!this.execConfig?.masterEnabled) {
      return {
        ok: false,
        kind: 'master_disabled',
        title: '自动打招呼总开关处于关闭状态',
        what: '总开关未开启，禁止启动自动打招呼',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '确认规则无误后，在侧边栏开启「自动打招呼总开关」'
      };
    }

    if (!this.sidePanelOpen) {
      return {
        ok: false,
        kind: 'sidepanel_closed',
        title: '侧边栏未打开，监督模式禁止启动',
        what: '自动执行必须在您打开侧边栏持续监督下运行',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '保持侧边栏打开状态后再点击开始执行'
      };
    }

    if (this.adapter.isDocumentVisible && !this.adapter.isDocumentVisible()) {
      return {
        ok: false,
        kind: 'tab_hidden',
        title: '当前 BOSS 标签页不可见',
        what: '标签页处于后台或最小化状态，监督模式禁止启动',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '切换回当前 BOSS 直聘标签页使其保持可见'
      };
    }

    if (!this.profile?.confirmed || !Array.isArray(this.profile.targetPositions) || this.profile.targetPositions.length === 0) {
      return {
        ok: false,
        kind: 'profile_unconfirmed',
        title: '求职条件尚未确认生效',
        what: '未填写目标岗位关键词或尚未点击「保存并确认生效」',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '前往侧边栏「求职条件」Tab 填写并点击「保存并确认生效」'
      };
    }

    const ruleCheck = validateRulesConflict(this.profile, this.rules);
    if (!ruleCheck.valid) {
      return {
        ok: false,
        kind: 'rule_conflict',
        title: '匹配规则存在冲突或非法配置',
        what: ruleCheck.errors.join('；'),
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '前往「规则设置」修正冲突项并重新保存'
      };
    }

    const page = this.adapter.detectPage();
    if (!page.supported || page.pageType === PAGE_TYPES.CHAT || page.pageType === PAGE_TYPES.LOGIN) {
      const isChat = page.pageType === PAGE_TYPES.CHAT;
      return {
        ok: false,
        kind: 'unsupported_page',
        title: isChat ? '当前位于 BOSS 聊天页，不支持自动打招呼' : '当前页面不支持自动打招呼',
        what: isChat
          ? '当前位于 BOSS 聊天页（仅支持只读检测回复率），请先切换到 BOSS 职位列表页后再开始自动打招呼'
          : page.reason || '请切换到 BOSS 直聘职位搜索/推荐列表页或职位详情页',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '打开 BOSS 直聘职位列表页（zhipin.com/web/geek/jobs）后再启动'
      };
    }

    if (!page.loggedIn) {
      return {
        ok: false,
        kind: 'login_required',
        title: '未检测到 BOSS 直聘登录状态',
        what: '当前账号未登录或登录已失效',
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '请先在页面登录 BOSS 直聘账号后再启动'
      };
    }

    const risk = this.adapter.detectRiskOrBlocker();
    if (risk.blocked) {
      return {
        ok: false,
        kind: risk.kind || 'risk_control',
        title: '检测到页面风险/阻断弹窗',
        what: risk.message,
        sentStatus: '尚未启动，未发送任何消息',
        nextStep: '请在 BOSS 页面手工处理验证/弹窗后再重试'
      };
    }

    const stats = computeStats(this.recordsMap, this.execConfig, this.nowFn());
    this.latestStats = stats;
    if (stats.today.greetedCount >= stats.today.dailyLimit) {
      return {
        ok: false,
        kind: 'daily_limit_reached',
        title: '今日沟通次数已达设定上限',
        what: `今日已沟通 ${stats.today.greetedCount} / ${stats.today.dailyLimit}，已达到上限`,
        sentStatus: '未发送新消息',
        nextStep: '明天额度重置后再使用，或在合理范围内调整配置（硬上限 300）'
      };
    }

    return { ok: true, page, stats };
  }

  /** 开始一轮全新的受监督持续自动执行 */
  async start() {
    if (this.isActive()) {
      return { ok: false, error: '当前已有自动执行任务正在运行中' };
    }

    const stateRes = await this._refreshRemoteState();
    if (!stateRes.ok) {
      return { ok: false, error: stateRes.error };
    }

    const gate = this._validatePreFlightGates();
    if (!gate.ok) {
      this.blocker = buildBlockerPayload({ ...gate, now: this.nowFn() });
      if (gate.kind === 'daily_limit_reached') {
        this.status = EXEC_STATUS.COMPLETED;
      } else if (BLOCKING_GATE_KINDS.has(gate.kind)) {
        this.status = EXEC_STATUS.BLOCKED;
      } else {
        this.status = EXEC_STATUS.IDLE;
      }
      await this._log({
        level: 'warn',
        event: 'start_rejected',
        status: this.status,
        reason: gate.what,
        detail: this._safeDiagnostics({ gateKind: gate.kind || 'unknown' })
      });
      this._emitUpdate();
      return { ok: false, error: gate.what, data: this.getSnapshot() };
    }

    const sessionId = generateId('sess');
    const lockRes = await this.bridge.acquireSessionLock({
      sessionId,
      url: gate.page.url
    });
    if (!lockRes?.ok) {
      const reason = lockRes?.error || '无法获取全局单会话执行锁';
      this.blocker = buildBlockerPayload({
        kind: 'session_lock_failed',
        title: '无法启动自动执行',
        what: reason,
        sentStatus: '未发送任何消息',
        nextStep: '请确认没有其他 BOSS 标签页正在运行，且侧边栏与总开关均已开启',
        now: this.nowFn()
      });
      this.status = EXEC_STATUS.IDLE;
      await this._log({
        level: 'warn',
        event: 'start_rejected',
        status: this.status,
        reason,
        detail: this._safeDiagnostics({ gateKind: 'session_lock_failed' })
      });
      this._emitUpdate();
      return { ok: false, error: reason, data: this.getSnapshot() };
    }

    // 重置本会话运行态
    this.sessionId = sessionId;
    this.blocker = null;
    this.currentJob = null;
    this.cooldown = this._createEmptyCooldown();
    this._clearPendingCooldownWindow();
    this.processedCardKeys.clear();
    this.sessionSentCount = 0;
    this.consecutiveParseFailures = 0;
    this.scrollInfo = {
      emptyScrollCount: 0,
      maxEmptyScrolls: this._getEffectiveTimings().maxEmptyScrolls,
      totalScrolls: 0
    };
    this.startUrl = gate.page.url;
    this.interruptReason = null;

    this._launchLoop();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 恢复暂停/阻断的任务（强制重新执行全部页面、风控、规则与限额校验） */
  async resume() {
    if (this.isActive()) {
      return { ok: false, error: '当前任务已在运行中' };
    }
    if (this.status !== EXEC_STATUS.PAUSED && this.status !== EXEC_STATUS.BLOCKED) {
      return { ok: false, error: '当前状态不支持恢复，请点击「开始执行」' };
    }

    const stateRes = await this._refreshRemoteState();
    if (!stateRes.ok) {
      return { ok: false, error: stateRes.error };
    }

    const gate = this._validatePreFlightGates();
    if (!gate.ok) {
      this.blocker = buildBlockerPayload({ ...gate, now: this.nowFn() });
      if (gate.kind === 'daily_limit_reached') {
        this.status = EXEC_STATUS.COMPLETED;
      } else if (BLOCKING_GATE_KINDS.has(gate.kind)) {
        this.status = EXEC_STATUS.BLOCKED;
      } else {
        this.status = EXEC_STATUS.PAUSED;
      }
      await this._log({
        level: 'warn',
        event: 'resume_rejected',
        status: this.status,
        reason: gate.what,
        detail: this._safeDiagnostics({ gateKind: gate.kind || 'unknown' })
      });
      this._emitUpdate();
      return { ok: false, error: gate.what, data: this.getSnapshot() };
    }

    const sessionId = this.sessionId || generateId('sess');
    const lockRes = await this.bridge.acquireSessionLock({
      sessionId,
      url: gate.page.url
    });
    if (!lockRes?.ok) {
      const reason = lockRes?.error || '恢复失败：无法获取全局单会话锁';
      this.blocker = buildBlockerPayload({
        kind: 'session_lock_failed',
        title: '恢复执行失败',
        what: reason,
        sentStatus: '未发送新消息',
        nextStep: '请检查总开关、侧边栏与其他标签页状态后重试',
        now: this.nowFn()
      });
      this.status = EXEC_STATUS.PAUSED;
      await this._log({
        level: 'warn',
        event: 'resume_rejected',
        status: this.status,
        reason,
        detail: this._safeDiagnostics({ gateKind: 'session_lock_failed' })
      });
      this._emitUpdate();
      return { ok: false, error: reason, data: this.getSnapshot() };
    }

    this.sessionId = sessionId;
    this.blocker = null;
    this.cooldown = this._createEmptyCooldown();
    this.consecutiveParseFailures = 0;
    this.startUrl = gate.page.url;
    this.interruptReason = null;

    await this._log({
      level: 'info',
      event: 'execution_resumed',
      reason: '强制校验通过，已恢复受监督自动执行'
    });

    this._launchLoop();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 手工或环境暂停（保留本会话已处理列表以便恢复） */
  async pause(reason = '用户手动暂停执行', blockerOverride = null) {
    this.interruptReason = { targetStatus: EXEC_STATUS.PAUSED, reason };
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    this.abortController?.abort();

    this.status = EXEC_STATUS.PAUSED;
    this.cooldown = this._createEmptyCooldown();
    this.currentJob = null;
    if (blockerOverride) {
      this.blocker = buildBlockerPayload({ ...blockerOverride, now: this.nowFn() });
    }

    await this._releaseLockSafely(reason);
    await this._log({ level: 'info', event: 'execution_paused', reason });
    this._syncBadges();
    this._emitUpdate();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 手动收起/清空当前阻断横幅并同步最新快照 */
  dismissBlocker() {
    this.blocker = null;
    this._emitUpdate();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 停止本次执行（幂等保护：释放锁、清空倒计时、阻断横幅、会话 ID 与页面角标） */
  async stop(reason = '用户停止执行') {
    const alreadyStoppedOrIdle =
      !this.isActive() &&
      (this.status === EXEC_STATUS.STOPPED || this.status === EXEC_STATUS.IDLE);

    this.interruptReason = { targetStatus: EXEC_STATUS.STOPPED, reason };
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    this.abortController?.abort();

    const activeSessionId = this.sessionId;
    this.status = EXEC_STATUS.STOPPED;
    this.blocker = null;
    this.cooldown = this._createEmptyCooldown();
    this._clearPendingCooldownWindow();
    this.currentJob = null;
    this.badgeOverlay?.clearAll();

    if (alreadyStoppedOrIdle) {
      this.sessionId = null;
      this._emitUpdate();
      return { ok: true, data: this.getSnapshot() };
    }

    await this._releaseLockSafely(reason, activeSessionId);
    await this._log({ level: 'info', event: 'execution_stopped', sessionId: activeSessionId, reason });
    if (this.sessionId === activeSessionId) {
      this.sessionId = null;
    }
    this._emitUpdate();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 紧急停止：立即中断一切操作、释放锁并清除页面角标与会话 ID */
  async emergencyStop(reason = '已触发紧急停止') {
    this.interruptReason = { targetStatus: EXEC_STATUS.STOPPED, reason };
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    this.abortController?.abort();

    const activeSessionId = this.sessionId;
    this.status = EXEC_STATUS.STOPPED;
    this.cooldown = this._createEmptyCooldown();
    this._clearPendingCooldownWindow();
    this.currentJob = null;
    this.blocker = buildBlockerPayload({
      kind: 'emergency_stop',
      title: '已执行紧急停止',
      what: '总开关已关闭，所有自动操作与定时冷却已立即中止',
      sentStatus: '已中止后续一切发送操作；若在点击瞬间中断，已标记结果未知禁止重发',
      nextStep: '核对页面和台账状态无误后，需重新开启总开关方可再次使用',
      now: this.nowFn()
    });
    this.badgeOverlay?.clearAll();

    await this._releaseLockSafely(reason, activeSessionId);
    if (this.sessionId === activeSessionId) {
      this.sessionId = null;
    }
    this._emitUpdate();
    return { ok: true, data: this.getSnapshot() };
  }

  /** 触发自动熔断（区分 PAUSED 与 BLOCKED），立刻中断当前循环与定时器 */
  async _tripBreaker({ targetStatus = EXEC_STATUS.BLOCKED, kind, title, what, sentStatus, nextStep, level = 'warn', detail = null }) {
    this.interruptReason = { targetStatus, reason: what || title };
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    this.abortController?.abort();

    this.status = targetStatus;
    this.cooldown = this._createEmptyCooldown();
    this.currentJob = null;
    this.blocker = buildBlockerPayload({
      kind,
      title,
      what,
      sentStatus,
      nextStep,
      now: this.nowFn()
    });

    if (targetStatus === EXEC_STATUS.STOPPED) {
      this.badgeOverlay?.clearAll();
    } else {
      this._syncBadges();
    }

    await this._releaseLockSafely(what || title);
    await this._log({
      level,
      event: `breaker_${kind || 'unknown'}`,
      status: targetStatus,
      reason: what || title,
      detail: this._safeDiagnostics(detail)
    });
    this._emitUpdate();
  }

  /** 外部环境事件响应：侧边栏开关变更 */
  async handleSidePanelState({ open }) {
    this.sidePanelOpen = Boolean(open);
    if (!this.sidePanelOpen) {
      this.badgeOverlay?.clearAll();
      if (this.isActive()) {
        await this._tripBreaker({
          targetStatus: EXEC_STATUS.STOPPED,
          kind: 'sidepanel_closed',
          title: '侧边栏已关闭，自动执行立即停止',
          what: '检测到侧边栏被关闭，监督模式下绝不允许在后台静默运行',
          sentStatus: '已立刻停止后续一切发送操作',
          nextStep: '重新打开侧边栏检查状态后可再次启动'
        });
      } else {
        this._emitUpdate();
      }
    } else {
      this._syncBadges();
      this._emitUpdate();
    }
  }

  /** 外部环境事件响应：标签页可见性变化 */
  async handleVisibilityChange(visible) {
    if (!visible && this.isActive()) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.PAUSED,
        kind: 'tab_hidden',
        title: '标签页不可见，已自动暂停',
        what: '当前 BOSS 直聘标签页被切到后台、窗口最小化、系统息屏/锁屏或被全屏窗口遮挡',
        sentStatus: '已暂停后续操作，未发起新的发送',
        nextStep: '切回该 BOSS 标签页保持可见后可点击「恢复」；若需同时处理其他事，请将 BOSS 与侧边栏单独拖出一个不最小化的独立窗口'
      });
    }
  }

  /** 外部环境事件响应：URL 发生变化 */
  async handleUrlChange(newUrl) {
    if (!this.isActive()) {
      this._emitUpdate();
      return;
    }
    const page = this.adapter.detectPage();
    if (!page.canAutoExec || (this.startUrl && newUrl && newUrl !== this.startUrl)) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.PAUSED,
        kind: 'url_changed',
        title: '页面 URL 已变更，已自动暂停',
        what: `页面地址已跳转（${cleanText(newUrl).slice(0, 80) || '离开原列表页'}）`,
        sentStatus: '已暂停后续操作，未在变更后发送消息',
        nextStep: '确认停留在目标 BOSS 职位列表页后，重新扫描或点击「恢复」'
      });
    }
  }

  /** 外部环境事件响应：用户手动点击页面引发冲突 */
  async notifyUserInteraction(event) {
    if (!this.isActive()) return;
    if (this.isProgrammaticClicking) return;
    // 在真实浏览器中仅拦截用户真实点击（isTrusted === true）；单测若省略 isTrusted 仍允许触发
    if (event && event.isTrusted === false) return;

    await this._tripBreaker({
      targetStatus: EXEC_STATUS.PAUSED,
      kind: 'user_conflict',
      title: '检测到页面手动点击，已自动暂停',
      what: '执行期间检测到您手动点击了页面元素，为防止与自动流程冲突已立即暂停',
      sentStatus: '已中止后续自动操作，未发生误点击',
      nextStep: '完成手动查看或操作后，如需继续请点击「恢复」'
    });
  }

  /** 外部环境事件响应：求职条件 / 规则 / 执行配置变更 */
  async handleConfigUpdated(payload = {}) {
    if (payload.execConfig) {
      this.execConfig = { ...this.execConfig, ...payload.execConfig };
      this.scrollInfo.maxEmptyScrolls = this._getEffectiveTimings().maxEmptyScrolls;
    }
    if (payload.profile) {
      this.profile = payload.profile;
    }
    if (payload.rules) {
      this.rules = payload.rules;
    }

    if (this.isActive() && (payload.invalidateSession !== false || !this.execConfig.masterEnabled)) {
      await this._tripBreaker({
        targetStatus: this.execConfig.masterEnabled ? EXEC_STATUS.PAUSED : EXEC_STATUS.STOPPED,
        kind: 'config_updated',
        title: '配置已变更，当前执行已自动中断',
        what: '求职条件、匹配规则或总开关发生变更，为保证结果一致性已中断旧会话',
        sentStatus: '未按旧规则继续发送新消息',
        nextStep: '请重新扫描当前页确认新规则匹配结果后再启动'
      });
      return;
    }

    if (
      this.execConfig?.masterEnabled === true &&
      (this.blocker?.kind === 'emergency_stop' ||
        this.blocker?.kind === 'master_disabled' ||
        this.blocker?.kind === 'config_updated')
    ) {
      this.blocker = null;
    }

    this._syncBadges();
    this._emitUpdate();
  }

  /** 定位高亮页面中指定职位卡片 */
  highlightJob(jobKey, cardIndex = null) {
    let el = jobKey ? this.cardElementsMap.get(jobKey) : null;
    if (!el && Number.isInteger(cardIndex)) {
      const cards = this.adapter.scanJobCards();
      el = cards[cardIndex]?.element || null;
    }
    if (!el || !this.badgeOverlay) {
      return { ok: false, error: '当前页面未找到该职位卡片（可能已滚动移除）' };
    }
    this.badgeOverlay.highlightCard(el);
    return { ok: true, data: { highlighted: true } };
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    const intervalMs = Math.max(50, Number(this.timings.sessionHeartbeatMs) || HARD_LIMITS.SESSION_HEARTBEAT_MS);
    this.heartbeatTimer = setInterval(async () => {
      if (!this.isActive() || !this.sessionId) return;
      try {
        const res = await this.bridge.heartbeatSession({
          sessionId: this.sessionId,
          status: this.status,
          progress: {
            sent: this.sessionSentCount,
            scanned: this.evaluatedJobsMap.size
          }
        });
        if (!res?.ok) {
          await this._tripBreaker({
            targetStatus: EXEC_STATUS.PAUSED,
            kind: 'session_lost',
            title: '运行会话锁已失效',
            what: res?.error || '后台会话锁心跳校验未通过',
            sentStatus: '已暂停后续发送操作',
            nextStep: '检查配置与总开关状态后可重新启动'
          });
          return;
        }
        if (res.data?.sidePanelOpen === false) {
          await this.handleSidePanelState({ open: false });
        }
      } catch {
        // 下一次心跳重试
      }
    }, intervalMs);
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async _releaseLockSafely(reason, sessionIdOverride = null) {
    const sid = sessionIdOverride || this.sessionId;
    if (!sid) return;
    try {
      await this.bridge.releaseSessionLock?.({ sessionId: sid, reason });
    } catch {
      // 忽略释放锁时的网络/SW休眠报错
    }
  }

  _acquireWakeLockSafely() {
    try {
      const res = this.adapter?.acquireScreenWakeLock?.();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {
      // 防息屏失败绝不影响主流程
    }
  }

  _releaseWakeLockSafely() {
    try {
      const res = this.adapter?.releaseScreenWakeLock?.();
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {
      // 忽略防息屏锁释放异常
    }
  }

  _launchLoop() {
    this.abortController = new AbortController();
    this.status = EXEC_STATUS.RUNNING;
    this._startHeartbeat();
    this._acquireWakeLockSafely();
    this._syncBadges();
    this._emitUpdate();

    this.loopPromise = this._runLoop(this.abortController.signal).finally(() => {
      this._stopHeartbeat();
      this._releaseWakeLockSafely();
    });
  }

  /** 循环中随时复查所有运行时熔断条件 */
  async _checkRuntimeGuards(signal) {
    if (signal?.aborted || !this.isActive()) {
      return false;
    }

    if (!this.sidePanelOpen) {
      await this.handleSidePanelState({ open: false });
      return false;
    }

    if (this.adapter.isDocumentVisible && !this.adapter.isDocumentVisible()) {
      await this.handleVisibilityChange(false);
      return false;
    }

    const currentUrl = this.adapter.getCurrentUrl ? this.adapter.getCurrentUrl() : '';
    if (this.startUrl && currentUrl && currentUrl !== this.startUrl) {
      await this.handleUrlChange(currentUrl);
      return false;
    }

    const page = this.adapter.detectPage();
    if (!page.canAutoExec) {
      await this._tripBreaker({
        targetStatus: page.loggedIn ? EXEC_STATUS.PAUSED : EXEC_STATUS.BLOCKED,
        kind: page.loggedIn ? 'unsupported_page' : 'login_required',
        title: page.loggedIn ? '页面已离开支持的职位页' : '检测到登录态失效',
        what: page.reason || '当前页面不再满足自动执行条件',
        sentStatus: '已停止后续发送操作',
        nextStep: page.loggedIn ? '请返回 BOSS 职位列表页后重试' : '请重新登录 BOSS 直聘后再操作'
      });
      return false;
    }

    const risk = this.adapter.detectRiskOrBlocker();
    if (risk.blocked) {
      const isQuotaWarning = risk.kind === 'communication_quota_warning';
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: risk.kind || 'risk_control',
        title:
          risk.kind === 'communication_limit'
            ? '今日沟通已达平台上限'
            : isQuotaWarning
              ? '检测到 BOSS 剩余沟通额度提醒，已暂停'
              : risk.kind === 'login_required'
                ? '检测到登录失效'
                : '检测到风控/验证码/阻断弹窗',
        what: risk.message,
        sentStatus: '在发送前及时拦截，未向当前岗位发出消息',
        nextStep:
          risk.kind === 'communication_limit'
            ? '今日平台沟通额度已用完，请明天再试，无需继续点击恢复'
            : isQuotaWarning
              ? '请在 BOSS 页面点击「确定/知道了」关闭提醒弹窗后，按需点击「恢复」继续执行'
              : '请在 BOSS 页面人工完成验证或处理弹窗后再决定是否恢复',
        level: isQuotaWarning ? 'warn' : 'error',
        detail: risk.detail ? { blockerText: risk.detail } : null
      });
      return false;
    }

    return true;
  }

  /** 检查每日硬上限（≤ 300） */
  _hasReachedDailyLimit() {
    const stats = computeStats(this.recordsMap, this.execConfig, this.nowFn());
    this.latestStats = stats;
    const limit = clamp(
      stats.today.dailyLimit,
      HARD_LIMITS.MIN_DAILY_LIMIT,
      HARD_LIMITS.MAX_DAILY_LIMIT,
      DEFAULT_EXEC_CONFIG.dailyLimit
    );
    return stats.today.greetedCount >= limit;
  }

  /** 主受监督持续自动执行循环 */
  async _runLoop(signal) {
    try {
      while (!signal.aborted && this.isActive()) {
        if (!(await this._checkRuntimeGuards(signal))) return;

        if (this._hasReachedDailyLimit()) {
          await this._finishCompleted(
            `已达到今日沟通上限（${this.latestStats.today.greetedCount} / ${this.latestStats.today.dailyLimit}），自动结束本次执行`
          );
          return;
        }

        if (this._hasReachedSessionLimit()) {
          const sessionLimit = this._getEffectiveSessionLimit();
          await this._finishCompleted(
            `已达到本次执行沟通上限（${this.sessionSentCount} / ${sessionLimit}），自动结束本次执行`
          );
          return;
        }

        // 若上次在冷却窗口内暂停/中断后恢复，先补足剩余冷却倒计时再继续打招呼，防止短时连发
        if (!(await this._resumePendingCooldownIfNeeded(signal))) return;

        const page = this.adapter.detectPage();
        if (page.pageType === PAGE_TYPES.JOB_DETAIL) {
          await this._processStandaloneDetailPage(signal);
          return;
        }

        const cards = this.adapter.scanJobCards();
        const unprocessedCards = [];
        const batchSeenKeys = new Set();
        for (const card of cards) {
          const identity = buildJobIdentity(card);
          if (card.element) {
            this.cardElementsMap.set(identity.jobKey, card.element);
          }
          if (batchSeenKeys.has(identity.jobKey) || this.processedCardKeys.has(identity.jobKey)) {
            continue;
          }
          batchSeenKeys.add(identity.jobKey);
          unprocessedCards.push({ card, identity });
        }

        if (unprocessedCards.length === 0) {
          const loadedMore = await this._scrollAndWaitForNewCards(signal);
          if (!loadedMore) return;
          continue;
        }

        // 重置空滚动计数（有可处理卡片）
        this.scrollInfo.emptyScrollCount = 0;

        for (const { card, identity } of unprocessedCards) {
          if (!(await this._checkRuntimeGuards(signal))) return;

          if (this._hasReachedDailyLimit()) {
            await this._finishCompleted(
              `已达到今日沟通上限（${this.latestStats.today.greetedCount} / ${this.latestStats.today.dailyLimit}），自动结束本次执行`
            );
            return;
          }

          if (this._hasReachedSessionLimit()) {
            const sessionLimit = this._getEffectiveSessionLimit();
            await this._finishCompleted(
              `已达到本次执行沟通上限（${this.sessionSentCount} / ${sessionLimit}），自动结束本次执行`
            );
            return;
          }

          const sentThisCard = await this._processSingleCard(card, identity, signal);
          if (!this.isActive() || signal.aborted) return;

          if (sentThisCard) {
            if (this._hasReachedDailyLimit()) {
              await this._finishCompleted(
                `已达到今日沟通上限（${this.latestStats.today.greetedCount} / ${this.latestStats.today.dailyLimit}），自动结束本次执行`
              );
              return;
            }
            if (this._hasReachedSessionLimit()) {
              const sessionLimit = this._getEffectiveSessionLimit();
              await this._finishCompleted(
                `已达到本次执行沟通上限（${this.sessionSentCount} / ${sessionLimit}），自动结束本次执行`
              );
              return;
            }
            const cooledDown = await this._runRandomCooldown(signal);
            if (!cooledDown) return;
          }
        }
      }
    } catch (err) {
      if (isAbortError(err)) return;
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'runtime_error',
        title: '自动执行发生未预期异常',
        what: err?.message || '页面执行流程异常中断',
        sentStatus: '已立刻中止后续操作，请核查最近一条台账记录',
        nextStep: '刷新 BOSS 页面并核对台账状态后再决定是否继续',
        level: 'error',
        detail: { stack: String(err?.stack || '').slice(0, 300) }
      });
    }
  }

  /** 处理单个左侧卡片：预判去重 → 点卡片 → 等右侧同步与防串岗 → 5维打分 → 按钮校验 → 发送与确认 */
  async _processSingleCard(card, identity, signal) {
    const jobKey = identity.jobKey;
    if (this.processedCardKeys.has(jobKey)) {
      return false;
    }
    this.processedCardKeys.add(jobKey);

    this.currentJob = {
      jobKey,
      cardIndex: card.cardIndex,
      title: card.title || '未知职位',
      company: card.company || '未知公司',
      salaryRaw: sanitizeDisplaySalary(card.salaryRaw || ''),
      city: card.cityRaw || '',
      status: 'checking'
    };
    this._emitUpdate();

    // 1. 卡片级快速去重与“已沟通”跳过（减少无效点击）
    const effectiveRules = this._getEffectiveRules();
    const preEval = evaluateJob(card, this.profile, effectiveRules, this.recordsMap);
    if (preEval.dedup?.blocked) {
      const serialized = serializeEvaluatedJob(preEval);
      this.evaluatedJobsMap.set(jobKey, serialized);
      if (preEval.dedup.externalProcessed && !this.recordsMap[jobKey]) {
        await this._upsertRecordLocal(
          this._buildCompactRecord(preEval, card, {
            jobKey,
            status: JOB_STATUS.EXTERNAL_PROCESSED,
            reason: preEval.dedup.reason
          })
        );
      }
      this._syncBadges();
      this._emitUpdate();
      return false;
    }

    // 若卡片已直接命中排除规则（如标题/公司/城市/外包/实习/手工排除），直接跳过不点击
    if (preEval.status === JOB_STATUS.EXCLUDED) {
      const serialized = serializeEvaluatedJob(preEval);
      this.evaluatedJobsMap.set(jobKey, serialized);
      this._syncBadges();
      this._emitUpdate();
      return false;
    }

    // 卡片级无关岗位前置跳过：岗位为必需项且完整标题明确 0 分未命中时，
    // 即使点击查看详情也绝不可能达标（仅描述命中 55 分仍 satisfied === false），避免无效点击与防串岗误熔断
    const cleanCardTitle = cleanText(card.title || '');
    const titleTruncated = /(?:\.{2,}|…)$/.test(cleanCardTitle);
    const posDim = preEval.dimensions?.position;
    if (
      effectiveRules?.required?.position === true &&
      posDim?.configured === true &&
      posDim?.satisfied === false &&
      posDim?.rawScore === 0 &&
      cleanCardTitle &&
      !titleTruncated
    ) {
      const serialized = serializeEvaluatedJob(preEval);
      this.evaluatedJobsMap.set(jobKey, serialized);
      this._syncBadges();
      this._emitUpdate();
      await this._log({
        level: 'info',
        event: 'job_skipped',
        jobKey,
        title: preEval.title,
        company: preEval.company,
        score: preEval.totalScore,
        status: preEval.status,
        reason: preEval.skipReasons?.join('；') || '岗位标题未命中目标岗位关键词，前置跳过'
      });
      return false;
    }

    // 2. 点击左侧卡片以加载右侧详情面板
    if (card.element) {
      this._performProgrammaticClick(card.element, 'card');
    }

    const effectiveTimings = this._getEffectiveTimings();

    // 短暂切换缓冲，避免过快点击
    if (effectiveTimings.cardSwitchDelayMs > 0) {
      await sleep(effectiveTimings.cardSwitchDelayMs, signal);
    }

    // 3. 等待右侧详情同步并通过防串岗强校验（默认 5000ms，支持配置）
    const syncResult = await this._waitForRightDetailSync(card, signal);
    if (!syncResult.ok) {
      if (syncResult.aborted) return false;
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'detail_mismatch',
        title: '防串岗校验未通过，已暂停执行',
        what:
          syncResult.reason ||
          `点击左侧卡片后右侧详情未在 ${(effectiveTimings.detailSyncTimeoutMs / 1000).toFixed(1)} 秒内同步或岗位信息不一致`,
        sentStatus: '已阻止发送，未向任何招聘者发出消息',
        nextStep: '请检查页面右侧职位详情是否正常加载，确认一致后再点击「恢复」',
        level: 'warn'
      });
      return false;
    }

    const detail = syncResult.detail;

    // 4. 合并左侧卡片与右侧完整详情，执行完整 5 维规则评分
    const mergedRaw = {
      ...card,
      jobId: detail.jobId || card.jobId,
      title: detail.title || card.title,
      company: detail.company || card.company,
      salaryRaw: detail.salaryRaw || card.salaryRaw,
      cityRaw: pickPreferredCityRaw(card.cityRaw, detail.cityRaw),
      experienceRaw: detail.experienceRaw || card.experienceRaw,
      educationRaw: detail.educationRaw || card.educationRaw,
      tags: Array.from(new Set([...(card.tags || []), ...(detail.tags || [])])),
      description: detail.description || '',
      url: card.url || detail.url || '',
      alreadyCommunicated: Boolean(card.alreadyCommunicated || detail.alreadyCommunicated)
    };

    const evalRes = evaluateJob(mergedRaw, this.profile, this._getEffectiveRules(), this.recordsMap);
    const finalKey = evalRes.jobKey;
    this.processedCardKeys.add(finalKey);
    if (card.element) {
      this.cardElementsMap.set(finalKey, card.element);
    }

    const serialized = serializeEvaluatedJob(evalRes);
    this.evaluatedJobsMap.set(finalKey, serialized);
    this.currentJob = {
      jobKey: finalKey,
      cardIndex: card.cardIndex,
      title: evalRes.title,
      company: evalRes.company,
      salaryRaw: sanitizeDisplaySalary(evalRes.salaryRaw || ''),
      city: evalRes.city,
      status: evalRes.status
    };
    this._syncBadges();
    this._emitUpdate();

    // 连续解析失败熔断检查（默认连续 5 次，支持配置）
    if (evalRes.status === JOB_STATUS.PARSE_FAILED) {
      const maxParseFailures = this._getEffectiveTimings().maxParseFailures;
      this.consecutiveParseFailures += 1;
      await this._log({
        level: 'warn',
        event: 'job_parse_failed',
        jobKey: finalKey,
        title: evalRes.title,
        company: evalRes.company,
        status: JOB_STATUS.PARSE_FAILED,
        reason: `连续解析失败 ${this.consecutiveParseFailures}/${maxParseFailures}`
      });
      if (this.consecutiveParseFailures >= maxParseFailures) {
        await this._tripBreaker({
          targetStatus: EXEC_STATUS.BLOCKED,
          kind: 'parse_failures',
          title: '连续解析失败达到阈值，已自动暂停',
          what: `连续 ${this.consecutiveParseFailures} 个职位关键字段解析失败，可能 BOSS 页面结构已变化`,
          sentStatus: '未向失败岗位发送任何消息',
          nextStep: '请检查页面加载状态或刷新页面；若 BOSS 改版请联系更新选择器',
          level: 'error'
        });
      }
      return false;
    }
    this.consecutiveParseFailures = 0;

    // 不满足自动发送门槛 → 跳过（不冷却）
    if (!evalRes.eligibleForAuto) {
      if (evalRes.status === JOB_STATUS.EXTERNAL_PROCESSED && !this.recordsMap[finalKey]) {
        await this._upsertRecordLocal(
          this._buildCompactRecord(evalRes, mergedRaw, {
            jobKey: finalKey,
            status: JOB_STATUS.EXTERNAL_PROCESSED,
            reason: evalRes.skipReasons?.[0] || '页面已显示继续沟通'
          })
        );
      }
      await this._log({
        level: 'info',
        event: 'job_skipped',
        jobKey: finalKey,
        title: evalRes.title,
        company: evalRes.company,
        score: evalRes.totalScore,
        status: evalRes.status,
        reason: evalRes.skipReasons?.join('；') || '未达到自动沟通条件'
      });
      return false;
    }

    // 5. 发送前二次运行时门禁 + 防串岗复核 + 按钮唯一性与禁区校验
    if (!(await this._checkRuntimeGuards(signal))) return false;
    const latestDetail = this.adapter.readRightDetail();
    const reVerify = this.adapter.verifyDetailMatchesCard(card, latestDetail);
    if (!reVerify.matched) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'detail_mismatch',
        title: '发送前防串岗复核失败，已拦截发送',
        what: reVerify.reason,
        sentStatus: '已及时拦截，未点击发送按钮',
        nextStep: '请检查页面是否发生了切换，确认一致后再决定是否恢复',
        level: 'warn'
      });
      return false;
    }

    return await this._executeGreetFlow(evalRes, mergedRaw, signal);
  }

  /** 独立职位详情页（/job_detail/）单岗位执行 */
  async _processStandaloneDetailPage(signal) {
    const detail = this.adapter.readRightDetail();
    if (!detail) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'parse_failures',
        title: '未能读取职位详情页内容',
        what: '当前职位详情页关键区域不可见或未加载完成',
        sentStatus: '未发送任何消息',
        nextStep: '等待页面加载完成后重试'
      });
      return;
    }

    const evalRes = evaluateJob(detail, this.profile, this._getEffectiveRules(), this.recordsMap);
    const serialized = serializeEvaluatedJob(evalRes);
    this.evaluatedJobsMap.set(evalRes.jobKey, serialized);
    this._emitUpdate();

    if (evalRes.eligibleForAuto) {
      await this._executeGreetFlow(evalRes, detail, signal);
    }

    if (this.isActive() && !signal.aborted) {
      if (this._hasReachedSessionLimit()) {
        const sessionLimit = this._getEffectiveSessionLimit();
        await this._finishCompleted(
          `已达到本次执行沟通上限（${this.sessionSentCount} / ${sessionLimit}），自动结束本次执行`
        );
      } else {
        await this._finishCompleted('当前职位详情页处理完成');
      }
    }
  }

  /**
   * 核心发送闭环：
   * 按钮唯一性与危险语义校验 → 先落盘 sending → 点击「立即沟通」→ 等「已向BOSS发送消息」(6s)
   * → 落盘 sent → 点击「留在此页」→ 等待关闭(3s)
   */
  async _executeGreetFlow(evalRes, mergedRaw, signal) {
    const jobKey = evalRes.jobKey;
    const btnCheck = this.adapter.inspectActionButton();

    if (btnCheck.status === 'already_communicated') {
      await this._upsertRecordLocal(
        this._buildCompactRecord(evalRes, mergedRaw, {
          jobKey,
          status: JOB_STATUS.EXTERNAL_PROCESSED,
          reason: btnCheck.reason || '右侧按钮已显示继续沟通'
        })
      );
      this._updateEvaluatedStatus(jobKey, JOB_STATUS.EXTERNAL_PROCESSED, [btnCheck.reason]);
      return false;
    }

    if (btnCheck.status === 'forbidden') {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'forbidden_action',
        title: '检测到禁止点击的高风险按钮，已熔断',
        what: btnCheck.reason,
        sentStatus: '已绝对拦截，未点击危险按钮，未操作简历或投递',
        nextStep: '请人工查看该岗位页面，确认安全后跳过该岗位再继续',
        level: 'error'
      });
      return false;
    }

    if (btnCheck.status === 'ambiguous') {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'ambiguous_button',
        title: '主沟通按钮不唯一或语义不明，已拦截',
        what: btnCheck.reason,
        sentStatus: '已拦截，未点击任何按钮',
        nextStep: '请人工检查右侧按钮结构，确认无异常后再决定是否继续',
        level: 'warn'
      });
      return false;
    }

    if (btnCheck.status !== 'ready' || !btnCheck.element) {
      if (this.execConfig.stopOnFailure) {
        await this._tripBreaker({
          targetStatus: EXEC_STATUS.BLOCKED,
          kind: 'button_missing',
          title: '未定位到可用的「立即沟通」按钮',
          what: btnCheck.reason || '当前岗位缺少可点击的「立即沟通」按钮',
          sentStatus: '未点击发送，未向对方发送消息',
          nextStep: '请检查页面详情区域状态后再决定是否继续',
          level: 'warn'
        });
      } else {
        await this._upsertRecordLocal(
          this._buildCompactRecord(evalRes, mergedRaw, {
            jobKey,
            status: JOB_STATUS.FAILED,
            reason: btnCheck.reason || '缺少「立即沟通」按钮'
          })
        );
        this._updateEvaluatedStatus(jobKey, JOB_STATUS.FAILED, [btnCheck.reason]);
      }
      return false;
    }

    // Step 1: 先落盘 sending（先落盘再点击，防止崩溃/刷新后重复发送）
    const recordBase = this._buildCompactRecord(evalRes, mergedRaw, { jobKey });

    const sendingRes = await this._upsertRecordLocal({
      ...recordBase,
      status: JOB_STATUS.SENDING,
      reason: '准备点击「立即沟通」'
    });
    if (!sendingRes.ok) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'storage_error',
        title: '写入发送中状态失败，已中止点击',
        what: sendingRes.error || '无法在点击前写入 sending 去重记录',
        sentStatus: '未点击发送按钮，未发出消息',
        nextStep: '请检查扩展存储权限或重启侧边栏后再试',
        level: 'error'
      });
      return false;
    }

    this._updateEvaluatedStatus(jobKey, JOB_STATUS.SENDING);
    this._emitUpdate();

    // Step 2: 唯一精准点击「立即沟通」
    this._performProgrammaticClick(btnCheck.element, 'greet');

    // Step 3: 等待实测确认弹窗「已向BOSS发送消息」（6000ms）
    const confirmOutcome = await this._waitForGreetConfirmModal(signal);

    if (confirmOutcome.aborted) {
      // 点击瞬间被紧急停止或中断：标记 unknown_result 绝不重发
      await this._upsertRecordLocal({
        ...recordBase,
        status: JOB_STATUS.UNKNOWN_RESULT,
        reason: '点击「立即沟通」后等待确认期间执行被中断，结果未知（永不自动重试）'
      });
      this._updateEvaluatedStatus(jobKey, JOB_STATUS.UNKNOWN_RESULT, ['等待确认期间被中断，结果未知']);
      return false;
    }

    if (confirmOutcome.blocker) {
      const b = confirmOutcome.blocker;
      const isQuotaWarning = b.kind === 'communication_quota_warning';
      const postBtn = isQuotaWarning ? this.adapter.inspectActionButton?.() : null;
      const quotaWarningBtnChanged = isQuotaWarning && postBtn?.status === 'already_communicated';
      const isDefiniteNotSent =
        b.kind === 'communication_limit' ||
        (isQuotaWarning && !quotaWarningBtnChanged) ||
        b.kind === 'login_required' ||
        b.kind === 'resume_prompt';
      const fallbackStatus = isDefiniteNotSent ? JOB_STATUS.FAILED : JOB_STATUS.UNKNOWN_RESULT;
      await this._upsertRecordLocal({
        ...recordBase,
        status: fallbackStatus,
        reason: `点击后出现阻断提示：${b.message}`
      });
      this._updateEvaluatedStatus(jobKey, fallbackStatus, [b.message]);

      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: b.kind || 'risk_control',
        title:
          b.kind === 'communication_limit'
            ? '今日沟通已达平台上限'
            : isQuotaWarning
              ? '检测到 BOSS 剩余沟通额度提醒，已暂停'
              : '点击沟通后出现风控/异常弹窗',
        what: b.message,
        sentStatus:
          b.kind === 'communication_limit'
            ? '平台已达今日沟通上限，本次未向对方发送消息'
            : isQuotaWarning && !quotaWarningBtnChanged
              ? '平台弹出剩余额度提醒并拦截了本次点击，未向对方发送消息'
              : isDefiniteNotSent
                ? '平台阻断了本次沟通，已标记为发送失败'
                : '已点击发送但弹出风控/未知窗口，结果未知（已锁定禁止自动重发）',
        nextStep:
          b.kind === 'communication_limit'
            ? '今日平台沟通额度已用完，请明天再试，无需继续点击恢复'
            : isQuotaWarning
              ? '请在 BOSS 页面点击「确定/知道了」关闭提醒弹窗后，按需点击「恢复」继续执行'
              : '请人工在 BOSS 页面核实沟通状态并处理弹窗后再决定是否继续',
        level: isQuotaWarning && !quotaWarningBtnChanged ? 'warn' : 'error',
        detail: b.detail ? { blockerText: b.detail } : null
      });
      return false;
    }

    if (!confirmOutcome.found) {
      // 超时未见到「已向BOSS发送消息」弹窗 → 严格记 unknown_result 并熔断，永不重试
      const confirmTimeoutMs = this._getEffectiveTimings().modalConfirmTimeoutMs;
      const timeoutReason = `点击「立即沟通」后 ${(confirmTimeoutMs / 1000).toFixed(1)} 秒内未出现「已向BOSS发送消息」确认弹窗，结果未知（禁止自动重试）`;
      await this._upsertRecordLocal({
        ...recordBase,
        status: JOB_STATUS.UNKNOWN_RESULT,
        reason: timeoutReason
      });
      this._updateEvaluatedStatus(jobKey, JOB_STATUS.UNKNOWN_RESULT, [timeoutReason]);
      await this._log({
        level: 'error',
        event: 'greet_unknown_result',
        jobKey,
        title: evalRes.title,
        company: evalRes.company,
        score: evalRes.totalScore,
        status: JOB_STATUS.UNKNOWN_RESULT,
        reason: timeoutReason,
        detail: this._safeDiagnostics()
      });

      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'unknown_result',
        title: '沟通结果未知，已熔断并锁定禁止重发',
        what: timeoutReason,
        sentStatus: '结果未知（系统已锁定该岗位永不自动重试）',
        nextStep: '请前往 BOSS「沟通」页人工核实是否已发出，并在「沟通统计」中手工修正状态',
        level: 'error'
      });
      return false;
    }

    // Step 4: 见到「已向BOSS发送消息」或按钮明确变为「继续沟通」→ 立即落盘 sent
    const sentReason = confirmOutcome.confirmedByButtonChange
      ? `自动打招呼成功（按钮已切换为继续沟通；得分 ${evalRes.totalScore}，完整度 ${evalRes.completeness}%）`
      : `自动打招呼成功（得分 ${evalRes.totalScore}，完整度 ${evalRes.completeness}%）`;
    const sentAt = this.nowFn();
    await this._upsertRecordLocal({
      ...recordBase,
      status: JOB_STATUS.SENT,
      sentAt,
      reason: ''
    });
    this.sessionSentCount += 1;
    this._armCooldownWindow(sentAt);
    this._updateEvaluatedStatus(jobKey, JOB_STATUS.SENT, []);
    await this._log({
      level: 'info',
      event: 'greet_sent',
      jobKey,
      title: evalRes.title,
      company: evalRes.company,
      score: evalRes.totalScore,
      status: JOB_STATUS.SENT,
      reason: sentReason
    });
    this._emitUpdate();

    // 若平台未弹确认框而是直接将按钮变为「继续沟通」，无需点击「留在此页」
    if (confirmOutcome.confirmedByButtonChange && !confirmOutcome.modal) {
      return true;
    }

    // Step 5: 唯一定位并点击「留在此页」（绝不误点「继续沟通」），等待弹窗关闭（3000ms）
    const modal = confirmOutcome.modal;
    if (!modal?.stayButton) {
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'stay_button_missing',
        title: '未能唯一定位「留在此页」按钮，已暂停',
        what: modal?.ambiguousStayButton
          ? '确认弹窗中存在多个「留在此页」候选按钮，为避免误点「继续沟通」已暂停'
          : '确认弹窗中未找到「留在此页」按钮，绝不点击「继续沟通」',
        sentStatus: '本条打招呼消息已成功发出并记为「已发送」',
        nextStep: '请手动点击页面弹窗中的「留在此页」后再点击「恢复」',
        level: 'warn'
      });
      return false;
    }

    this._performProgrammaticClick(modal.stayButton, 'stay');
    const closed = await this._waitForGreetModalClose(signal);
    if (!closed.ok) {
      if (closed.aborted) return false;
      await this._tripBreaker({
        targetStatus: EXEC_STATUS.BLOCKED,
        kind: 'modal_close_timeout',
        title: '「留在此页」确认弹窗未关闭，已暂停',
        what: `点击「留在此页」后 ${(this.timings.modalCloseTimeoutMs / 1000).toFixed(1)} 秒内弹窗仍未消失`,
        sentStatus: '本条打招呼消息已成功发出并记为「已发送」',
        nextStep: '请手动关闭页面确认弹窗后再决定是否点击「恢复」',
        level: 'warn'
      });
      return false;
    }

    return true;
  }

  /** 等待右侧详情面板同步并满足防串岗强校验（默认 5000ms，支持配置） */
  async _waitForRightDetailSync(card, signal) {
    const effectiveTimings = this._getEffectiveTimings();
    const deadline = this.nowFn() + Math.max(20, effectiveTimings.detailSyncTimeoutMs);
    let lastReason = '右侧详情面板未加载';

    while (!signal.aborted && this.isActive()) {
      const risk = this.adapter.detectRiskOrBlocker();
      if (risk.blocked) {
        const isQuotaWarning = risk.kind === 'communication_quota_warning';
        await this._tripBreaker({
          targetStatus: EXEC_STATUS.BLOCKED,
          kind: risk.kind || 'risk_control',
          title:
            risk.kind === 'communication_limit'
              ? '今日沟通已达平台上限'
              : isQuotaWarning
                ? '检测到 BOSS 剩余沟通额度提醒，已暂停'
                : '等待详情加载期间检测到页面阻断提示',
          what: risk.message,
          sentStatus: '尚未发送，未向对方发出消息',
          nextStep:
            risk.kind === 'communication_limit'
              ? '今日平台沟通额度已用完，请明天再试，无需继续点击恢复'
              : isQuotaWarning
                ? '请在 BOSS 页面点击「确定/知道了」关闭提醒弹窗后，按需点击「恢复」继续执行'
                : '请手工处理页面验证或弹窗后再操作',
          level: isQuotaWarning ? 'warn' : 'error',
          detail: risk.detail ? { blockerText: risk.detail } : null
        });
        return { ok: false, aborted: true, reason: risk.message };
      }

      const detail = this.adapter.readRightDetail();
      if (detail) {
        const check = this.adapter.verifyDetailMatchesCard(card, detail);
        if (check.matched) {
          return { ok: true, detail };
        }
        lastReason = check.reason;
      }

      if (this.nowFn() >= deadline) {
        return { ok: false, aborted: false, reason: lastReason };
      }

      await sleep(Math.min(this.timings.pollIntervalMs, Math.max(1, deadline - this.nowFn())), signal);
    }

    return { ok: false, aborted: true, reason: '执行已中止' };
  }

  /** 等待「已向BOSS发送消息」实测确认弹窗，或明确观测到按钮切换为「继续沟通」（默认 6000ms，支持配置） */
  async _waitForGreetConfirmModal(signal) {
    const modalConfirmTimeoutMs = this._getEffectiveTimings().modalConfirmTimeoutMs;
    const deadline = this.nowFn() + Math.max(20, modalConfirmTimeoutMs);
    let buttonChangedSince = null;
    const buttonConfirmGraceMs = Math.min(400, Math.max(20, Math.floor(modalConfirmTimeoutMs / 4)));

    while (!signal.aborted && this.isActive()) {
      const modal = this.adapter.findGreetSuccessModal();
      if (modal?.found) {
        return { found: true, modal, confirmedByButtonChange: false, aborted: false, blocker: null };
      }

      const risk = this.adapter.detectRiskOrBlocker();
      if (risk.blocked) {
        return { found: false, modal: null, confirmedByButtonChange: false, aborted: false, blocker: risk };
      }

      // 辅助可验证回执：点击前已校验为「立即沟通」，若无风控弹窗且平台主动将按钮切换为「继续沟通」，宽限期后确认为已发送
      const postBtn = this.adapter.inspectActionButton?.();
      if (postBtn?.status === 'already_communicated') {
        if (buttonChangedSince === null) {
          buttonChangedSince = this.nowFn();
        } else if (this.nowFn() - buttonChangedSince >= buttonConfirmGraceMs) {
          return { found: true, modal: null, confirmedByButtonChange: true, aborted: false, blocker: null };
        }
      } else {
        buttonChangedSince = null;
      }

      if (this.nowFn() >= deadline) {
        if (buttonChangedSince !== null) {
          return { found: true, modal: null, confirmedByButtonChange: true, aborted: false, blocker: null };
        }
        return { found: false, modal: null, confirmedByButtonChange: false, aborted: false, blocker: null };
      }

      try {
        await sleep(Math.min(this.timings.pollIntervalMs, Math.max(1, deadline - this.nowFn())), signal);
      } catch (err) {
        if (isAbortError(err)) {
          return { found: false, modal: null, confirmedByButtonChange: false, aborted: true, blocker: null };
        }
        throw err;
      }
    }

    return { found: false, modal: null, confirmedByButtonChange: false, aborted: true, blocker: null };
  }

  /** 等待「已向BOSS发送消息」弹窗关闭（3000ms） */
  async _waitForGreetModalClose(signal) {
    const deadline = this.nowFn() + Math.max(20, this.timings.modalCloseTimeoutMs);

    while (!signal.aborted && this.isActive()) {
      const modal = this.adapter.findGreetSuccessModal();
      if (!modal?.found) {
        return { ok: true, aborted: false };
      }
      if (this.nowFn() >= deadline) {
        return { ok: false, aborted: false };
      }
      try {
        await sleep(Math.min(this.timings.pollIntervalMs, Math.max(1, deadline - this.nowFn())), signal);
      } catch (err) {
        if (isAbortError(err)) {
          return { ok: false, aborted: true };
        }
        throw err;
      }
    }

    return { ok: false, aborted: true };
  }

  /** 清空待续冷却截止时间戳（正常走完冷却、停止、急停或新会话启动时调用） */
  _clearPendingCooldownWindow() {
    this.cooldownDeadlineAt = 0;
    this.cooldownDisplayTotalMs = 0;
    this.cooldownTotalSec = 0;
  }

  /** 为刚发出的打招呼锁定随机冷却截止时间（暂停期间不重置，恢复时自动续跑剩余时间） */
  _armCooldownWindow(baseTs = this.nowFn()) {
    const minSec = clamp(
      Number(this.execConfig.minIntervalSec ?? DEFAULT_EXEC_CONFIG.minIntervalSec),
      HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
      HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
      DEFAULT_EXEC_CONFIG.minIntervalSec
    );
    const maxSec = clamp(
      Number(this.execConfig.maxIntervalSec ?? DEFAULT_EXEC_CONFIG.maxIntervalSec),
      HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
      HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
      DEFAULT_EXEC_CONFIG.maxIntervalSec
    );

    const totalSec = pickRandomIntervalSec(minSec, maxSec, this.rng);
    const displayTotalMs = Math.round(totalSec * 1000);
    const scale = Math.max(0.0001, Number(this.timings.cooldownScale) || 1);
    const actualDurationMs = Math.max(1, Math.round(displayTotalMs * scale));

    this.cooldownTotalSec = totalSec;
    this.cooldownDisplayTotalMs = displayTotalMs;
    this.cooldownDeadlineAt = baseTs + actualDurationMs;
  }

  /** 恢复执行时若上次发送的冷却保护窗尚未过期，继续倒计时直到满额 */
  async _resumePendingCooldownIfNeeded(signal) {
    if (!this.cooldownDeadlineAt) return true;
    if (this.cooldownDeadlineAt <= this.nowFn()) {
      this._clearPendingCooldownWindow();
      return true;
    }
    return await this._runCooldownUntil(signal);
  }

  /** 执行 40.0~80.0s（1 位小数）随机冷却倒计时，每 100ms 刷新并推送 SidePanel */
  async _runRandomCooldown(signal) {
    if (!this.cooldownDeadlineAt) {
      this._armCooldownWindow(this.nowFn());
    }
    return await this._runCooldownUntil(signal);
  }

  /** 沿已锁定的冷却截止时间戳倒计时；若中途暂停/熔断则保留截止时间供 resume() 续跑 */
  async _runCooldownUntil(signal) {
    const endAt = this.cooldownDeadlineAt;
    const displayTotalMs = this.cooldownDisplayTotalMs;
    const totalSec = this.cooldownTotalSec;
    const scale = Math.max(0.0001, Number(this.timings.cooldownScale) || 1);
    const tickMs = Math.max(5, Number(this.timings.countdownTickMs) || 100);

    const initActualRemaining = Math.max(0, endAt - this.nowFn());
    if (initActualRemaining <= 0) {
      this._clearPendingCooldownWindow();
      return true;
    }

    const initDisplayRemaining =
      scale === 1 ? initActualRemaining : Math.round(initActualRemaining / scale);
    const initProgress =
      displayTotalMs > 0
        ? clamp(Math.round(((displayTotalMs - initDisplayRemaining) / displayTotalMs) * 100), 0, 100, 0)
        : 100;

    this.status = EXEC_STATUS.COOLDOWN;
    this.cooldown = {
      active: true,
      totalSec,
      totalMs: displayTotalMs,
      remainingMs: initDisplayRemaining,
      remainingText: formatCountdownSec(initDisplayRemaining),
      progress: initProgress
    };
    this._emitUpdate();

    let lastGuardCheck = this.nowFn();
    while (!signal.aborted && this.isActive()) {
      const now = this.nowFn();
      const actualRemaining = Math.max(0, endAt - now);
      const displayRemaining = scale === 1 ? actualRemaining : Math.round(actualRemaining / scale);
      const progress = displayTotalMs > 0
        ? clamp(Math.round(((displayTotalMs - displayRemaining) / displayTotalMs) * 100), 0, 100, 0)
        : 100;

      this.cooldown = {
        active: actualRemaining > 0,
        totalSec,
        totalMs: displayTotalMs,
        remainingMs: displayRemaining,
        remainingText: formatCountdownSec(displayRemaining),
        progress
      };
      this._emitUpdate();

      if (actualRemaining <= 0) {
        break;
      }

      if (now - lastGuardCheck >= 250 || scale < 1) {
        lastGuardCheck = now;
        if (!(await this._checkRuntimeGuards(signal))) {
          return false;
        }
      }

      await sleep(Math.min(tickMs, actualRemaining), signal);
    }

    if (signal.aborted || !this.isActive()) return false;

    this._clearPendingCooldownWindow();
    this.cooldown = this._createEmptyCooldown();
    this.status = EXEC_STATUS.RUNNING;
    this._emitUpdate();
    return true;
  }

  /** 向下滚动左侧列表并等待新卡片（默认 4500ms），连续空滚动达阈值自动 completed 结束 */
  async _scrollAndWaitForNewCards(signal) {
    const effectiveTimings = this._getEffectiveTimings();
    this.scrollInfo.maxEmptyScrolls = effectiveTimings.maxEmptyScrolls;
    this.status = EXEC_STATUS.SCROLLING;
    this.scrollInfo.totalScrolls += 1;
    this._emitUpdate();

    this.adapter.scrollJobListDown();

    const deadline = this.nowFn() + Math.max(20, effectiveTimings.scrollWaitTimeoutMs);
    while (!signal.aborted && this.isActive()) {
      if (!(await this._checkRuntimeGuards(signal))) return false;

      const cards = this.adapter.scanJobCards();
      const hasNew = cards.some((c) => !this.processedCardKeys.has(buildJobIdentity(c).jobKey));
      if (hasNew) {
        this.scrollInfo.emptyScrollCount = 0;
        this.status = EXEC_STATUS.RUNNING;
        this._emitUpdate();
        return true;
      }

      if (this.nowFn() >= deadline) {
        break;
      }

      await sleep(Math.min(this.timings.pollIntervalMs, Math.max(1, deadline - this.nowFn())), signal);
    }

    if (signal.aborted || !this.isActive()) return false;

    const maxEmptyScrolls = this._getEffectiveTimings().maxEmptyScrolls;
    this.scrollInfo.maxEmptyScrolls = maxEmptyScrolls;
    this.scrollInfo.emptyScrollCount += 1;
    await this._log({
      level: 'info',
      event: 'empty_scroll',
      reason: `向下滚动未加载到新职位（连续空滚动 ${this.scrollInfo.emptyScrollCount} / ${maxEmptyScrolls}）`
    });

    if (this.scrollInfo.emptyScrollCount >= maxEmptyScrolls) {
      await this._finishCompleted(
        `连续 ${this.scrollInfo.emptyScrollCount} 次向下滚动未加载到新职位，已自动结束本次执行`
      );
      return false;
    }

    this.status = EXEC_STATUS.RUNNING;
    this._emitUpdate();
    return true;
  }

  async _finishCompleted(reason) {
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    const activeSessionId = this.sessionId;
    this.status = EXEC_STATUS.COMPLETED;
    this.cooldown = this._createEmptyCooldown();
    this._clearPendingCooldownWindow();
    this.currentJob = null;
    await this._releaseLockSafely(reason, activeSessionId);
    await this._log({
      level: 'info',
      event: 'execution_completed',
      sessionId: activeSessionId,
      status: EXEC_STATUS.COMPLETED,
      reason
    });
    if (this.sessionId === activeSessionId) {
      this.sessionId = null;
    }
    this._syncBadges();
    this._emitUpdate();
  }

  /** 构造精简台账对象，绝不写入 DOM element / description / tags / 私用区乱码薪资 */
  _buildCompactRecord(evalRes, rawJob = {}, extra = {}) {
    const jobKey = extra.jobKey || evalRes?.jobKey || '';
    return {
      jobKey,
      urlJobId: evalRes?.identity?.urlJobId ?? rawJob?.urlJobId ?? null,
      domJobId: evalRes?.identity?.domJobId ?? rawJob?.domJobId ?? null,
      fingerprint: evalRes?.identity?.fingerprint ?? null,
      fingerprintKey: evalRes?.identity?.fingerprintKey ?? null,
      title: cleanText(evalRes?.title || rawJob?.title || ''),
      company: cleanText(evalRes?.company || rawJob?.company || ''),
      city: cleanText(evalRes?.city || rawJob?.city || rawJob?.cityRaw || ''),
      salaryRaw: sanitizeDisplaySalary(evalRes?.salaryRaw ?? rawJob?.salaryRaw ?? ''),
      url: cleanText(evalRes?.url || rawJob?.url || ''),
      score: typeof evalRes?.totalScore === 'number' ? evalRes.totalScore : null,
      completeness: typeof evalRes?.completeness === 'number' ? evalRes.completeness : null,
      ...extra
    };
  }

  async _upsertRecordLocal(record) {
    const res = await this.bridge.upsertRecord({ record });
    if (res?.ok && res.data?.record) {
      this.recordsMap[res.data.record.jobKey] = res.data.record;
      if (res.data.stats) {
        this.latestStats = res.data.stats;
      }
      return { ok: true, data: res.data };
    }
    return { ok: false, error: res?.error || '台账写入失败' };
  }

  _updateEvaluatedStatus(jobKey, nextStatus, extraReasons = null) {
    const existing = this.evaluatedJobsMap.get(jobKey);
    if (existing) {
      const updated = {
        ...existing,
        status: nextStatus,
        statusLabel: JOB_STATUS_LABELS[nextStatus] || nextStatus,
        eligibleForAuto: nextStatus === JOB_STATUS.READY
      };
      if (Array.isArray(extraReasons)) {
        updated.skipReasons = extraReasons.filter(Boolean);
      }
      this.evaluatedJobsMap.set(jobKey, updated);
    }
    if (this.currentJob && this.currentJob.jobKey === jobKey) {
      this.currentJob = { ...this.currentJob, status: nextStatus };
    }
    this._syncBadges();
  }

  destroy() {
    this.destroyed = true;
    this._stopHeartbeat();
    this._releaseWakeLockSafely();
    this.abortController?.abort();
    this.badgeOverlay?.destroy();
  }
}

export function createAutoExecutor(options) {
  return new AutoExecutor(options);
}
