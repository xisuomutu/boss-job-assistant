/**
 * 统一本地存储层（全部收口到 chrome.storage.local，零 IndexedDB 双库割裂）
 * 支持注入内存后端以便在 Node.js 环境下运行完整单元测试
 */

import {
  APP_VERSION,
  DEFAULT_EXEC_CONFIG,
  DEFAULT_PROFILE,
  DEFAULT_RULES,
  HARD_LIMITS,
  STORAGE_KEYS,
  UI_THEMES
} from './constants.js';
import { clamp, deepClone, parseTimestampMs, repairAliasMap } from './utils.js';

function getDefaultArea() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return chrome.storage.local;
  }
  throw new Error('chrome.storage.local 不可用');
}

/** 创建可测试的存储适配器（默认使用 chrome.storage.local） */
export function createStorageAdapter(storageArea = null) {
  const area = storageArea || getDefaultArea();

  async function getRaw(keys) {
    return await area.get(keys);
  }

  async function setRaw(obj) {
    await area.set(obj);
  }

  /** 规范化并合并求职条件默认值（自动兼容剥离旧版遗留薪资字段） */
  function normalizeProfile(raw = {}) {
    const base = deepClone(DEFAULT_PROFILE);
    const merged = { ...base, ...(raw || {}) };
    delete merged.minSalaryK;
    delete merged.maxSalaryK;
    merged.targetPositions = Array.isArray(merged.targetPositions)
      ? [...new Set(merged.targetPositions.map((s) => String(s).trim()).filter(Boolean))]
      : [];
    merged.targetCities = Array.isArray(merged.targetCities)
      ? [...new Set(merged.targetCities.map((s) => String(s).trim()).filter(Boolean))]
      : [];
    merged.skills = Array.isArray(merged.skills)
      ? [...new Set(merged.skills.map((s) => String(s).trim()).filter(Boolean))]
      : [];
    if (
      merged.experienceYears === null ||
      merged.experienceYears === undefined ||
      merged.experienceYears === ''
    ) {
      merged.experienceYears = null;
    } else {
      merged.experienceYears = clamp(merged.experienceYears, 0, 50, 0);
    }
    merged.allowRemote = Boolean(merged.allowRemote);
    merged.confirmed = Boolean(merged.confirmed);
    merged.version = Number(merged.version) || 0;
    return merged;
  }

  /** 规范化并合并规则配置默认值（5 维权重，自动兼容旧版含薪资字段的备份） */
  function normalizeRules(raw = {}) {
    const base = deepClone(DEFAULT_RULES);
    const rawWeights = raw?.weights || {};
    const weights = {};
    for (const k of Object.keys(base.weights)) {
      weights[k] = clamp(rawWeights[k], 0, 100, base.weights[k]);
    }

    const rawReq = raw?.required || {};
    const required = {
      position: rawReq.position !== undefined ? Boolean(rawReq.position) : base.required.position,
      city: rawReq.city !== undefined ? Boolean(rawReq.city) : base.required.city,
      experience:
        rawReq.experience !== undefined ? Boolean(rawReq.experience) : base.required.experience,
      education:
        rawReq.education !== undefined ? Boolean(rawReq.education) : base.required.education,
      strictMissing:
        rawReq.strictMissing !== undefined
          ? Boolean(rawReq.strictMissing)
          : base.required.strictMissing,
      skills: Array.isArray(rawReq.skills)
        ? [...new Set(rawReq.skills.map((s) => String(s).trim()).filter(Boolean))]
        : []
    };

    const rawExc = raw?.exclude || {};
    const exclude = {};
    for (const arrKey of [
      'titleKeywords',
      'companyKeywords',
      'descriptionKeywords',
      'cities',
      'workModes',
      'manualJobIds'
    ]) {
      const sourceArr = rawExc[arrKey] !== undefined ? rawExc[arrKey] : base.exclude[arrKey];
      exclude[arrKey] = Array.isArray(sourceArr)
        ? [...new Set(sourceArr.map((s) => String(s).trim()).filter(Boolean))]
        : [];
    }

    const merged = {
      enableBuiltinPositionAliases:
        raw?.enableBuiltinPositionAliases !== undefined
          ? Boolean(raw.enableBuiltinPositionAliases)
          : base.enableBuiltinPositionAliases,
      weights,
      required,
      exclude,
      thresholds: { ...base.thresholds, ...(raw?.thresholds || {}) },
      customAliases: {
        positions: repairAliasMap(raw?.customAliases?.positions || {}),
        skills: repairAliasMap(raw?.customAliases?.skills || {}),
        cities: repairAliasMap(raw?.customAliases?.cities || {})
      }
    };

    merged.thresholds.candidateMinScore = clamp(merged.thresholds.candidateMinScore, 0, 100, 55);
    merged.thresholds.autoSendMinScore = clamp(merged.thresholds.autoSendMinScore, 0, 100, 70);
    if (merged.thresholds.autoSendMinScore < merged.thresholds.candidateMinScore) {
      merged.thresholds.autoSendMinScore = merged.thresholds.candidateMinScore;
    }
    merged.thresholds.minCompleteness = clamp(merged.thresholds.minCompleteness, 0, 100, 70);
    return merged;
  }

  function clampInt(val, min, max, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return clamp(Math.round(num), min, max, fallback);
  }

  function clampOneDecimal(val, min, max, fallback) {
    if (val === null || val === undefined || val === '') return fallback;
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    const rounded = Math.round(clamp(num, min, max, fallback) * 10) / 10;
    return clamp(rounded, min, max, fallback);
  }

  /** 规范化执行配置并强制执行不可突破的硬限制 */
  function normalizeExecConfig(raw = {}) {
    const base = deepClone(DEFAULT_EXEC_CONFIG);
    const merged = { ...base, ...(raw || {}) };

    merged.dailyLimit = clampInt(
      merged.dailyLimit,
      HARD_LIMITS.MIN_DAILY_LIMIT,
      HARD_LIMITS.MAX_DAILY_LIMIT,
      DEFAULT_EXEC_CONFIG.dailyLimit
    );

    if (
      merged.sessionLimit === null ||
      merged.sessionLimit === undefined ||
      merged.sessionLimit === ''
    ) {
      merged.sessionLimit = DEFAULT_EXEC_CONFIG.sessionLimit;
    } else {
      const rawSessionLimit = Number(merged.sessionLimit);
      merged.sessionLimit =
        !Number.isFinite(rawSessionLimit) || rawSessionLimit <= 0
          ? DEFAULT_EXEC_CONFIG.sessionLimit
          : clamp(
              Math.round(rawSessionLimit),
              HARD_LIMITS.MIN_SESSION_LIMIT,
              HARD_LIMITS.MAX_SESSION_LIMIT,
              DEFAULT_EXEC_CONFIG.sessionLimit
            );
    }

    const minVal = clampOneDecimal(
      merged.minIntervalSec,
      HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
      HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
      DEFAULT_EXEC_CONFIG.minIntervalSec
    );
    const maxVal = clampOneDecimal(
      merged.maxIntervalSec,
      HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
      HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
      DEFAULT_EXEC_CONFIG.maxIntervalSec
    );
    merged.minIntervalSec = Math.min(minVal, maxVal);
    merged.maxIntervalSec = Math.max(minVal, maxVal);

    merged.maxEmptyScrolls = clampInt(
      merged.maxEmptyScrolls,
      HARD_LIMITS.MIN_EMPTY_SCROLLS,
      HARD_LIMITS.MAX_EMPTY_SCROLLS,
      DEFAULT_EXEC_CONFIG.maxEmptyScrolls
    );
    merged.maxConsecutiveParseFailures = clampInt(
      merged.maxConsecutiveParseFailures,
      HARD_LIMITS.MIN_PARSE_FAILURES,
      HARD_LIMITS.MAX_PARSE_FAILURES,
      DEFAULT_EXEC_CONFIG.maxConsecutiveParseFailures
    );
    merged.cardSwitchDelaySec = clampOneDecimal(
      merged.cardSwitchDelaySec,
      HARD_LIMITS.MIN_CARD_SWITCH_DELAY_SEC,
      HARD_LIMITS.MAX_CARD_SWITCH_DELAY_SEC,
      DEFAULT_EXEC_CONFIG.cardSwitchDelaySec
    );
    merged.detailSyncTimeoutSec = clampOneDecimal(
      merged.detailSyncTimeoutSec,
      HARD_LIMITS.MIN_DETAIL_SYNC_TIMEOUT_SEC,
      HARD_LIMITS.MAX_DETAIL_SYNC_TIMEOUT_SEC,
      DEFAULT_EXEC_CONFIG.detailSyncTimeoutSec
    );
    merged.modalConfirmTimeoutSec = clampOneDecimal(
      merged.modalConfirmTimeoutSec,
      HARD_LIMITS.MIN_MODAL_CONFIRM_TIMEOUT_SEC,
      HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC,
      DEFAULT_EXEC_CONFIG.modalConfirmTimeoutSec
    );
    merged.scrollWaitTimeoutSec = clampOneDecimal(
      merged.scrollWaitTimeoutSec,
      HARD_LIMITS.MIN_SCROLL_WAIT_TIMEOUT_SEC,
      HARD_LIMITS.MAX_SCROLL_WAIT_TIMEOUT_SEC,
      DEFAULT_EXEC_CONFIG.scrollWaitTimeoutSec
    );

    merged.logRetentionDays = clampInt(merged.logRetentionDays, 1, 90, 14);
    merged.riskAcknowledged = Boolean(merged.riskAcknowledged);
    merged.bossGreetingConfirmed = Boolean(merged.bossGreetingConfirmed);
    // 只有完成了风险确认和默认招呼语确认，总开关才允许为 true
    merged.masterEnabled =
      Boolean(merged.masterEnabled) && merged.riskAcknowledged && merged.bossGreetingConfirmed;
    merged.onlyCompleteJobs = Boolean(merged.onlyCompleteJobs);
    merged.stopOnFailure = Boolean(merged.stopOnFailure);
    merged.showPageBadges = Boolean(merged.showPageBadges);
    merged.confirmBeforeStart = Boolean(merged.confirmBeforeStart);
    merged.autoDetectRepliesOnChat = Boolean(merged.autoDetectRepliesOnChat);
    merged.accountNote = String(merged.accountNote || '').slice(0, 60);
    merged.uiTheme = UI_THEMES.includes(merged.uiTheme)
      ? merged.uiTheme
      : DEFAULT_EXEC_CONFIG.uiTheme;
    return merged;
  }

  async function getProfile() {
    const res = await getRaw(STORAGE_KEYS.PROFILE);
    return normalizeProfile(res[STORAGE_KEYS.PROFILE]);
  }

  async function saveProfile(profile) {
    const normalized = normalizeProfile(profile);
    normalized.updatedAt = Date.now();
    await setRaw({ [STORAGE_KEYS.PROFILE]: normalized });
    return normalized;
  }

  async function getRules() {
    const res = await getRaw(STORAGE_KEYS.RULES);
    return normalizeRules(res[STORAGE_KEYS.RULES]);
  }

  async function saveRules(rules) {
    const normalized = normalizeRules(rules);
    await setRaw({ [STORAGE_KEYS.RULES]: normalized });
    return normalized;
  }

  async function getExecConfig() {
    const res = await getRaw(STORAGE_KEYS.EXEC_CONFIG);
    return normalizeExecConfig(res[STORAGE_KEYS.EXEC_CONFIG]);
  }

  async function saveExecConfig(config) {
    const normalized = normalizeExecConfig(config);
    await setRaw({ [STORAGE_KEYS.EXEC_CONFIG]: normalized });
    return normalized;
  }

  async function getRecordsMap() {
    const res = await getRaw(STORAGE_KEYS.RECORDS);
    const map = res[STORAGE_KEYS.RECORDS];
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  }

  async function saveRecordsMap(map) {
    await setRaw({ [STORAGE_KEYS.RECORDS]: map || {} });
  }

  async function getLogs() {
    const res = await getRaw(STORAGE_KEYS.LOGS);
    return Array.isArray(res[STORAGE_KEYS.LOGS]) ? res[STORAGE_KEYS.LOGS] : [];
  }

  async function saveLogs(logs) {
    await setRaw({ [STORAGE_KEYS.LOGS]: Array.isArray(logs) ? logs : [] });
  }

  async function getSession() {
    const res = await getRaw(STORAGE_KEYS.SESSION);
    return res[STORAGE_KEYS.SESSION] || null;
  }

  async function saveSession(session) {
    await setRaw({ [STORAGE_KEYS.SESSION]: session || null });
  }

  /** 规范化首次引导、免责声明与使用说明已读状态 */
  function normalizeOnboarding(raw = {}) {
    const completed = Boolean(raw?.completed);
    const disclaimerAccepted = Boolean(raw?.disclaimerAccepted);
    const guideViewed = Boolean(disclaimerAccepted && raw?.guideViewed);
    return {
      completed,
      completedAt: completed ? raw?.completedAt || null : null,
      disclaimerAccepted,
      disclaimerAcceptedAt: disclaimerAccepted ? raw?.disclaimerAcceptedAt || null : null,
      guideViewed,
      guideViewedAt: guideViewed ? raw?.guideViewedAt || null : null
    };
  }

  async function getOnboarding() {
    const res = await getRaw(STORAGE_KEYS.ONBOARDING);
    return normalizeOnboarding(res[STORAGE_KEYS.ONBOARDING]);
  }

  async function saveOnboarding(onboarding = {}) {
    const now = Date.now();
    const value = normalizeOnboarding({
      ...onboarding,
      completedAt: onboarding?.completed ? onboarding.completedAt || now : null,
      disclaimerAcceptedAt: onboarding?.disclaimerAccepted
        ? onboarding.disclaimerAcceptedAt || now
        : null,
      guideViewedAt:
        onboarding?.disclaimerAccepted && onboarding?.guideViewed
          ? onboarding.guideViewedAt || now
          : null
    });
    await setRaw({ [STORAGE_KEYS.ONBOARDING]: value });
    return value;
  }

  /** 仅按 logRetentionDays 裁剪普通运行日志，绝不删除已沟通台账 */
  async function pruneExpiredLogs(retentionDays = 14) {
    const logs = await getLogs();
    const cutoff = Date.now() - clamp(retentionDays, 1, 90, 14) * 86400000;
    const kept = logs
      .filter((item) => {
        const ts = parseTimestampMs(item?.timestamp);
        return Number.isFinite(ts) && ts >= cutoff;
      })
      .slice(-HARD_LIMITS.MAX_LOGS_COUNT);
    if (kept.length !== logs.length) {
      await saveLogs(kept);
    }
    return kept;
  }

  /** 全量导出（严格对称，支持完整还原） */
  async function exportAll() {
    const [profile, rules, execConfig, records, logs, onboarding] = await Promise.all([
      getProfile(),
      getRules(),
      getExecConfig(),
      getRecordsMap(),
      getLogs(),
      getOnboarding()
    ]);
    return {
      schema: 'boss-job-assistant-backup',
      version: APP_VERSION,
      exportedAt: Date.now(),
      data: {
        profile,
        rules,
        execConfig,
        records,
        logs,
        onboarding
      }
    };
  }

  /** 全量导入（严格校验结构并安全合并默认值，绝不假报成功） */
  async function importAll(bundle) {
    if (!bundle || typeof bundle !== 'object' || !bundle.data || typeof bundle.data !== 'object') {
      throw new Error('备份文件格式无效：缺少 data 节点');
    }
    const d = bundle.data;
    if (d.records !== undefined && (typeof d.records !== 'object' || Array.isArray(d.records))) {
      throw new Error('备份文件格式无效：records 必须为对象映射');
    }
    if (d.logs !== undefined && !Array.isArray(d.logs)) {
      throw new Error('备份文件格式无效：logs 必须为数组');
    }

    const writes = {};
    if (d.profile) writes[STORAGE_KEYS.PROFILE] = normalizeProfile(d.profile);
    if (d.rules) writes[STORAGE_KEYS.RULES] = normalizeRules(d.rules);
    if (d.execConfig) {
      // 导入配置后强制默认关闭总开关，防止导入即自动执行
      const cfg = normalizeExecConfig(d.execConfig);
      cfg.masterEnabled = false;
      writes[STORAGE_KEYS.EXEC_CONFIG] = cfg;
    }
    if (d.records) writes[STORAGE_KEYS.RECORDS] = d.records;
    if (d.logs) writes[STORAGE_KEYS.LOGS] = d.logs.slice(-HARD_LIMITS.MAX_LOGS_COUNT);
    if (d.onboarding) {
      writes[STORAGE_KEYS.ONBOARDING] = normalizeOnboarding(d.onboarding);
    }
    // 导入后清理任何残留会话锁
    writes[STORAGE_KEYS.SESSION] = null;
    await setRaw(writes);
    return {
      restoredKeys: Object.keys(writes),
      recordsCount: d.records ? Object.keys(d.records).length : 0,
      logsCount: d.logs ? d.logs.length : 0
    };
  }

  return {
    normalizeProfile,
    normalizeRules,
    normalizeExecConfig,
    normalizeOnboarding,
    getProfile,
    saveProfile,
    getRules,
    saveRules,
    getExecConfig,
    saveExecConfig,
    getRecordsMap,
    saveRecordsMap,
    getLogs,
    saveLogs,
    getSession,
    saveSession,
    getOnboarding,
    saveOnboarding,
    pruneExpiredLogs,
    exportAll,
    importAll
  };
}

/** 供 Node.js 单元测试使用的内存 storage.local 模拟 */
export function createMemoryStorageArea(initial = {}) {
  const store = deepClone(initial);
  return {
    async get(keys) {
      if (keys === null || keys === undefined) return deepClone(store);
      if (typeof keys === 'string') {
        return keys in store ? { [keys]: deepClone(store[keys]) } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (k in store) out[k] = deepClone(store[k]);
        }
        return out;
      }
      const out = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = k in store ? deepClone(store[k]) : def;
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store[k] = deepClone(v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete store[k];
    },
    async clear() {
      for (const k of Object.keys(store)) delete store[k];
    }
  };
}
