/**
 * Options 完整配置页逻辑
 * - 6 维权重归一化预览（全 0 拦截）与双阈值/完整度配置
 * - 必需项与排除项 + 实时规则冲突校验（validateRulesConflict）
 * - 自定义规则词典别名配置
 * - 执行限额、40.0~80.0s 随机间隔（1 位小数钳位自动回写 DOM）与回复率检测开关
 * - 全量导出/导入 JSON（严格校验 res.ok）、日志/去重台账分离清理（清空台账强制二次确认）
 */

import { DEFAULT_EXEC_CONFIG, DEFAULT_PROFILE, DEFAULT_RULES, HARD_LIMITS } from '../shared/constants.js';
import { MSG, sendToBackground } from '../shared/protocol.js';
import {
  clamp,
  cleanText,
  downloadJsonFile,
  escapeHtml,
  parseKeywordList
} from '../shared/utils.js';
import { validateRulesConflict } from '../engine/matcher.js';

const WEIGHT_KEYS = ['position', 'city', 'salary', 'skills', 'experience', 'education'];

const els = {
  version: document.getElementById('opt-version'),
  masterPill: document.getElementById('opt-master-pill'),
  profilePill: document.getElementById('opt-profile-pill'),
  conflictBanner: document.getElementById('opt-conflict-banner'),
  conflictList: document.getElementById('opt-conflict-list'),

  // 权重与阈值
  btnResetWeights: document.getElementById('btn-reset-weights'),
  weightSumHint: document.getElementById('weight-sum-hint'),
  weights: {
    position: document.getElementById('w-position'),
    city: document.getElementById('w-city'),
    salary: document.getElementById('w-salary'),
    skills: document.getElementById('w-skills'),
    experience: document.getElementById('w-experience'),
    education: document.getElementById('w-education')
  },
  weightPcts: {
    position: document.getElementById('wp-position'),
    city: document.getElementById('wp-city'),
    salary: document.getElementById('wp-salary'),
    skills: document.getElementById('wp-skills'),
    experience: document.getElementById('wp-experience'),
    education: document.getElementById('wp-education')
  },
  thCandidate: document.getElementById('th-candidate'),
  thAutosend: document.getElementById('th-autosend'),
  thCompleteness: document.getElementById('th-completeness'),

  // 必需项与排除项
  reqPosition: document.getElementById('req-position'),
  reqCity: document.getElementById('req-city'),
  reqSalary: document.getElementById('req-salary'),
  reqExperience: document.getElementById('req-experience'),
  reqEducation: document.getElementById('req-education'),
  reqStrictMissing: document.getElementById('req-strict-missing'),
  reqSkills: document.getElementById('req-skills'),
  excTitle: document.getElementById('exc-title'),
  excCompany: document.getElementById('exc-company'),
  excDesc: document.getElementById('exc-desc'),
  excCities: document.getElementById('exc-cities'),
  excMinSalary: document.getElementById('exc-min-salary'),
  excWorkModes: document.getElementById('exc-work-modes'),

  // 自定义别名
  ruleBuiltinPosAliases: document.getElementById('rule-builtin-pos-aliases'),
  aliasPositions: document.getElementById('alias-positions'),
  aliasSkills: document.getElementById('alias-skills'),
  aliasCities: document.getElementById('alias-cities'),
  btnSaveRules: document.getElementById('btn-save-rules'),

  // 执行限额与安全策略
  cfgDailyLimit: document.getElementById('cfg-daily-limit'),
  cfgMinInterval: document.getElementById('cfg-min-interval'),
  cfgMaxInterval: document.getElementById('cfg-max-interval'),
  cfgOnlyComplete: document.getElementById('cfg-only-complete'),
  cfgStopOnFailure: document.getElementById('cfg-stop-on-failure'),
  cfgConfirmBeforeStart: document.getElementById('cfg-confirm-before-start'),
  cfgShowBadges: document.getElementById('cfg-show-badges'),
  cfgAutoDetectReplies: document.getElementById('cfg-auto-detect-replies'),
  cfgLogRetention: document.getElementById('cfg-log-retention'),
  cfgAccountNote: document.getElementById('cfg-account-note'),
  cfgSessionLimit: document.getElementById('cfg-session-limit'),
  cfgMaxEmptyScrolls: document.getElementById('cfg-max-empty-scrolls'),
  cfgCardSwitchDelay: document.getElementById('cfg-card-switch-delay'),
  cfgMaxParseFailures: document.getElementById('cfg-max-parse-failures'),
  cfgDetailSyncTimeout: document.getElementById('cfg-detail-sync-timeout'),
  cfgModalConfirmTimeout: document.getElementById('cfg-modal-confirm-timeout'),
  cfgScrollWaitTimeout: document.getElementById('cfg-scroll-wait-timeout'),
  cfgOnboardingStatus: document.getElementById('cfg-onboarding-status'),
  btnSaveExec: document.getElementById('btn-save-exec'),

  // 备份与安全清理
  btnExportAll: document.getElementById('btn-export-all'),
  btnImportAll: document.getElementById('btn-import-all'),
  inputImportFile: document.getElementById('input-import-file'),
  dataFeedback: document.getElementById('data-feedback'),
  btnClearLogs: document.getElementById('btn-clear-logs-opt'),
  btnClearRecords: document.getElementById('btn-clear-records-opt'),
  clearRecordsConfirmBox: document.getElementById('clear-records-confirm-box'),
  chkConfirmClearRecords: document.getElementById('chk-confirm-clear-records'),
  btnCancelClearRecords: document.getElementById('btn-cancel-clear-records'),
  btnDoClearRecords: document.getElementById('btn-do-clear-records'),

  toastContainer: document.getElementById('toast-container')
};

