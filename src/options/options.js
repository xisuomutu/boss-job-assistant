/**
 * Options 完整配置页逻辑（Apple HIG macOS / iOS 风格）
 * - 统一深浅主题切换（initTheme / applyTheme / getNextTheme）与跨页同步
 * - 左侧固定目录 ScrollSpy + 分区未保存小圆点 + 实时校验状态胶囊
 * - 五维权重策略预设（macOS Segmented Control）、五色堆叠占比彩条、Apple 原生滑块（--range-pct）与精准输入框双向联动
 * - 吸顶轻毛玻璃保存栏（宽屏吸顶/窄屏贴底，精准追踪 rulesDirty / execDirty，支持一键保存或放弃更改）
 * - 冲突项点击联动定位并柔和聚焦高亮 + 非阻断配置优化提醒（100% escapeHtml 防护）
 * - 完整保留既有安全护栏、高级执行参数（7 项）、全量备份导出/导入及日志/台账分离清理
 */

import { DEFAULT_EXEC_CONFIG, DEFAULT_PROFILE, DEFAULT_RULES, HARD_LIMITS } from '../shared/constants.js';
import { MSG, sendToBackground } from '../shared/protocol.js';
import {
  applyTheme,
  createFirstRunGate,
  createToastController,
  getNextTheme,
  initHelpTooltips,
  initTheme,
  renderEmbeddedDisclaimer
} from '../shared/ui-kit.js';
import {
  clamp,
  cleanText,
  downloadJsonFile,
  escapeHtml,
  parseAliasText,
  parseKeywordList,
  repairAliasMap
} from '../shared/utils.js';
import { validateRulesConflict } from '../engine/matcher.js';

const WEIGHT_KEYS = ['position', 'city', 'skills', 'experience', 'education'];

const WEIGHT_LABELS = Object.freeze({
  position: '岗位名称',
  city: '期望城市',
  skills: '核心技能',
  experience: '工作经验',
  education: '学历要求'
});

const WEIGHT_PRESETS = Object.freeze({
  balanced: Object.freeze({
    position: 25,
    city: 15,
    skills: 35,
    experience: 15,
    education: 10
  }),
  tech: Object.freeze({
    position: 15,
    city: 10,
    skills: 50,
    experience: 15,
    education: 10
  }),
  strictTitle: Object.freeze({
    position: 50,
    city: 10,
    skills: 25,
    experience: 10,
    education: 5
  })
});

const SECTION_IDS = ['sec-weights', 'sec-rules', 'sec-aliases', 'sec-exec', 'sec-data'];

const els = {
  page: document.getElementById('opt-page'),
  nav: document.getElementById('opt-nav'),
  version: document.getElementById('opt-version'),
  masterPill: document.getElementById('opt-master-pill'),
  profilePill: document.getElementById('opt-profile-pill'),
  validationPill: document.getElementById('opt-validation-pill'),
  validationText: document.getElementById('opt-validation-text'),
  conflictBanner: document.getElementById('opt-conflict-banner'),
  conflictList: document.getElementById('opt-conflict-list'),
  warningBanner: document.getElementById('opt-warning-banner'),
  warningList: document.getElementById('opt-warning-list'),

  // 主题与使用说明
  btnToggleTheme: document.getElementById('btn-toggle-theme'),
  themeIconMoon: document.getElementById('theme-icon-moon'),
  themeIconSun: document.getElementById('theme-icon-sun'),
  themeToggleText: document.getElementById('theme-toggle-text'),
  btnOpenGuide: document.getElementById('btn-open-guide'),
  guideModal: document.getElementById('opt-guide-modal'),
  guideBody: document.getElementById('opt-guide-body'),
  guideDisclaimerSlot: document.getElementById('opt-guide-disclaimer-slot'),
  guideFoot: document.getElementById('opt-guide-foot'),
  btnCloseGuide: document.getElementById('btn-close-guide'),
  btnGuideOk: document.getElementById('btn-guide-ok'),

  // 权重与阈值
  btnResetWeights: document.getElementById('btn-reset-weights'),
  btnPresetTech: document.getElementById('btn-preset-tech'),
  btnPresetStrictTitle: document.getElementById('btn-preset-strict-title'),
  stackedBar: document.getElementById('weight-stacked-bar'),
  stackedLegend: document.getElementById('weight-stacked-legend'),
  weightsGrid: document.getElementById('weights-grid'),
  thresholdsGroup: document.getElementById('thresholds-group'),
  weightSumHint: document.getElementById('weight-sum-hint'),
  weights: {
    position: document.getElementById('w-position'),
    city: document.getElementById('w-city'),
    skills: document.getElementById('w-skills'),
    experience: document.getElementById('w-experience'),
    education: document.getElementById('w-education')
  },
  weightRanges: {
    position: document.getElementById('wr-position'),
    city: document.getElementById('wr-city'),
    skills: document.getElementById('wr-skills'),
    experience: document.getElementById('wr-experience'),
    education: document.getElementById('wr-education')
  },
  weightPcts: {
    position: document.getElementById('wp-position'),
    city: document.getElementById('wp-city'),
    skills: document.getElementById('wp-skills'),
    experience: document.getElementById('wp-experience'),
    education: document.getElementById('wp-education')
  },
  weightLegendPcts: {
    position: document.getElementById('wl-position'),
    city: document.getElementById('wl-city'),
    skills: document.getElementById('wl-skills'),
    experience: document.getElementById('wl-experience'),
    education: document.getElementById('wl-education')
  },
  thCandidate: document.getElementById('th-candidate'),
  thAutosend: document.getElementById('th-autosend'),
  thCompleteness: document.getElementById('th-completeness'),

  // 必需项与排除项
  reqPosition: document.getElementById('req-position'),
  reqCity: document.getElementById('req-city'),
  reqExperience: document.getElementById('req-experience'),
  reqEducation: document.getElementById('req-education'),
  reqStrictMissing: document.getElementById('req-strict-missing'),
  reqSkills: document.getElementById('req-skills'),
  excTitle: document.getElementById('exc-title'),
  excCompany: document.getElementById('exc-company'),
  excDesc: document.getElementById('exc-desc'),
  excCities: document.getElementById('exc-cities'),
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
  advExecDetails: document.getElementById('adv-exec-details'),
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

  // 悬浮保存栏与 Toast
  floatBar: document.getElementById('opt-float-bar'),
  floatMsg: document.getElementById('opt-float-msg'),
  btnDiscardAll: document.getElementById('btn-discard-all'),
  btnSaveAll: document.getElementById('btn-save-all'),
  toastContainer: document.getElementById('toast-container')
};

const showToast = createToastController(els.toastContainer);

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
  execConfig: { ...DEFAULT_EXEC_CONFIG },
  onboarding: {
    completed: false,
    completedAt: null,
    disclaimerAccepted: false,
    disclaimerAcceptedAt: null,
    guideViewed: false,
    guideViewedAt: null
  },
  baselines: {
    weights: '',
    rules: '',
    aliases: '',
    exec: ''
  },
  dirty: {
    weights: false,
    rules: false,
    aliases: false,
    exec: false
  },
  rulesDirty: false,
  execDirty: false,
  lastConflicts: [],
  savingAll: false
};

let activePulseEl = null;
let activePulseTimer = null;

function updateThemeToggleUI(resolvedTheme) {
  const isDark = resolvedTheme === 'dark';
  if (els.themeIconMoon) els.themeIconMoon.hidden = isDark;
  if (els.themeIconSun) els.themeIconSun.hidden = !isDark;
  if (els.themeToggleText) {
    els.themeToggleText.textContent = isDark ? '浅色模式' : '深色模式';
  }
  if (els.btnToggleTheme) {
    els.btnToggleTheme.setAttribute('aria-label', isDark ? '切换浅色模式' : '切换深色模式');
    els.btnToggleTheme.title = isDark ? '切换为浅色模式' : '切换为深色模式';
  }
}

async function handleToggleTheme() {
  const currentPref =
    state.execConfig?.uiTheme || document.documentElement?.dataset?.themePref || 'light';
  const next = getNextTheme(currentPref);
  const resolved = applyTheme(next);
  state.execConfig = { ...state.execConfig, uiTheme: next };
  updateThemeToggleUI(resolved);

  const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, { uiTheme: next });
  if (!res.ok) {
    showToast(res.error || '保存主题偏好失败', 'error');
    return;
  }
  if (res.data?.execConfig?.uiTheme) {
    state.execConfig = { ...state.execConfig, uiTheme: res.data.execConfig.uiTheme };
  }
  showToast(resolved === 'dark' ? '已切换至深色模式' : '已切换至浅色模式', 'ok');
}

// 使用说明底部嵌入同源完整免责声明 & 初始化首次使用两步强门禁
renderEmbeddedDisclaimer(els.guideDisclaimerSlot);

const firstRunGate = createFirstRunGate({
  guideModal: els.guideModal,
  guideBody: els.guideBody,
  guideModalFoot: els.guideFoot,
  guideTriggerBtn: els.btnOpenGuide,
  currentSurface: 'options',
  onAcceptDisclaimer: async () => {
    const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { disclaimerAccepted: true });
    if (res.ok && res.data?.onboarding) {
      state.onboarding = res.data.onboarding;
      renderHeaderMeta();
    }
    return res;
  },
  onCompleteGuide: async () => {
    const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { guideViewed: true });
    if (res.ok) {
      if (res.data?.onboarding) {
        state.onboarding = res.data.onboarding;
      }
      renderHeaderMeta();
      showToast('已完成免责声明与使用说明确认，欢迎正式使用', 'ok');
    }
    return res;
  },
  onOpenGuide: ({ mandatory }) => {
    if (!mandatory) {
      els.btnGuideOk?.focus();
    }
  }
});

function openGuideModal() {
  firstRunGate.openGuide();
}