const state = {
  profile: { ...DEFAULT_PROFILE },
  rules: {
    enableBuiltinPositionAliases: DEFAULT_RULES.enableBuiltinPositionAliases,
    weights: { ...DEFAULT_RULES.weights },
    required: { ...DEFAULT_RULES.required, skills: [] },
    exclude: { ...DEFAULT_RULES.exclude, manualJobIds: [] },
    thresholds: { ...DEFAULT_RULES.thresholds },
    customAliases: { positions: {}, skills: {}, cities: {} }
  },
  execConfig: { ...DEFAULT_EXEC_CONFIG }
};

function showToast(message, kind = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${kind === 'ok' ? 'is-ok' : kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : ''}`;
  node.textContent = message;
  els.toastContainer.appendChild(node);
  setTimeout(() => {
    node.remove();
  }, 3200);
}

function showDataFeedback(message, isOk = true) {
  if (!message) {
    els.dataFeedback.hidden = true;
    els.dataFeedback.textContent = '';
    return;
  }
  els.dataFeedback.hidden = false;
  els.dataFeedback.textContent = message;
  els.dataFeedback.className = `inline-feedback mt-10 ${isOk ? 'is-ok' : 'is-error'}`;
}

function renderVersion() {
  try {
    const version = chrome.runtime?.getManifest?.()?.version || '';
    els.version.textContent = version ? `v${version}` : 'v-';
  } catch {
    els.version.textContent = 'v-';
  }
}

function formatAliasMap(map = {}) {
  const lines = [];
  for (const [canonical, aliases] of Object.entries(map || {})) {
    const key = cleanText(canonical);
    if (!key) continue;
    const list = Array.isArray(aliases) ? aliases.map(cleanText).filter(Boolean) : parseKeywordList(aliases);
    if (list.length > 0) {
      lines.push(`${key}=${list.join(',')}`);
    }
  }
  return lines.join('\n');
}

function parseAliasText(text = '') {
  const map = {};
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = cleanText(rawLine);
    if (!line || line.startsWith('#')) continue;
    const sepIdx = line.search(/[=:：]/);
    if (sepIdx <= 0) continue;
    const canonical = cleanText(line.slice(0, sepIdx));
    const aliasPart = line.slice(sepIdx + 1);
    const aliases = parseKeywordList(aliasPart);
    if (canonical && aliases.length > 0) {
      map[canonical] = [...new Set([...(map[canonical] || []), ...aliases])];
    }
  }
  return map;
}

function renderHeaderMeta() {
  const masterOn = Boolean(
    state.execConfig.masterEnabled &&
      state.execConfig.riskAcknowledged &&
      state.execConfig.bossGreetingConfirmed
  );
  els.masterPill.textContent = masterOn ? '总开关：已开启' : '总开关：关闭';
  els.masterPill.className = `meta-pill ${masterOn ? 'is-teal' : ''}`;

  const confirmed = Boolean(state.profile.confirmed);
  els.profilePill.textContent = confirmed
    ? `求职条件：已确认 (v${state.profile.version || 1})`
    : '求职条件：待确认';
  els.profilePill.className = `meta-pill ${confirmed ? 'is-teal' : 'is-warn'}`;

  const riskText = state.execConfig.riskAcknowledged ? '已确认' : '未确认';
  const greetingText = state.execConfig.bossGreetingConfirmed ? '已确认' : '未确认';
  els.cfgOnboardingStatus.textContent = `首次风险确认：${riskText} ｜ BOSS 官方默认招呼语确认：${greetingText}（可在侧边栏完成首次确认）`;
}

function renderRulesToForm(rules) {
  const w = rules?.weights || DEFAULT_RULES.weights;
  for (const key of WEIGHT_KEYS) {
    els.weights[key].value = String(w[key] ?? DEFAULT_RULES.weights[key]);
  }
  updateWeightPreview();

  const th = rules?.thresholds || DEFAULT_RULES.thresholds;
  els.thCandidate.value = String(th.candidateMinScore ?? 55);
  els.thAutosend.value = String(th.autoSendMinScore ?? 70);
  els.thCompleteness.value = String(th.minCompleteness ?? 70);

  const req = rules?.required || DEFAULT_RULES.required;
  els.reqPosition.checked = Boolean(req.position);
  els.reqCity.checked = Boolean(req.city);
  els.reqSalary.checked = Boolean(req.salary);
  els.reqExperience.checked = Boolean(req.experience);
  els.reqEducation.checked = Boolean(req.education);
  els.reqStrictMissing.checked = req.strictMissing !== false;
  els.reqSkills.value = (req.skills || []).join(', ');

  const exc = rules?.exclude || DEFAULT_RULES.exclude;
  els.excTitle.value = (exc.titleKeywords || []).join(', ');
  els.excCompany.value = (exc.companyKeywords || []).join(', ');
  els.excDesc.value = (exc.descriptionKeywords || []).join(', ');
  els.excCities.value = (exc.cities || []).join(', ');
  els.excMinSalary.value = String(exc.minSalaryFloorK ?? 0);
  els.excWorkModes.value = (exc.workModes || []).join(', ');

  const aliases = rules?.customAliases || {};
  els.ruleBuiltinPosAliases.checked = rules?.enableBuiltinPositionAliases !== false;
  els.aliasPositions.value = formatAliasMap(aliases.positions);
  els.aliasSkills.value = formatAliasMap(aliases.skills);
  els.aliasCities.value = formatAliasMap(aliases.cities);
}

function clampTenths(value, min, max, fallback) {
  return Math.round(clamp(value, min, max, fallback) * 10) / 10;
}

function normalizeSessionLimitInput(raw) {
  if (raw === null || raw === undefined) return DEFAULT_EXEC_CONFIG.sessionLimit;
  const text = String(raw).trim();
  if (!text) return DEFAULT_EXEC_CONFIG.sessionLimit;
  const num = Number(text);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_EXEC_CONFIG.sessionLimit;
  return clamp(
    Math.round(num),
    HARD_LIMITS.MIN_SESSION_LIMIT,
    HARD_LIMITS.MAX_SESSION_LIMIT,
    DEFAULT_EXEC_CONFIG.sessionLimit
  );
}

function renderExecConfigToForm(cfg) {
  const daily = clamp(
    Math.round(Number(cfg?.dailyLimit ?? DEFAULT_EXEC_CONFIG.dailyLimit)),
    HARD_LIMITS.MIN_DAILY_LIMIT,
    HARD_LIMITS.MAX_DAILY_LIMIT,
    DEFAULT_EXEC_CONFIG.dailyLimit
  );
  const minSec = clampTenths(
    Number(cfg?.minIntervalSec ?? DEFAULT_EXEC_CONFIG.minIntervalSec),
    HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
    HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
    DEFAULT_EXEC_CONFIG.minIntervalSec
  );
  const maxSec = clampTenths(
    Number(cfg?.maxIntervalSec ?? DEFAULT_EXEC_CONFIG.maxIntervalSec),
    HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
    HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
    DEFAULT_EXEC_CONFIG.maxIntervalSec
  );

  const sessionLimit = normalizeSessionLimitInput(cfg?.sessionLimit);
  const maxEmptyScrolls = clamp(
    Math.round(Number(cfg?.maxEmptyScrolls ?? DEFAULT_EXEC_CONFIG.maxEmptyScrolls)),
    HARD_LIMITS.MIN_EMPTY_SCROLLS,
    HARD_LIMITS.MAX_EMPTY_SCROLLS,
    DEFAULT_EXEC_CONFIG.maxEmptyScrolls
  );
  const cardSwitchDelaySec = clampTenths(
    Number(cfg?.cardSwitchDelaySec ?? DEFAULT_EXEC_CONFIG.cardSwitchDelaySec),
    HARD_LIMITS.MIN_CARD_SWITCH_DELAY_SEC,
    HARD_LIMITS.MAX_CARD_SWITCH_DELAY_SEC,
    DEFAULT_EXEC_CONFIG.cardSwitchDelaySec
  );
  const maxParseFailures = clamp(
    Math.round(Number(cfg?.maxConsecutiveParseFailures ?? DEFAULT_EXEC_CONFIG.maxConsecutiveParseFailures)),
    HARD_LIMITS.MIN_PARSE_FAILURES,
    HARD_LIMITS.MAX_PARSE_FAILURES,
    DEFAULT_EXEC_CONFIG.maxConsecutiveParseFailures
  );
  const detailSyncTimeoutSec = clampTenths(
    Number(cfg?.detailSyncTimeoutSec ?? DEFAULT_EXEC_CONFIG.detailSyncTimeoutSec),
    HARD_LIMITS.MIN_DETAIL_SYNC_TIMEOUT_SEC,
    HARD_LIMITS.MAX_DETAIL_SYNC_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.detailSyncTimeoutSec
  );
  const modalConfirmTimeoutSec = clampTenths(
    Number(cfg?.modalConfirmTimeoutSec ?? DEFAULT_EXEC_CONFIG.modalConfirmTimeoutSec),
    HARD_LIMITS.MIN_MODAL_CONFIRM_TIMEOUT_SEC,
    HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.modalConfirmTimeoutSec
  );
  const scrollWaitTimeoutSec = clampTenths(
    Number(cfg?.scrollWaitTimeoutSec ?? DEFAULT_EXEC_CONFIG.scrollWaitTimeoutSec),
    HARD_LIMITS.MIN_SCROLL_WAIT_TIMEOUT_SEC,
    HARD_LIMITS.MAX_SCROLL_WAIT_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.scrollWaitTimeoutSec
  );

  els.cfgDailyLimit.value = String(daily);
  els.cfgMinInterval.value = Math.min(minSec, maxSec).toFixed(1);
  els.cfgMaxInterval.value = Math.max(minSec, maxSec).toFixed(1);
  els.cfgOnlyComplete.checked = Boolean(cfg?.onlyCompleteJobs ?? true);
  els.cfgStopOnFailure.checked = Boolean(cfg?.stopOnFailure ?? true);
  els.cfgConfirmBeforeStart.checked = Boolean(cfg?.confirmBeforeStart ?? true);
  els.cfgShowBadges.checked = Boolean(cfg?.showPageBadges ?? true);
  els.cfgAutoDetectReplies.checked = Boolean(cfg?.autoDetectRepliesOnChat ?? true);
  els.cfgLogRetention.value = String(
    clamp(Math.round(Number(cfg?.logRetentionDays ?? 14)), 1, 90, 14)
  );
  els.cfgAccountNote.value = String(cfg?.accountNote || '');

  els.cfgSessionLimit.value = String(sessionLimit);
  els.cfgMaxEmptyScrolls.value = String(maxEmptyScrolls);
  els.cfgCardSwitchDelay.value = cardSwitchDelaySec.toFixed(1);
  els.cfgMaxParseFailures.value = String(maxParseFailures);
  els.cfgDetailSyncTimeout.value = detailSyncTimeoutSec.toFixed(1);
  els.cfgModalConfirmTimeout.value = modalConfirmTimeoutSec.toFixed(1);
  els.cfgScrollWaitTimeout.value = scrollWaitTimeoutSec.toFixed(1);
}

function readCandidateRulesFromForm() {
  const weights = {};
  for (const key of WEIGHT_KEYS) {
    const raw = els.weights[key].value.trim();
    weights[key] = raw === '' ? 0 : Number(raw);
  }

  return {
    enableBuiltinPositionAliases: els.ruleBuiltinPosAliases.checked,
    weights,
    required: {
      position: els.reqPosition.checked,
      city: els.reqCity.checked,
      salary: els.reqSalary.checked,
      experience: els.reqExperience.checked,
      education: els.reqEducation.checked,
      strictMissing: els.reqStrictMissing.checked,
      skills: parseKeywordList(els.reqSkills.value)
    },
    exclude: {
      titleKeywords: parseKeywordList(els.excTitle.value),
      companyKeywords: parseKeywordList(els.excCompany.value),
      descriptionKeywords: parseKeywordList(els.excDesc.value),
      cities: parseKeywordList(els.excCities.value),
      workModes: parseKeywordList(els.excWorkModes.value),
      minSalaryFloorK: clamp(Number(els.excMinSalary.value || 0), 0, 500, 0),
      // 严格保留用户在侧边栏手工排除的岗位 ID，避免保存规则时覆盖丢失
      manualJobIds: Array.isArray(state.rules?.exclude?.manualJobIds)
        ? [...state.rules.exclude.manualJobIds]
        : []
    },
    thresholds: {
      candidateMinScore: Number(els.thCandidate.value),
      autoSendMinScore: Number(els.thAutosend.value),
      minCompleteness: Number(els.thCompleteness.value)
    },
    customAliases: {
      positions: parseAliasText(els.aliasPositions.value),
      skills: parseAliasText(els.aliasSkills.value),
      cities: parseAliasText(els.aliasCities.value)
    }
  };
}

function updateWeightPreview() {
  let sum = 0;
  let invalid = false;
  const values = {};

  for (const key of WEIGHT_KEYS) {
    const num = Number(els.weights[key].value || 0);
    if (!Number.isFinite(num) || num < 0) {
      invalid = true;
      values[key] = 0;
    } else {
      values[key] = num;
      sum += num;
    }
  }

  for (const key of WEIGHT_KEYS) {
    const pct = sum > 0 ? (values[key] / sum) * 100 : 0;
    els.weightPcts[key].textContent = `${pct.toFixed(1)}%`;
  }

  if (invalid) {
    els.weightSumHint.textContent = '权重必须为非负数字，请修正负数或非法值。';
    els.weightSumHint.classList.add('is-error');
  } else if (sum <= 0) {
    els.weightSumHint.textContent = '权重总和为 0（已拦截）：请至少为一个维度设置大于 0 的权重。';
    els.weightSumHint.classList.add('is-error');
  } else {
    els.weightSumHint.textContent = `当前权重总和：${Math.round(sum * 10) / 10}（系统已按上方百分比自动归一化）`;
    els.weightSumHint.classList.remove('is-error');
  }
}

function runRealtimeConflictCheck() {
  const candidate = readCandidateRulesFromForm();
  const check = validateRulesConflict(state.profile, candidate);

  if (check.valid) {
    els.conflictBanner.hidden = true;
    els.conflictList.innerHTML = '';
  } else {
    els.conflictBanner.hidden = false;
    els.conflictList.innerHTML = check.errors
      .map((err) => `<li>${escapeHtml(err)}</li>`)
      .join('');
  }
  return { candidate, check };
}

async function loadAllSettings() {
  const res = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
  if (!res.ok) {
    showToast(res.error || '加载配置失败', 'error');
    return;
  }
  const snap = res.data || {};
  state.profile = snap.profile || { ...DEFAULT_PROFILE };
  state.rules = snap.rules || state.rules;
  state.execConfig = snap.execConfig || { ...DEFAULT_EXEC_CONFIG };

  renderHeaderMeta();
  renderRulesToForm(state.rules);
  renderExecConfigToForm(state.execConfig);
  runRealtimeConflictCheck();
}

async function handleSaveRules() {
  updateWeightPreview();
  const { candidate, check } = runRealtimeConflictCheck();
  if (!check.valid) {
    els.conflictBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast('存在规则冲突或非法参数，请先修正红色告警项', 'error');
    return;
  }

  els.btnSaveRules.disabled = true;
  try {
    const res = await sendToBackground(MSG.SAVE_RULES, candidate);
    if (!res.ok) {
      els.conflictBanner.hidden = false;
      els.conflictList.innerHTML = `<li>${escapeHtml(res.error || '保存匹配规则失败')}</li>`;
      els.conflictBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast(res.error || '保存匹配规则失败', 'error');
      return;
    }

    state.rules = res.data?.rules || candidate;
    renderRulesToForm(state.rules);
    runRealtimeConflictCheck();

    const warns = res.data?.warnings || [];
    if (warns.length > 0) {
      showToast(`规则已保存（提示：${warns[0]}）`, 'warn');
    } else {
      showToast('匹配规则已保存并生效', 'ok');
    }
  } finally {
    els.btnSaveRules.disabled = false;
  }
}

function readOptionalNumber(inputEl) {
  const raw = String(inputEl?.value ?? '').trim();
  if (!raw) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : NaN;
}

function clampIntOrDefault(raw, min, max, fallback) {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return fallback;
  return clamp(Math.round(raw), min, max, fallback);
}

async function handleSaveExecConfig() {
  const rawDaily = readOptionalNumber(els.cfgDailyLimit);
  const rawMin = readOptionalNumber(els.cfgMinInterval);
  const rawMax = readOptionalNumber(els.cfgMaxInterval);
  const rawRetention = readOptionalNumber(els.cfgLogRetention);

  const rawSessionText = els.cfgSessionLimit.value.trim();
  const rawSessionNum = rawSessionText === '' ? null : Number(rawSessionText);
  const rawEmptyScrolls = readOptionalNumber(els.cfgMaxEmptyScrolls);
  const rawCardDelay = readOptionalNumber(els.cfgCardSwitchDelay);
  const rawParseFailures = readOptionalNumber(els.cfgMaxParseFailures);
  const rawDetailTimeout = readOptionalNumber(els.cfgDetailSyncTimeout);
  const rawModalTimeout = readOptionalNumber(els.cfgModalConfirmTimeout);
  const rawScrollTimeout = readOptionalNumber(els.cfgScrollWaitTimeout);

  const clampedDaily = clampIntOrDefault(
    rawDaily,
    HARD_LIMITS.MIN_DAILY_LIMIT,
    HARD_LIMITS.MAX_DAILY_LIMIT,
    DEFAULT_EXEC_CONFIG.dailyLimit
  );
  const clampedMinA = clampTenths(
    rawMin,
    HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
    HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
    DEFAULT_EXEC_CONFIG.minIntervalSec
  );
  const clampedMaxA = clampTenths(
    rawMax,
    HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC,
    HARD_LIMITS.MAX_COOLDOWN_CEIL_SEC,
    DEFAULT_EXEC_CONFIG.maxIntervalSec
  );
  const finalMin = Math.min(clampedMinA, clampedMaxA);
  const finalMax = Math.max(clampedMinA, clampedMaxA);
  const clampedRetention = clampIntOrDefault(rawRetention, 1, 90, 14);

  const clampedSessionLimit = normalizeSessionLimitInput(rawSessionText);
  const clampedEmptyScrolls = clampIntOrDefault(
    rawEmptyScrolls,
    HARD_LIMITS.MIN_EMPTY_SCROLLS,
    HARD_LIMITS.MAX_EMPTY_SCROLLS,
    DEFAULT_EXEC_CONFIG.maxEmptyScrolls
  );
  const clampedCardDelay = clampTenths(
    rawCardDelay,
    HARD_LIMITS.MIN_CARD_SWITCH_DELAY_SEC,
    HARD_LIMITS.MAX_CARD_SWITCH_DELAY_SEC,
    DEFAULT_EXEC_CONFIG.cardSwitchDelaySec
  );
  const clampedParseFailures = clampIntOrDefault(
    rawParseFailures,
    HARD_LIMITS.MIN_PARSE_FAILURES,
    HARD_LIMITS.MAX_PARSE_FAILURES,
    DEFAULT_EXEC_CONFIG.maxConsecutiveParseFailures
  );
  const clampedDetailTimeout = clampTenths(
    rawDetailTimeout,
    HARD_LIMITS.MIN_DETAIL_SYNC_TIMEOUT_SEC,
    HARD_LIMITS.MAX_DETAIL_SYNC_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.detailSyncTimeoutSec
  );
  const clampedModalTimeout = clampTenths(
    rawModalTimeout,
    HARD_LIMITS.MIN_MODAL_CONFIRM_TIMEOUT_SEC,
    HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.modalConfirmTimeoutSec
  );
  const clampedScrollTimeout = clampTenths(
    rawScrollTimeout,
    HARD_LIMITS.MIN_SCROLL_WAIT_TIMEOUT_SEC,
    HARD_LIMITS.MAX_SCROLL_WAIT_TIMEOUT_SEC,
    DEFAULT_EXEC_CONFIG.scrollWaitTimeoutSec
  );

  const sessionAdjusted =
    rawSessionText !== '' &&
    (!Number.isFinite(rawSessionNum) || clampedSessionLimit !== rawSessionNum);

  const isTenthsChanged = (raw, finalVal) =>
    raw !== null && (!Number.isFinite(raw) || Math.round(raw * 10) / 10 !== finalVal);
  const isIntChanged = (raw, finalVal) =>
    raw !== null && (!Number.isFinite(raw) || raw !== finalVal);

  const adjusted =
    isIntChanged(rawDaily, clampedDaily) ||
    isTenthsChanged(rawMin, finalMin) ||
    isTenthsChanged(rawMax, finalMax) ||
    isIntChanged(rawRetention, clampedRetention) ||
    sessionAdjusted ||
    isIntChanged(rawEmptyScrolls, clampedEmptyScrolls) ||
    isTenthsChanged(rawCardDelay, clampedCardDelay) ||
    isIntChanged(rawParseFailures, clampedParseFailures) ||
    isTenthsChanged(rawDetailTimeout, clampedDetailTimeout) ||
    isTenthsChanged(rawModalTimeout, clampedModalTimeout) ||
    isTenthsChanged(rawScrollTimeout, clampedScrollTimeout);

  const payload = {
    dailyLimit: clampedDaily,
    sessionLimit: clampedSessionLimit,
    minIntervalSec: finalMin,
    maxIntervalSec: finalMax,
    maxEmptyScrolls: clampedEmptyScrolls,
    cardSwitchDelaySec: clampedCardDelay,
    maxConsecutiveParseFailures: clampedParseFailures,
    detailSyncTimeoutSec: clampedDetailTimeout,
    modalConfirmTimeoutSec: clampedModalTimeout,
    scrollWaitTimeoutSec: clampedScrollTimeout,
    onlyCompleteJobs: els.cfgOnlyComplete.checked,
    stopOnFailure: els.cfgStopOnFailure.checked,
    confirmBeforeStart: els.cfgConfirmBeforeStart.checked,
    showPageBadges: els.cfgShowBadges.checked,
    autoDetectRepliesOnChat: els.cfgAutoDetectReplies.checked,
    logRetentionDays: clampedRetention,
    accountNote: cleanText(els.cfgAccountNote.value).slice(0, 60)
  };

  els.btnSaveExec.disabled = true;
  try {
    const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, payload);
    if (!res.ok) {
      showToast(res.error || '保存执行配置失败', 'error');
      return;
    }
    state.execConfig = res.data?.execConfig || { ...state.execConfig, ...payload };
    // 强制将钳位规范化后的真实值回写到 DOM
    renderExecConfigToForm(state.execConfig);
    renderHeaderMeta();

    showToast(
      adjusted
        ? '执行配置已保存（超范围参数已按安全护栏自动钳位并回写输入框）'
        : '执行配置已保存并生效',
      adjusted ? 'warn' : 'ok'
    );
  } finally {
    els.btnSaveExec.disabled = false;
  }
}

async function handleExportAll() {
  showDataFeedback('');
  const res = await sendToBackground(MSG.EXPORT_ALL_DATA);
  if (!res.ok || !res.data) {
    showDataFeedback(res.error || '导出全量数据失败', false);
    showToast(res.error || '导出失败', 'error');
    return;
  }

  try {
    const out = await downloadJsonFile({
      data: res.data,
      subfolder: 'boss-job-assistant-logs',
      filenamePrefix: 'boss-job-assistant-backup'
    });
    const destHint = out.usedDownloadsApi
      ? `下载/${out.filename}`
      : `本地下载目录（${out.baseName}）`;
    showDataFeedback(`全量备份 JSON 已导出至 ${destHint}。`, true);
    showToast('全量备份导出成功', 'ok');
  } catch (err) {
    showDataFeedback(err?.message || '生成下载文件失败', false);
  }
}

async function handleImportFileSelected(event) {
  const file = event.target?.files?.[0];
  event.target.value = '';
  if (!file) return;

  showDataFeedback('');
  let parsed = null;
  try {
    const text = await file.text();
    parsed = JSON.parse(text);
  } catch {
    showDataFeedback('导入失败：所选文件不是有效的 JSON 格式。', false);
    showToast('JSON 文件解析失败', 'error');
    return;
  }

  const res = await sendToBackground(MSG.IMPORT_ALL_DATA, { bundle: parsed });
  if (!res.ok) {
    showDataFeedback(`导入失败：${res.error || '备份文件结构校验未通过'}`, false);
    showToast(res.error || '导入失败', 'error');
    return;
  }

  const recCount = Number(res.data?.recordsCount || 0);
  const logCount = Number(res.data?.logsCount || 0);
  await loadAllSettings();
  showDataFeedback(
    `导入成功：已恢复 ${recCount} 条沟通台账、${logCount} 条运行日志及配置（为保安全，自动总开关已强制关闭）。`,
    true
  );
  showToast('备份导入成功，自动总开关已关闭', 'ok');
}

async function handleClearLogsOnly() {
  showDataFeedback('');
  const res = await sendToBackground(MSG.CLEAR_LOGS);
  if (!res.ok) {
    showDataFeedback(`清空运行日志失败：${res.error || '未知错误'}`, false);
    showToast(res.error || '清空运行日志失败', 'error');
    return;
  }
  showDataFeedback('运行日志已清空（已沟通去重台账与回复率统计完全保留，未受影响）。', true);
  showToast('运行日志已清空（去重台账未受影响）', 'ok');
}

function openClearRecordsConfirm() {
  els.clearRecordsConfirmBox.hidden = false;
  els.chkConfirmClearRecords.checked = false;
  els.btnDoClearRecords.disabled = true;
  els.clearRecordsConfirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function closeClearRecordsConfirm() {
  els.clearRecordsConfirmBox.hidden = true;
  els.chkConfirmClearRecords.checked = false;
  els.btnDoClearRecords.disabled = true;
}

async function handleDoClearRecords() {
  if (!els.chkConfirmClearRecords.checked) return;
  els.btnDoClearRecords.disabled = true;
  try {
    const res = await sendToBackground(MSG.CLEAR_RECORDS, { confirmed: true });
    if (!res.ok) {
      showDataFeedback(`清空台账失败：${res.error || '未知错误'}`, false);
      showToast(res.error || '清空台账失败', 'error');
      return;
    }
    closeClearRecordsConfirm();
    showDataFeedback('已沟通去重台账已永久清空。请注意：历史职位将不再被自动去重。', true);
    showToast('已沟通去重台账已清空', 'warn');
  } finally {
    els.btnDoClearRecords.disabled = !els.chkConfirmClearRecords.checked;
  }
}

function bindEvents() {
  for (const key of WEIGHT_KEYS) {
    els.weights[key].addEventListener('input', () => {
      updateWeightPreview();
      runRealtimeConflictCheck();
    });
  }

  const ruleInputs = [
    els.thCandidate,
    els.thAutosend,
    els.thCompleteness,
    els.reqPosition,
    els.reqCity,
    els.reqSalary,
    els.reqExperience,
    els.reqEducation,
    els.reqStrictMissing,
    els.reqSkills,
    els.excTitle,
    els.excCompany,
    els.excDesc,
    els.excCities,
    els.excMinSalary,
    els.excWorkModes,
    els.ruleBuiltinPosAliases,
    els.aliasPositions,
    els.aliasSkills,
    els.aliasCities
  ];
  for (const input of ruleInputs) {
    input.addEventListener('input', runRealtimeConflictCheck);
    input.addEventListener('change', runRealtimeConflictCheck);
  }

  els.btnResetWeights.addEventListener('click', () => {
    for (const key of WEIGHT_KEYS) {
      els.weights[key].value = String(DEFAULT_RULES.weights[key]);
    }
    updateWeightPreview();
    runRealtimeConflictCheck();
    showToast('已恢复默认 6 维权重（点击「保存匹配规则」后生效）', 'info');
  });

  els.btnSaveRules.addEventListener('click', handleSaveRules);
  els.btnSaveExec.addEventListener('click', handleSaveExecConfig);

  els.btnExportAll.addEventListener('click', handleExportAll);
  els.btnImportAll.addEventListener('click', () => els.inputImportFile.click());
  els.inputImportFile.addEventListener('change', handleImportFileSelected);

  els.btnClearLogs.addEventListener('click', handleClearLogsOnly);
  els.btnClearRecords.addEventListener('click', openClearRecordsConfirm);
  els.btnCancelClearRecords.addEventListener('click', closeClearRecordsConfirm);
  els.chkConfirmClearRecords.addEventListener('change', () => {
    els.btnDoClearRecords.disabled = !els.chkConfirmClearRecords.checked;
  });
  els.btnDoClearRecords.addEventListener('click', handleDoClearRecords);

  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        const payload = message.payload || {};
        if (payload.profile) state.profile = payload.profile;
        if (payload.execConfig) state.execConfig = payload.execConfig;
        if (payload.rules) {
          state.rules.exclude = {
            ...state.rules.exclude,
            manualJobIds: payload.rules.exclude?.manualJobIds || state.rules.exclude.manualJobIds
          };
        }
        renderHeaderMeta();
        runRealtimeConflictCheck();
      }
    });
  }
}

function attachOptionsErrorLogger() {
  let lastLoggedAt = 0;
  const report = (eventName, err) => {
    const now = Date.now();
    if (now - lastLoggedAt < 2000) return;
    lastLoggedAt = now;
    sendToBackground(MSG.APPEND_LOG, {
      level: 'error',
      event: eventName,
      reason: err?.message || String(err || '设置页运行异常'),
      detail: { stack: String(err?.stack || '').slice(0, 400) }
    }).catch(() => {});
  };
  window.addEventListener('error', (ev) => {
    report('options_uncaught_error', ev?.error || new Error(ev?.message || '设置页脚本错误'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason;
    report(
      'options_unhandled_rejection',
      reason instanceof Error ? reason : new Error(String(reason || '设置页异步异常'))
    );
  });
}

function initHelpTooltips() {
  const popover = document.createElement('div');
  popover.className = 'help-tooltip-popover';
  popover.setAttribute('role', 'tooltip');
  popover.hidden = true;
  document.body.appendChild(popover);

  let activeTrigger = null;

  function positionPopover(trigger) {
    const tipText = trigger?.dataset?.tip || '';
    if (!tipText) {
      hidePopover();
      return;
    }
    popover.textContent = tipText;
    popover.style.visibility = 'hidden';
    popover.hidden = false;

    const triggerRect = trigger.getBoundingClientRect();
    const tipRect = popover.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    const gap = 8;

    let top = triggerRect.top - tipRect.height - gap;
    if (top < pad) {
      top = triggerRect.bottom + gap;
    }
    top = clamp(top, pad, Math.max(pad, vh - tipRect.height - pad), pad);

    let left = triggerRect.left + triggerRect.width / 2 - tipRect.width / 2;
    left = clamp(left, pad, Math.max(pad, vw - tipRect.width - pad), pad);

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.style.visibility = 'visible';
  }

  function showPopover(trigger) {
    activeTrigger = trigger;
    positionPopover(trigger);
  }

  function hidePopover() {
    activeTrigger = null;
    popover.hidden = true;
    popover.textContent = '';
  }

  document.addEventListener('mouseover', (event) => {
    const trigger = event.target?.closest?.('.help-tip[data-tip]');
    if (trigger && trigger !== activeTrigger) {
      showPopover(trigger);
    }
  });

  document.addEventListener('mouseout', (event) => {
    if (!activeTrigger) return;
    const fromTrigger = event.target?.closest?.('.help-tip[data-tip]');
    if (!fromTrigger || fromTrigger !== activeTrigger) return;
    const toTrigger = event.relatedTarget?.closest?.('.help-tip[data-tip]');
    if (toTrigger === activeTrigger) return;
    if (document.activeElement !== activeTrigger) {
      hidePopover();
    }
  });

  document.addEventListener('focusin', (event) => {
    const trigger = event.target?.closest?.('.help-tip[data-tip]');
    if (trigger) {
      showPopover(trigger);
    }
  });

  document.addEventListener('focusout', (event) => {
    if (!activeTrigger) return;
    const fromTrigger = event.target?.closest?.('.help-tip[data-tip]');
    if (fromTrigger === activeTrigger) {
      hidePopover();
    }
  });

  document.addEventListener('click', (event) => {
    const trigger = event.target?.closest?.('.help-tip[data-tip]');
    if (trigger) {
      event.preventDefault();
      event.stopPropagation();
      if (activeTrigger === trigger && !popover.hidden) {
        hidePopover();
      } else {
        showPopover(trigger);
      }
      return;
    }
    if (activeTrigger) {
      hidePopover();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeTrigger) {
      hidePopover();
    }
  });

  window.addEventListener(
    'scroll',
    () => {
      if (activeTrigger && !popover.hidden) {
        positionPopover(activeTrigger);
      }
    },
    true
  );

  window.addEventListener('resize', () => {
    if (activeTrigger && !popover.hidden) {
      positionPopover(activeTrigger);
    }
  });
}

attachOptionsErrorLogger();
initHelpTooltips();
renderVersion();
bindEvents();
loadAllSettings();