function closeGuideModal() {
  if (firstRunGate.isMandatoryGuideOpen()) return;
  firstRunGate.closeGuide();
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
  const repaired = repairAliasMap(map);
  const lines = [];
  for (const [canonical, aliases] of Object.entries(repaired)) {
    const key = cleanText(canonical);
    if (!key) continue;
    const list = Array.isArray(aliases)
      ? aliases.map(cleanText).filter(Boolean)
      : parseKeywordList(aliases);
    if (list.length > 0) {
      lines.push(`${key}=${list.join(',')}`);
    }
  }
  return lines.join('\n');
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

  const disclaimerText = state.onboarding?.disclaimerAccepted ? '已同意' : '未同意';
  const guideText = state.onboarding?.guideViewed ? '已查看' : '未查看';
  const riskText = state.execConfig.riskAcknowledged ? '已确认' : '未确认';
  const greetingText = state.execConfig.bossGreetingConfirmed ? '已确认' : '未确认';
  els.cfgOnboardingStatus.textContent =
    `免责声明：${disclaimerText} ｜ 使用说明：${guideText} ｜ 首次风险确认：${riskText} ｜ BOSS 官方默认招呼语确认：${greetingText}（可在侧边栏完成首次风险与招呼语确认）`;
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

/* ================= 表单快照序列化（用于精准脏检测） ================= */
function serializeWeightsSectionFromForm() {
  const weights = {};
  for (const key of WEIGHT_KEYS) {
    weights[key] = els.weights[key].value.trim();
  }
  return JSON.stringify({
    weights,
    thCandidate: els.thCandidate.value.trim(),
    thAutosend: els.thAutosend.value.trim(),
    thCompleteness: els.thCompleteness.value.trim()
  });
}

function serializeRulesSectionFromForm() {
  return JSON.stringify({
    reqPosition: els.reqPosition.checked,
    reqCity: els.reqCity.checked,
    reqExperience: els.reqExperience.checked,
    reqEducation: els.reqEducation.checked,
    reqStrictMissing: els.reqStrictMissing.checked,
    reqSkills: parseKeywordList(els.reqSkills.value),
    excTitle: parseKeywordList(els.excTitle.value),
    excCompany: parseKeywordList(els.excCompany.value),
    excDesc: parseKeywordList(els.excDesc.value),
    excCities: parseKeywordList(els.excCities.value),
    excWorkModes: parseKeywordList(els.excWorkModes.value)
  });
}

function serializeAliasesSectionFromForm() {
  return JSON.stringify({
    enableBuiltinPositionAliases: els.ruleBuiltinPosAliases.checked,
    positions: parseAliasText(els.aliasPositions.value),
    skills: parseAliasText(els.aliasSkills.value),
    cities: parseAliasText(els.aliasCities.value)
  });
}

function serializeExecSectionFromForm() {
  return JSON.stringify({
    dailyLimit: els.cfgDailyLimit.value.trim(),
    minInterval: els.cfgMinInterval.value.trim(),
    maxInterval: els.cfgMaxInterval.value.trim(),
    onlyComplete: els.cfgOnlyComplete.checked,
    stopOnFailure: els.cfgStopOnFailure.checked,
    confirmBeforeStart: els.cfgConfirmBeforeStart.checked,
    showBadges: els.cfgShowBadges.checked,
    autoDetectReplies: els.cfgAutoDetectReplies.checked,
    logRetention: els.cfgLogRetention.value.trim(),
    accountNote: cleanText(els.cfgAccountNote.value),
    sessionLimit: els.cfgSessionLimit.value.trim(),
    maxEmptyScrolls: els.cfgMaxEmptyScrolls.value.trim(),
    cardSwitchDelay: els.cfgCardSwitchDelay.value.trim(),
    maxParseFailures: els.cfgMaxParseFailures.value.trim(),
    detailSyncTimeout: els.cfgDetailSyncTimeout.value.trim(),
    modalConfirmTimeout: els.cfgModalConfirmTimeout.value.trim(),
    scrollWaitTimeout: els.cfgScrollWaitTimeout.value.trim()
  });
}

function captureRulesBaselines() {
  state.baselines.weights = serializeWeightsSectionFromForm();
  state.baselines.rules = serializeRulesSectionFromForm();
  state.baselines.aliases = serializeAliasesSectionFromForm();
}

function captureExecBaseline() {
  state.baselines.exec = serializeExecSectionFromForm();
}

function updateDirtyIndicators() {
  state.dirty.weights = serializeWeightsSectionFromForm() !== state.baselines.weights;
  state.dirty.rules = serializeRulesSectionFromForm() !== state.baselines.rules;
  state.dirty.aliases = serializeAliasesSectionFromForm() !== state.baselines.aliases;
  state.dirty.exec = serializeExecSectionFromForm() !== state.baselines.exec;

  state.rulesDirty = state.dirty.weights || state.dirty.rules || state.dirty.aliases;
  state.execDirty = state.dirty.exec;

  const dotMap = {
    'sec-weights': state.dirty.weights,
    'sec-rules': state.dirty.rules,
    'sec-aliases': state.dirty.aliases,
    'sec-exec': state.dirty.exec
  };
  for (const [secId, isDirty] of Object.entries(dotMap)) {
    const dot = document.querySelector(`.dirty-dot[data-dirty-for="${secId}"]`);
    if (dot) dot.classList.toggle('is-show', isDirty);
  }

  const anyDirty = state.rulesDirty || state.execDirty;
  els.floatBar.classList.toggle('is-hidden', !anyDirty);
  els.floatBar.setAttribute('aria-hidden', anyDirty ? 'false' : 'true');
  els.page.classList.toggle('has-dirty-bar', anyDirty);

  if (anyDirty) {
    const changedLabels = [];
    if (state.dirty.weights) changedLabels.push('权重与阈值');
    if (state.dirty.rules) changedLabels.push('必需与排除');
    if (state.dirty.aliases) changedLabels.push('规则词典别名');
    if (state.dirty.exec) changedLabels.push('执行限额与高级');
    els.floatMsg.textContent = `未保存改动：${changedLabels.join('、')}`;
  }
}

/* ================= 渲染表单与五维权重联动 ================= */
function syncRangeTrackFill(rangeEl) {
  if (!rangeEl) return;
  const min = Number(rangeEl.min || 0);
  const max = Number(rangeEl.max || 100);
  const val = Number(rangeEl.value || 0);
  const span = max - min;
  const ratio = span > 0 ? clamp((val - min) / span, 0, 1, 0) : 0;
  const pct = ratio * 100;
  rangeEl.style.setProperty('--range-pct', `${pct.toFixed(1)}%`);
  rangeEl.style.setProperty('--range-ratio', ratio.toFixed(4));
  rangeEl.style.setProperty('--range-active', ratio > 0 ? '1' : '0');
}

function syncPresetButtonsState(values) {
  const presetBtns = [
    { key: 'balanced', btn: els.btnResetWeights },
    { key: 'tech', btn: els.btnPresetTech },
    { key: 'strictTitle', btn: els.btnPresetStrictTitle }
  ];
  for (const { key, btn } of presetBtns) {
    if (!btn) continue;
    const preset = WEIGHT_PRESETS[key];
    const isMatch = WEIGHT_KEYS.every((dim) => Number(values[dim]) === preset[dim]);
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
  }
}

function updateWeightPreview() {
  let sum = 0;
  let invalid = false;
  const values = {};

  for (const key of WEIGHT_KEYS) {
    const rawText = els.weights[key].value.trim();
    const num = rawText === '' ? 0 : Number(rawText);
    if (!Number.isFinite(num) || num < 0) {
      invalid = true;
      values[key] = 0;
    } else {
      values[key] = num;
      sum += num;
    }

    // 同步滑块位置与 Apple 原生轨道已填进度（--range-pct）
    const rangeEl = els.weightRanges[key];
    if (rangeEl) {
      rangeEl.value = String(clamp(Math.round(values[key]), 0, 100, 0));
      syncRangeTrackFill(rangeEl);
    }
  }

  const isEmpty = invalid || sum <= 0;
  els.stackedBar?.classList.toggle('is-empty', isEmpty);

  for (const key of WEIGHT_KEYS) {
    const pct = sum > 0 && !invalid ? (values[key] / sum) * 100 : 0;
    const pctText = `${pct.toFixed(1)}%`;
    els.weightPcts[key].textContent = pctText;
    if (els.weightLegendPcts[key]) {
      els.weightLegendPcts[key].textContent = pctText;
    }
    const seg = els.stackedBar?.querySelector(`[data-seg="${key}"]`);
    if (seg) {
      seg.style.width = `${pct.toFixed(2)}%`;
      seg.style.opacity = pct > 0 ? '1' : '0';
      seg.title = `${WEIGHT_LABELS[key]}：${pctText}`;
    }
  }

  if (invalid) {
    els.weightSumHint.textContent = '权重必须为非负数字，请修正负数或非法值。';
    els.weightSumHint.classList.add('is-error');
  } else if (sum <= 0) {
    els.weightSumHint.textContent = '权重总和为 0（已拦截）：请至少为一个维度设置大于 0 的权重。';
    els.weightSumHint.classList.add('is-error');
  } else {
    els.weightSumHint.textContent = `当前权重总和：${Math.round(sum * 10) / 10}（系统已按上方百分比与彩条自动归一化）`;
    els.weightSumHint.classList.remove('is-error');
  }

  syncPresetButtonsState(values);
}

function applyWeightPreset(presetKey, toastLabel) {
  const preset = WEIGHT_PRESETS[presetKey];
  if (!preset) return;
  for (const key of WEIGHT_KEYS) {
    els.weights[key].value = String(preset[key]);
    if (els.weightRanges[key]) {
      els.weightRanges[key].value = String(preset[key]);
      syncRangeTrackFill(els.weightRanges[key]);
    }
  }
  updateWeightPreview();
  runRealtimeConflictCheck();
  updateDirtyIndicators();
  showToast(`已切换「${toastLabel}」权重策略（保存后生效）`, 'info');
}

function renderRulesToForm(rules) {
  const w = rules?.weights || DEFAULT_RULES.weights;
  for (const key of WEIGHT_KEYS) {
    const val = w[key] ?? DEFAULT_RULES.weights[key];
    els.weights[key].value = String(val);
    if (els.weightRanges[key]) {
      els.weightRanges[key].value = String(clamp(Math.round(Number(val) || 0), 0, 100, 0));
      syncRangeTrackFill(els.weightRanges[key]);
    }
  }
  updateWeightPreview();

  const th = rules?.thresholds || DEFAULT_RULES.thresholds;
  els.thCandidate.value = String(th.candidateMinScore ?? 55);
  els.thAutosend.value = String(th.autoSendMinScore ?? 70);
  els.thCompleteness.value = String(th.minCompleteness ?? 70);

  const req = rules?.required || DEFAULT_RULES.required;
  els.reqPosition.checked = Boolean(req.position);
  els.reqCity.checked = Boolean(req.city);
  els.reqExperience.checked = Boolean(req.experience);
  els.reqEducation.checked = Boolean(req.education);
  els.reqStrictMissing.checked = req.strictMissing !== false;
  els.reqSkills.value = (req.skills || []).join(', ');

  const exc = rules?.exclude || DEFAULT_RULES.exclude;
  els.excTitle.value = (exc.titleKeywords || []).join(', ');
  els.excCompany.value = (exc.companyKeywords || []).join(', ');
  els.excDesc.value = (exc.descriptionKeywords || []).join(', ');
  els.excCities.value = (exc.cities || []).join(', ');
  els.excWorkModes.value = (exc.workModes || []).join(', ');

  const aliases = rules?.customAliases || {};
  els.ruleBuiltinPosAliases.checked = rules?.enableBuiltinPositionAliases !== false;
  els.aliasPositions.value = formatAliasMap(aliases.positions);
  els.aliasSkills.value = formatAliasMap(aliases.skills);
  els.aliasCities.value = formatAliasMap(aliases.cities);

  captureRulesBaselines();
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

  captureExecBaseline();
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

/* ================= 冲突校验与联动脉冲定位 ================= */
function resolveConflictTargetId(errText = '') {
  const text = String(errText || '');
  for (const key of WEIGHT_KEYS) {
    if (text.includes(`「${key}」`) || text.includes(WEIGHT_LABELS[key])) {
      return `w-${key}`;
    }
  }
  if (text.includes('权重')) return 'weights-grid';
  if (text.includes('阈值倒挂')) return 'th-autosend';
  if (text.includes('候选最低分')) return 'th-candidate';
  if (text.includes('自动沟通最低分')) return 'th-autosend';
  if (text.includes('完整度')) return 'th-completeness';
  if (text.includes('阈值')) return 'thresholds-group';
  if (text.includes('必备技能')) return 'req-skills';
  if (text.includes('排除标题') || text.includes('目标岗位')) return 'exc-title';
  if (text.includes('排除公司')) return 'exc-company';
  if (text.includes('排除职责') || text.includes('排除描述')) return 'exc-desc';
  if (text.includes('排除城市') || text.includes('期望城市')) return 'exc-cities';
  if (text.includes('工作方式')) return 'exc-work-modes';
  if (text.includes('别名')) return 'sec-aliases';
  return 'sec-weights';
}

function locateAndPulseElement(targetId) {
  const rawEl = document.getElementById(targetId);
  if (!rawEl) return;

  const containerEl =
    rawEl.closest?.('.weight-item') ||
    rawEl.closest?.('.field') ||
    rawEl;

  containerEl.scrollIntoView({ behavior: 'smooth', block: 'center' });

  if (
    rawEl instanceof HTMLInputElement ||
    rawEl instanceof HTMLTextAreaElement ||
    rawEl instanceof HTMLSelectElement
  ) {
    try {
      rawEl.focus({ preventScroll: true });
    } catch {
      rawEl.focus();
    }
  }

  if (activePulseEl) {
    activePulseEl.classList.remove('is-locate-pulse');
  }
  if (activePulseTimer) {
    clearTimeout(activePulseTimer);
  }
  // 强制重排以重新触发脉冲动画
  void containerEl.offsetWidth;
  containerEl.classList.add('is-locate-pulse');
  activePulseEl = containerEl;
  activePulseTimer = setTimeout(() => {
    containerEl.classList.remove('is-locate-pulse');
    if (activePulseEl === containerEl) activePulseEl = null;
  }, 1700);
}

function renderConflictList(errors = []) {
  state.lastConflicts = Array.isArray(errors) ? [...errors] : [];
  const count = state.lastConflicts.length;

  if (els.validationPill && els.validationText) {
    els.validationPill.classList.toggle('is-error', count > 0);
    els.validationPill.classList.toggle('is-valid', count === 0);
    els.validationText.textContent = count > 0 ? `存在 ${count} 项冲突` : '配置无冲突';
    els.validationPill.title =
      count > 0 ? '点击跳转到冲突列表并定位修正' : '当前匹配规则与求职条件无冲突';
  }

  if (count === 0) {
    els.conflictBanner.hidden = true;
    els.conflictList.innerHTML = '';
    return;
  }

  els.conflictBanner.hidden = false;
  els.conflictList.innerHTML = state.lastConflicts
    .map((err) => {
      const targetId = resolveConflictTargetId(err);
      return (
        `<li>` +
        `<button type="button" class="conflict-item-btn" data-conflict-target="${escapeHtml(targetId)}">` +
        `<span class="conflict-item-text">${escapeHtml(err)}</span>` +
        `<span class="conflict-locate-tag">点击定位 →</span>` +
        `</button>` +
        `</li>`
      );
    })
    .join('');
}

function renderWarningList(warnings = []) {
  if (!els.warningBanner || !els.warningList) return;
  const list = Array.isArray(warnings) ? warnings.filter(Boolean) : [];
  if (list.length === 0) {
    els.warningBanner.hidden = true;
    els.warningList.innerHTML = '';
    return;
  }
  els.warningBanner.hidden = false;
  els.warningList.innerHTML = list.map((w) => `<li>${escapeHtml(w)}</li>`).join('');
}

function runRealtimeConflictCheck() {
  const candidate = readCandidateRulesFromForm();
  const check = validateRulesConflict(state.profile, candidate);
  renderConflictList(check.valid ? [] : check.errors);
  renderWarningList(check.warnings || []);
  return { candidate, check };
}

/* ================= 数据加载与保存 ================= */
async function loadAllSettings() {
  const res = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
  if (!res.ok) {
    document.documentElement?.classList?.remove('bja-first-run-active');
    document.body?.classList?.remove('bja-first-run-active');
    showToast(res.error || '加载配置失败', 'error');
    return;
  }
  const snap = res.data || {};
  state.profile = snap.profile || { ...DEFAULT_PROFILE };
  state.rules = snap.rules || state.rules;
  state.execConfig = snap.execConfig || { ...DEFAULT_EXEC_CONFIG };
  state.onboarding = snap.onboarding || state.onboarding;

  const resolvedTheme = applyTheme(state.execConfig.uiTheme || 'light');
  updateThemeToggleUI(resolvedTheme);

  renderHeaderMeta();
  renderRulesToForm(state.rules);
  renderExecConfigToForm(state.execConfig);
  runRealtimeConflictCheck();
  updateDirtyIndicators();
  firstRunGate.sync(state.onboarding);
}

async function handleSaveRules({ silentSuccessToast = false } = {}) {
  updateWeightPreview();
  const { candidate, check } = runRealtimeConflictCheck();
  if (!check.valid) {
    els.conflictBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast('存在规则冲突或非法参数，请先修正红色告警项', 'error');
    return { ok: false, blockedByConflict: true };
  }

  els.btnSaveRules.disabled = true;
  try {
    const res = await sendToBackground(MSG.SAVE_RULES, candidate);
    if (!res.ok) {
      renderConflictList([res.error || '保存匹配规则失败']);
      els.conflictBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast(res.error || '保存匹配规则失败', 'error');
      return { ok: false };
    }

    state.rules = res.data?.rules || candidate;
    renderRulesToForm(state.rules);
    runRealtimeConflictCheck();
    updateDirtyIndicators();

    const warns = res.data?.warnings || [];
    if (!silentSuccessToast) {
      if (warns.length > 0) {
        showToast(`规则已保存（提示：${warns[0]}）`, 'warn');
      } else {
        showToast('匹配规则已保存并生效', 'ok');
      }
    }
    return { ok: true, warnings: warns };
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

async function handleSaveExecConfig({ silentSuccessToast = false } = {}) {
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
      return { ok: false };
    }
    state.execConfig = res.data?.execConfig || { ...state.execConfig, ...payload };
    // 强制将钳位规范化后的真实值回写到 DOM
    renderExecConfigToForm(state.execConfig);
    renderHeaderMeta();
    updateDirtyIndicators();

    if (!silentSuccessToast) {
      showToast(
        adjusted
          ? '执行配置已保存（超范围参数已按安全护栏自动钳位并回写输入框）'
          : '执行配置已保存并生效',
        adjusted ? 'warn' : 'ok'
      );
    }
    return { ok: true, adjusted };
  } finally {
    els.btnSaveExec.disabled = false;
  }
}

function handleDiscardAllChanges() {
  renderRulesToForm(state.rules);
  renderExecConfigToForm(state.execConfig);
  runRealtimeConflictCheck();
  updateDirtyIndicators();
  showToast('已放弃未保存的更改并还原表单', 'info');
}

async function handleSaveAllChanges() {
  if (state.savingAll) return;
  const needRules = state.rulesDirty;
  const needExec = state.execDirty;
  if (!needRules && !needExec) return;

  // 若有规则变更先校验冲突，冲突时立即阻断并定位到首个冲突字段
  if (needRules) {
    updateWeightPreview();
    const { check } = runRealtimeConflictCheck();
    if (!check.valid) {
      const firstErr = check.errors[0] || '请修正红色告警项';
      const firstTarget = resolveConflictTargetId(firstErr);
      showToast(`无法保存：${firstErr}`, 'error');
      locateAndPulseElement(firstTarget);
      return;
    }
  }

  state.savingAll = true;
  els.btnSaveAll.disabled = true;
  els.btnDiscardAll.disabled = true;
  try {
    let rulesWarnings = [];
    let execAdjusted = false;

    if (needRules) {
      const rRes = await handleSaveRules({ silentSuccessToast: true });
      if (!rRes.ok) return;
      rulesWarnings = rRes.warnings || [];
    }

    if (needExec) {
      const eRes = await handleSaveExecConfig({ silentSuccessToast: true });
      if (!eRes.ok) return;
      execAdjusted = Boolean(eRes.adjusted);
    }

    if (execAdjusted) {
      showToast('全部变更已保存（超范围执行参数已按安全护栏自动钳位并回写）', 'warn');
    } else if (rulesWarnings.length > 0) {
      showToast(`全部变更已保存（提示：${rulesWarnings[0]}）`, 'warn');
    } else {
      showToast('全部配置变更已保存并生效', 'ok');
    }
  } finally {
    state.savingAll = false;
    els.btnSaveAll.disabled = false;
    els.btnDiscardAll.disabled = false;
    updateDirtyIndicators();
  }
}

/* ================= 备份导出/导入与安全清理 ================= */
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

/* ================= 左侧目录 ScrollSpy 高亮 ================= */
function setActiveNav(secId) {
  if (!els.nav) return;
  const links = els.nav.querySelectorAll('.opt-nav-item[data-sec]');
  for (const link of links) {
    const active = link.dataset.sec === secId;
    link.classList.toggle('is-active', active);
    if (active) {
      link.setAttribute('aria-current', 'true');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

function initScrollSpy() {
  const sections = SECTION_IDS.map((id) => document.getElementById(id)).filter(Boolean);
  if (sections.length === 0) return;

  let rafId = 0;

  function computeActiveSection() {
    rafId = 0;
    const isNarrow = window.innerWidth < 860;
    const anchorTop = isNarrow ? 170 : 96;
    const docEl = document.documentElement;
    const nearBottom =
      window.scrollY + window.innerHeight >= docEl.scrollHeight - 24;

    if (nearBottom) {
      setActiveNav(sections[sections.length - 1].id);
      return;
    }

    let currentId = sections[0].id;
    for (const sec of sections) {
      const rect = sec.getBoundingClientRect();
      if (rect.top <= anchorTop) {
        currentId = sec.id;
      } else {
        break;
      }
    }
    setActiveNav(currentId);
  }

  const onScrollOrResize = () => {
    if (rafId) return;
    rafId = window.requestAnimationFrame(computeActiveSection);
  };

  window.addEventListener('scroll', onScrollOrResize, { passive: true });
  window.addEventListener('resize', onScrollOrResize, { passive: true });

  if (els.nav) {
    els.nav.addEventListener('click', (event) => {
      const link = event.target?.closest?.('.opt-nav-item[data-sec]');
      if (!link) return;
      const targetId = link.dataset.sec;
      const targetEl = document.getElementById(targetId);
      if (targetEl) {
        event.preventDefault();
        setActiveNav(targetId);
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        try {
          history.replaceState(null, '', `#${targetId}`);
        } catch {
          // 忽略受限环境下的 history 修改
        }
      }
    });
  }

  computeActiveSection();
}

/* ================= 事件绑定 ================= */
function bindEvents() {
  // 首帧立即初始化默认滑块轨道填充进度（防数据返回前空轨闪动）
  for (const key of WEIGHT_KEYS) {
    syncRangeTrackFill(els.weightRanges[key]);
  }

  // 主题与使用说明
  els.btnToggleTheme?.addEventListener('click', handleToggleTheme);
  els.btnOpenGuide?.addEventListener('click', openGuideModal);
  els.btnCloseGuide?.addEventListener('click', closeGuideModal);
  els.btnGuideOk?.addEventListener('click', closeGuideModal);
  els.guideModal?.addEventListener('click', (event) => {
    if (event.target === els.guideModal) {
      closeGuideModal();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.guideModal && !els.guideModal.hidden) {
      closeGuideModal();
    }
  });

  // 左侧校验状态胶囊点击跳转到冲突横幅
  els.validationPill?.addEventListener('click', () => {
    if (state.lastConflicts.length > 0 && !els.conflictBanner.hidden) {
      els.conflictBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  // 冲突列表项点击定位
  els.conflictList?.addEventListener('click', (event) => {
    const btn = event.target?.closest?.('.conflict-item-btn[data-conflict-target]');
    if (!btn) return;
    const targetId = btn.dataset.conflictTarget;
    if (targetId) {
      locateAndPulseElement(targetId);
    }
  });

  // 权重数字框与滑块双向联动
  for (const key of WEIGHT_KEYS) {
    els.weights[key].addEventListener('input', () => {
      updateWeightPreview();
      runRealtimeConflictCheck();
      updateDirtyIndicators();
    });

    const rangeEl = els.weightRanges[key];
    if (rangeEl) {
      rangeEl.addEventListener('input', () => {
        els.weights[key].value = rangeEl.value;
        updateWeightPreview();
        runRealtimeConflictCheck();
        updateDirtyIndicators();
      });
    }
  }

  // 3 个权重策略预设按钮（#btn-reset-weights 复用为「均衡默认」）
  els.btnResetWeights?.addEventListener('click', () => {
    applyWeightPreset('balanced', '均衡默认');
  });
  els.btnPresetTech?.addEventListener('click', () => {
    applyWeightPreset('tech', '技术栈优先');
  });
  els.btnPresetStrictTitle?.addEventListener('click', () => {
    applyWeightPreset('strictTitle', '精准卡岗名');
  });

  // 规则表单变更监听（第 1~3 节）
  const ruleInputs = [
    els.thCandidate,
    els.thAutosend,
    els.thCompleteness,
    els.reqPosition,
    els.reqCity,
    els.reqExperience,
    els.reqEducation,
    els.reqStrictMissing,
    els.reqSkills,
    els.excTitle,
    els.excCompany,
    els.excDesc,
    els.excCities,
    els.excWorkModes,
    els.ruleBuiltinPosAliases,
    els.aliasPositions,
    els.aliasSkills,
    els.aliasCities
  ];
  const onRuleFieldChange = () => {
    runRealtimeConflictCheck();
    updateDirtyIndicators();
  };
  for (const input of ruleInputs) {
    input.addEventListener('input', onRuleFieldChange);
    input.addEventListener('change', onRuleFieldChange);
  }

  // 执行配置表单变更监听（第 4 节）
  const execInputs = [
    els.cfgDailyLimit,
    els.cfgMinInterval,
    els.cfgMaxInterval,
    els.cfgOnlyComplete,
    els.cfgStopOnFailure,
    els.cfgConfirmBeforeStart,
    els.cfgShowBadges,
    els.cfgAutoDetectReplies,
    els.cfgLogRetention,
    els.cfgAccountNote,
    els.cfgSessionLimit,
    els.cfgMaxEmptyScrolls,
    els.cfgCardSwitchDelay,
    els.cfgMaxParseFailures,
    els.cfgDetailSyncTimeout,
    els.cfgModalConfirmTimeout,
    els.cfgScrollWaitTimeout
  ];
  for (const input of execInputs) {
    input.addEventListener('input', updateDirtyIndicators);
    input.addEventListener('change', updateDirtyIndicators);
  }

  // 分区保存 & 悬浮栏操作
  els.btnSaveRules.addEventListener('click', () => handleSaveRules());
  els.btnSaveExec.addEventListener('click', () => handleSaveExecConfig());
  els.btnDiscardAll?.addEventListener('click', handleDiscardAllChanges);
  els.btnSaveAll?.addEventListener('click', handleSaveAllChanges);

  // 备份与清理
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

  // 跨页配置变更同步（含远端主题同步，绝不误冲未保存表单）
  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        const payload = message.payload || {};
        if (payload.profile) state.profile = payload.profile;
        if (payload.onboarding) {
          state.onboarding = payload.onboarding;
          firstRunGate.sync(state.onboarding);
        }
        if (payload.execConfig) {
          const prevTheme = state.execConfig?.uiTheme;
          const nextTheme = payload.execConfig.uiTheme || 'light';
          state.execConfig = payload.execConfig;
          if (nextTheme !== prevTheme || document.documentElement?.dataset?.themePref !== nextTheme) {
            const resolved = applyTheme(nextTheme);
            updateThemeToggleUI(resolved);
          }
          if (
            payload.reason !== 'ui_theme_changed' &&
            payload.reason !== 'onboarding_updated' &&
            !state.execDirty
          ) {
            renderExecConfigToForm(state.execConfig);
          }
        }
        if (payload.rules) {
          if (!state.rulesDirty) {
            state.rules = payload.rules;
            renderRulesToForm(state.rules);
          } else {
            state.rules.exclude = {
              ...state.rules.exclude,
              manualJobIds: payload.rules.exclude?.manualJobIds || state.rules.exclude.manualJobIds
            };
          }
        }
        renderHeaderMeta();
        runRealtimeConflictCheck();
        updateDirtyIndicators();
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

// 首帧立即初始化主题（从 localStorage 预渲染防闪白并跟随系统变更）
const themeHandle = initTheme((resolved) => {
  updateThemeToggleUI(resolved);
});
updateThemeToggleUI(themeHandle.resolved);

attachOptionsErrorLogger();
initHelpTooltips();
renderVersion();
initScrollSpy();
bindEvents();
loadAllSettings();
