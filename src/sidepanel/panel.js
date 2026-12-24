/**
 * Side Panel 主交互界面逻辑
 * - 启动建立 PORT_NAMES.SIDEPANEL_LIFECYCLE 生命周期长连接并持续上报激活 Tab ID（侧边栏关闭 SW 秒停）
 * - 顶部固定状态条 + 持续展示阻断告警横幅（不自动消失）+ 首次风险与默认招呼语确认卡片
 * - 4 个主 Tab：执行与筛选 / 求职条件 / 台账与回复率（含 DPR 高清近 7 天 Canvas 柱图）/ 运行日志
 * - 严格安全纪律：所有动态文本与 HTML 属性插值 100% 经由 escapeHtml，零内联事件（符合 MV3 CSP）
 */

import {
  DEFAULT_EXEC_CONFIG,
  DEFAULT_PROFILE,
  DEFAULT_RULES,
  EXEC_STATUS,
  EXEC_STATUS_LABELS,
  HARD_LIMITS,
  JOB_STATUS,
  JOB_STATUS_LABELS,
  PAGE_TYPES
} from '../shared/constants.js';
import {
  MSG,
  PORT_NAMES,
  sendToBackground,
  sendToTab
} from '../shared/protocol.js';
import {
  clamp,
  cleanText,
  debounce,
  downloadJsonFile,
  escapeHtml,
  formatCountdownSec,
  formatLocalDateTime,
  formatRelativeTime,
  parseKeywordList
} from '../shared/utils.js';
import { validateRulesConflict } from '../engine/matcher.js';

const DIMENSION_LABELS = Object.freeze({
  position: '岗位',
  city: '城市',
  salary: '薪资',
  skills: '技能',
  experience: '经验',
  education: '学历'
});

const MISSING_LABELS = Object.freeze({
  title: '职位名',
  company: '公司名',
  city: '城市',
  salary: '薪资',
  experience: '经验',
  education: '学历',
  description: '职位描述'
});

const ACTIVE_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING
]);

const DEDUP_JOB_STATUSES = new Set([
  JOB_STATUS.SENDING,
  JOB_STATUS.SENT,
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW,
  JOB_STATUS.REJECTED,
  JOB_STATUS.EXTERNAL_PROCESSED
]);

const els = {
  // 顶部状态条
  brandDot: document.getElementById('brand-status-dot'),
  version: document.getElementById('sp-version'),
  btnRefreshAll: document.getElementById('btn-refresh-all'),
  btnOpenOptions: document.getElementById('btn-open-options'),
  badgePageStatus: document.getElementById('badge-page-status'),
  badgeMasterStatus: document.getElementById('badge-master-status'),
  badgeExecStatus: document.getElementById('badge-exec-status'),
  topTodayProgress: document.getElementById('top-today-progress'),
  topTodayBar: document.getElementById('top-today-bar'),
  topResponseRate: document.getElementById('top-response-rate'),

  // 阻断告警横幅
  blockerBanner: document.getElementById('blocker-banner'),
  blockerTitle: document.getElementById('blocker-title'),
  blockerWhat: document.getElementById('blocker-what'),
  blockerSentStatus: document.getElementById('blocker-sent-status'),
  blockerNextStep: document.getElementById('blocker-next-step'),
  btnDismissBlocker: document.getElementById('btn-dismiss-blocker'),

  // 首次引导卡片
  onboardingCard: document.getElementById('onboarding-card'),
  chkRiskAck: document.getElementById('chk-risk-ack'),
  chkGreetingAck: document.getElementById('chk-greeting-ack'),
  btnConfirmOnboarding: document.getElementById('btn-confirm-onboarding'),

  // Tab 按钮与面板
  tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
  tabPanels: {
    exec: document.getElementById('tab-exec'),
    profile: document.getElementById('tab-profile'),
    records: document.getElementById('tab-records'),
    logs: document.getElementById('tab-logs')
  },

  // Tab 1: 执行与筛选
  toggleMasterSwitch: document.getElementById('toggle-master-switch'),
  masterSwitchHint: document.getElementById('master-switch-hint'),
  btnScanPage: document.getElementById('btn-scan-page'),
  btnStartExec: document.getElementById('btn-start-exec'),
  btnPauseResume: document.getElementById('btn-pause-resume'),
  btnStopExec: document.getElementById('btn-stop-exec'),
  btnEmergencyStop: document.getElementById('btn-emergency-stop'),
  startConfirmBox: document.getElementById('start-confirm-box'),
  startConfirmText: document.getElementById('start-confirm-text'),
  btnCancelStart: document.getElementById('btn-cancel-start'),
  btnConfirmStart: document.getElementById('btn-confirm-start'),
  cooldownPanel: document.getElementById('cooldown-panel'),
  cooldownLabel: document.getElementById('cooldown-label'),
  cooldownBar: document.getElementById('cooldown-bar'),
  currentJobHint: document.getElementById('current-job-hint'),
  cntScanned: document.getElementById('cnt-scanned'),
  cntEligible: document.getElementById('cnt-eligible'),
  cntSkipped: document.getElementById('cnt-skipped'),
  cntSent: document.getElementById('cnt-sent'),
  cntUnknown: document.getElementById('cnt-unknown'),
  jobListCount: document.getElementById('job-list-count'),
  filterJobStatus: document.getElementById('filter-job-status'),
  jobResultsList: document.getElementById('job-results-list'),

  // Tab 2: 求职条件
  profileConfirmBadge: document.getElementById('profile-confirm-badge'),
  profileVersionText: document.getElementById('profile-version-text'),
  formProfile: document.getElementById('form-profile'),
  pfPositions: document.getElementById('pf-positions'),
  pfCities: document.getElementById('pf-cities'),
  pfAllowRemote: document.getElementById('pf-allow-remote'),
  pfMinSalary: document.getElementById('pf-min-salary'),
  pfMaxSalary: document.getElementById('pf-max-salary'),
  pfSkills: document.getElementById('pf-skills'),
  pfExperience: document.getElementById('pf-experience'),
  pfEducation: document.getElementById('pf-education'),
  pfNote: document.getElementById('pf-note'),
  profileDirtyHint: document.getElementById('profile-dirty-hint'),
  profileFeedback: document.getElementById('profile-feedback'),
  btnSaveProfile: document.getElementById('btn-save-profile'),

  // Tab 3: 台账与回复率
  statTodayGreeted: document.getElementById('stat-today-greeted'),
  statTodayRemaining: document.getElementById('stat-today-remaining'),
  statAllGreeted: document.getElementById('stat-all-greeted'),
  statAllAnomalies: document.getElementById('stat-all-anomalies'),
  statResponseRate: document.getElementById('stat-response-rate'),
  statReplySub: document.getElementById('stat-reply-sub'),
  statInterviewRate: document.getElementById('stat-interview-rate'),
  statInterviewSub: document.getElementById('stat-interview-sub'),
  trendCanvas: document.getElementById('trend-canvas'),
  trendEmpty: document.getElementById('trend-empty'),
  recordsCount: document.getElementById('records-count'),
  btnRefreshRecords: document.getElementById('btn-refresh-records'),
  searchRecords: document.getElementById('search-records'),
  filterRecordStatus: document.getElementById('filter-record-status'),
  recordsList: document.getElementById('records-list'),

  // Tab 4: 运行日志
  filterLogLevel: document.getElementById('filter-log-level'),
  btnExportLogs: document.getElementById('btn-export-logs'),
  btnClearLogs: document.getElementById('btn-clear-logs'),
  btnRefreshLogs: document.getElementById('btn-refresh-logs'),
  logsCount: document.getElementById('logs-count'),
  logsList: document.getElementById('logs-list'),

  // 使用说明弹窗
  btnOpenGuide: document.getElementById('btn-open-guide'),
  guideModal: document.getElementById('guide-modal'),
  btnCloseGuide: document.getElementById('btn-close-guide'),
  btnGuideOk: document.getElementById('btn-guide-ok'),
  btnGuideGotoOptions: document.getElementById('btn-guide-goto-options'),

  toastContainer: document.getElementById('toast-container')
};

const state = {
  activeTab: 'exec',
  activeTabId: null,
  lifecyclePort: null,
  profile: { ...DEFAULT_PROFILE },
  rules: {
    weights: { ...DEFAULT_RULES.weights },
    required: { ...DEFAULT_RULES.required, skills: [] },
    exclude: { ...DEFAULT_RULES.exclude, manualJobIds: [] },
    thresholds: { ...DEFAULT_RULES.thresholds },
    customAliases: { positions: {}, skills: {}, cities: {} }
  },
  execConfig: { ...DEFAULT_EXEC_CONFIG },
  onboarding: { completed: false, completedAt: null },
  stats: null,
  profileDirty: false,
  savingMaster: false,

  // 页面与执行状态快照（来自 Content Script）
  pageSnapshot: {
    status: EXEC_STATUS.IDLE,
    statusLabel: EXEC_STATUS_LABELS[EXEC_STATUS.IDLE],
    page: {
      pageType: PAGE_TYPES.UNSUPPORTED,
      loggedIn: false,
      supported: false,
      canAutoExec: false,
      reason: '请打开 BOSS 直聘职位页面'
    },
    currentJob: null,
    cooldown: { active: false, totalSec: 0, totalMs: 0, remainingMs: 0, remainingText: '0.0s', progress: 0 },
    blocker: null,
    counts: { scanned: 0, eligible: 0, skipped: 0, sent: 0, unknown: 0 },
    jobs: []
  },
  dismissedBlockerTs: null,
  manualBlocker: null,
  lastSnapshotSignature: '',
  records: [],
  logs: []
};

// ================== 通用提示与版本 ==================

function showToast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind === 'ok' ? 'is-ok' : kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : ''}`;
  el.textContent = text;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3000);
}

function renderVersion() {
  try {
    const version = chrome.runtime?.getManifest?.()?.version || '';
    els.version.textContent = version ? `v${version}` : '';
  } catch {
    els.version.textContent = '';
  }
}

// ================== 侧边栏生命周期保活连接 ==================

async function queryCurrentActiveTabId() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs?.[0]?.id;
    return typeof tabId === 'number' ? tabId : null;
  } catch {
    return null;
  }
}

function reportActiveTabToLifecyclePort(tabId) {
  if (!state.lifecyclePort || typeof tabId !== 'number') return;
  try {
    state.lifecyclePort.postMessage({ tabId });
  } catch {
    // 端口已断开时忽略
  }
}

function connectLifecyclePort() {
  try {
    const port = chrome.runtime.connect({ name: PORT_NAMES.SIDEPANEL_LIFECYCLE });
    state.lifecyclePort = port;

    port.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_EXEC_UPDATE && message.payload) {
        applyExecSnapshot(message.payload);
      } else if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        refreshBackgroundState();
      }
    });

    port.onDisconnect.addListener(() => {
      state.lifecyclePort = null;
      // 仅在窗口仍未卸载时尝试重连（如 SW 空闲重启）
      if (document.visibilityState !== 'hidden') {
        setTimeout(() => {
          if (!state.lifecyclePort) {
            connectLifecyclePort();
          }
        }, 800);
      }
    });

    if (typeof state.activeTabId === 'number') {
      reportActiveTabToLifecyclePort(state.activeTabId);
    }
  } catch {
    state.lifecyclePort = null;
  }
}

// ================== 顶部状态条、阻断告警、引导卡片渲染 ==================

function getExecBadgeClass(status) {
  switch (status) {
    case EXEC_STATUS.RUNNING:
    case EXEC_STATUS.SCANNING:
    case EXEC_STATUS.SCROLLING:
      return 'badge-teal';
    case EXEC_STATUS.COOLDOWN:
      return 'badge-blue';
    case EXEC_STATUS.PAUSED:
      return 'badge-warn';
    case EXEC_STATUS.BLOCKED:
      return 'badge-danger';
    case EXEC_STATUS.COMPLETED:
      return 'badge-green';
    case EXEC_STATUS.STOPPED:
    case EXEC_STATUS.IDLE:
    default:
      return 'badge-idle';
  }
}

function getPageBadgeInfo(page) {
  if (!page) {
    return { text: '未连接到 BOSS 页面', cls: 'badge-muted' };
  }
  switch (page.pageType) {
    case PAGE_TYPES.JOB_SEARCH:
      return page.loggedIn
        ? { text: '职位列表页 · 已登录', cls: 'badge-teal' }
        : { text: '职位列表页 · 未登录', cls: 'badge-warn' };
    case PAGE_TYPES.JOB_DETAIL:
      return page.loggedIn
        ? { text: '职位详情页 · 已登录', cls: 'badge-teal' }
        : { text: '职位详情页 · 未登录', cls: 'badge-warn' };
    case PAGE_TYPES.CHAT:
      return page.loggedIn
        ? { text: '聊天页 · 只读同步回复', cls: 'badge-blue' }
        : { text: '聊天页 · 未登录', cls: 'badge-warn' };
    case PAGE_TYPES.LOGIN:
      return { text: '登录页 · 请先登录', cls: 'badge-warn' };
    case PAGE_TYPES.UNSUPPORTED:
    default:
      return { text: '非支持页面', cls: 'badge-muted' };
  }
}

function renderTopHeader() {
  const snap = state.pageSnapshot;
  const pageInfo = getPageBadgeInfo(snap.page);
  els.badgePageStatus.textContent = pageInfo.text;
  els.badgePageStatus.className = `badge ${pageInfo.cls}`;
  els.badgePageStatus.title = snap.page?.reason || pageInfo.text;

  const onboardingReady = isOnboardingConfirmed();
  const masterOn = Boolean(state.execConfig.masterEnabled) && onboardingReady;
  els.badgeMasterStatus.textContent = masterOn ? '总开关：已开启' : '总开关：关闭';
  els.badgeMasterStatus.className = `badge ${masterOn ? 'badge-teal' : 'badge-muted'}`;

  const execStatus = snap.status || EXEC_STATUS.IDLE;
  const execLabel = snap.statusLabel || EXEC_STATUS_LABELS[execStatus] || execStatus;
  els.badgeExecStatus.textContent = execLabel;
  els.badgeExecStatus.className = `badge ${getExecBadgeClass(execStatus)}`;

  els.brandDot.classList.toggle('is-running', ACTIVE_STATUSES.has(execStatus));
  els.brandDot.classList.toggle('is-error', execStatus === EXEC_STATUS.BLOCKED);

  const today = state.stats?.today || {};
  const allTime = state.stats?.allTime || {};
  const greeted = Number(today.greetedCount || 0);
  const limit = Number(today.dailyLimit || state.execConfig.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT);
  const pct = limit > 0 ? clamp((greeted / limit) * 100, 0, 100, 0) : 0;

  els.topTodayProgress.textContent = `${greeted} / ${limit}`;
  els.topTodayBar.style.width = `${pct.toFixed(1)}%`;
  els.topResponseRate.textContent = `${Number(allTime.responseRate || 0).toFixed(1)}%`;
}

function renderBlockerBanner() {
  const activeBlocker = state.manualBlocker || state.pageSnapshot.blocker;
  if (!activeBlocker) {
    els.blockerBanner.hidden = true;
    return;
  }

  // 若用户手动收起了同一条时间戳的旧阻断，则不再重复弹出；新阻断会带新 timestamp 立即恢复展示
  if (
    !state.manualBlocker &&
    activeBlocker.timestamp &&
    state.dismissedBlockerTs === activeBlocker.timestamp
  ) {
    els.blockerBanner.hidden = true;
    return;
  }

  const isWarnOnly = activeBlocker.kind === 'config_conflict' || activeBlocker.kind === 'daily_limit';
  els.blockerBanner.hidden = false;
  els.blockerBanner.classList.toggle('is-warn', isWarnOnly);
  els.blockerTitle.textContent = activeBlocker.title || '执行已阻断暂停';
  els.blockerWhat.textContent = activeBlocker.what || activeBlocker.message || '检测到异常情况，已触发自动安全熔断。';
  els.blockerSentStatus.textContent = activeBlocker.sentStatus || '未向对方发送消息（请以台账为准）';
  els.blockerNextStep.textContent = activeBlocker.nextStep || '请在当前 BOSS 页面确认安全状态后再决定是否继续。';
}

function setManualBlocker({ kind = 'config_conflict', title, what, sentStatus, nextStep }) {
  state.manualBlocker = {
    kind,
    title,
    what,
    sentStatus,
    nextStep,
    timestamp: Date.now()
  };
  renderBlockerBanner();
}

function clearManualBlocker() {
  state.manualBlocker = null;
  renderBlockerBanner();
}

function isOnboardingConfirmed() {
  return Boolean(state.execConfig?.riskAcknowledged && state.execConfig?.bossGreetingConfirmed);
}

function renderOnboardingCard() {
  const confirmed = isOnboardingConfirmed();
  els.onboardingCard.hidden = confirmed;
  if (!confirmed) {
    els.chkRiskAck.checked = Boolean(state.execConfig?.riskAcknowledged);
    els.chkGreetingAck.checked = Boolean(state.execConfig?.bossGreetingConfirmed);
    els.btnConfirmOnboarding.disabled = !(els.chkRiskAck.checked && els.chkGreetingAck.checked);
  }
}

// ================== Tab 1: 执行与筛选 ==================

function renderExecControls() {
  const snap = state.pageSnapshot;
  const status = snap.status || EXEC_STATUS.IDLE;
  const isActive = ACTIVE_STATUSES.has(status);
  const isPaused = status === EXEC_STATUS.PAUSED || status === EXEC_STATUS.BLOCKED;
  const onboardingReady = isOnboardingConfirmed();
  const masterOn = Boolean(state.execConfig.masterEnabled) && onboardingReady;

  els.toggleMasterSwitch.checked = masterOn;
  if (!onboardingReady) {
    els.masterSwitchHint.textContent = '请先完成上方「首次使用必读」两项确认再解锁总开关';
  } else if (!state.profile.confirmed) {
    els.masterSwitchHint.textContent = '请前往「求职条件」填写并确认生效后再开始执行';
  } else if (masterOn) {
    els.masterSwitchHint.textContent = `已开启 · 随机间隔 ${Number(state.execConfig.minIntervalSec).toFixed(1)}~${Number(state.execConfig.maxIntervalSec).toFixed(1)}s`;
  } else {
    els.masterSwitchHint.textContent = '总开关已关闭（仅支持只读扫描，不会点击立即沟通）';
  }

  els.btnScanPage.disabled = isActive;
  els.btnStartExec.disabled = isActive || !masterOn;

  if (isPaused) {
    els.btnPauseResume.textContent = '恢复';
    els.btnPauseResume.disabled = !masterOn;
  } else {
    els.btnPauseResume.textContent = '暂停';
    els.btnPauseResume.disabled = !isActive;
  }

  els.btnStopExec.disabled = !(isActive || isPaused);

  // 实时冷却倒计时进度条（严格保留 1 位小数）
  const cd = snap.cooldown || {};
  if (cd.active || status === EXEC_STATUS.COOLDOWN) {
    const totalSec =
      Number(cd.totalSec) > 0
        ? Number(cd.totalSec)
        : Number(cd.totalMs || 0) / 1000;
    const remText = formatCountdownSec(cd.remainingMs);
    const totalText = `${totalSec.toFixed(1)}s`;
    const pct =
      typeof cd.progress === 'number' && Number.isFinite(cd.progress)
        ? clamp(cd.progress, 0, 100, 0)
        : cd.totalMs > 0
          ? clamp((1 - cd.remainingMs / cd.totalMs) * 100, 0, 100, 0)
          : 0;

    els.cooldownPanel.hidden = false;
    els.cooldownLabel.textContent = `下次沟通随机冷却：${remText} / ${totalText}`;
    els.cooldownBar.style.width = `${pct.toFixed(1)}%`;
  } else {
    els.cooldownPanel.hidden = true;
  }

  // 当前处理中的职位
  if (snap.currentJob && (isActive || status === EXEC_STATUS.SCANNING)) {
    const title = cleanText(snap.currentJob.title || '职位');
    const company = cleanText(snap.currentJob.company || '');
    els.currentJobHint.hidden = false;
    els.currentJobHint.textContent = `当前处理：${title}${company ? ` · ${company}` : ''}`;
  } else {
    els.currentJobHint.hidden = true;
  }

  // 5 格计数器
  const counts = snap.counts || {};
  els.cntScanned.textContent = String(counts.scanned ?? 0);
  els.cntEligible.textContent = String(counts.eligible ?? counts.ready ?? 0);
  els.cntSkipped.textContent = String(counts.skipped ?? 0);
  els.cntSent.textContent = String(counts.sent ?? 0);
  els.cntUnknown.textContent = String(counts.unknown ?? 0);
}

function getJobStatusBadgeClass(status) {
  switch (status) {
    case JOB_STATUS.READY:
      return 'badge-teal';
    case JOB_STATUS.SENT:
    case JOB_STATUS.INTERVIEW:
      return 'badge-green';
    case JOB_STATUS.REPLIED:
      return 'badge-blue';
    case JOB_STATUS.NEEDS_CONFIRM:
    case JOB_STATUS.CANDIDATE:
    case JOB_STATUS.UNKNOWN_RESULT:
      return 'badge-warn';
    case JOB_STATUS.FAILED:
    case JOB_STATUS.PARSE_FAILED:
      return 'badge-danger';
    default:
      return 'badge-muted';
  }
}

function getJobCardAccentClass(status) {
  if (status === JOB_STATUS.READY) return 'is-eligible';
  if (status === JOB_STATUS.SENT || status === JOB_STATUS.REPLIED || status === JOB_STATUS.INTERVIEW) {
    return 'is-sent';
  }
  if (status === JOB_STATUS.UNKNOWN_RESULT) return 'is-unknown';
  if (status === JOB_STATUS.FAILED || status === JOB_STATUS.PARSE_FAILED) return 'is-failed';
  return '';
}

function filterJobsForDisplay(jobs, filterVal) {
  if (!Array.isArray(jobs)) return [];
  if (!filterVal || filterVal === 'all') return jobs;
  if (filterVal === 'deduplicated') {
    return jobs.filter((j) => j?.dedup?.blocked || DEDUP_JOB_STATUSES.has(j?.status));
  }
  return jobs.filter((j) => j?.status === filterVal);
}

function renderJobResultsList() {
  const allJobs = Array.isArray(state.pageSnapshot.jobs) ? state.pageSnapshot.jobs : [];
  const filterVal = els.filterJobStatus.value;
  const filtered = filterJobsForDisplay(allJobs, filterVal);

  els.jobListCount.textContent = `${filtered.length}/${allJobs.length}`;

  if (filtered.length === 0) {
    const emptyMsg =
      allJobs.length === 0
        ? '打开 BOSS 直聘职位列表页后，点击「扫描当前页」查看 6 维可解释匹配结果。'
        : '当前筛选条件下无匹配职位，可切换状态筛选查看。';
    els.jobResultsList.innerHTML = `<div class="empty-state">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  const manualExcludedSet = new Set(state.rules?.exclude?.manualJobIds || []);

  const html = filtered
    .map((job) => {
      const status = job.status || JOB_STATUS.SKIPPED;
      const statusLabel = job.statusLabel || JOB_STATUS_LABELS[status] || status;
      const badgeCls = getJobStatusBadgeClass(status);
      const cardCls = getJobCardAccentClass(status);

      const metaParts = [job.company, job.city, job.experienceRaw, job.educationRaw]
        .map((v) => cleanText(v))
        .filter(Boolean);

      const dims = job.dimensions || {};
      const dimCells = Object.entries(DIMENSION_LABELS)
        .map(([k, label]) => {
          const d = dims[k];
          const val =
            d && d.configured === false
              ? '不限'
              : d && typeof d.rawScore === 'number'
                ? String(Math.round(d.rawScore))
                : '-';
          return `<div class="dim-cell"><span>${escapeHtml(label)}</span><strong>${escapeHtml(val)}</strong></div>`;
        })
        .join('');

      const matchedChips = (job.matchedKeywords || [])
        .slice(0, 10)
        .map((kw) => `<span class="chip">${escapeHtml(kw)}</span>`)
        .join('');

      const missingChips = (job.missingFields || [])
        .map((f) => `<span class="chip chip-missing">缺:${escapeHtml(MISSING_LABELS[f] || f)}</span>`)
        .join('');

      const reasons = Array.isArray(job.skipReasons) ? job.skipReasons.filter(Boolean) : [];
      const reasonCls =
        status === JOB_STATUS.EXCLUDED || status === JOB_STATUS.FAILED || status === JOB_STATUS.UNKNOWN_RESULT
          ? 'reason-list'
          : 'reason-list is-muted';
      const reasonsHtml =
        reasons.length > 0
          ? `<ul class="${reasonCls}">${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
          : '';

      const isAlreadyExcluded =
        status === JOB_STATUS.EXCLUDED || manualExcludedSet.has(job.jobKey);
      const cardIndexAttr = Number.isInteger(job.cardIndex) ? String(job.cardIndex) : '';

      return `
        <article class="job-card ${cardCls}">
          <div class="job-card-head">
            <div class="job-title-block">
              <span class="job-title">${escapeHtml(job.title || '未命名职位')}</span>
              ${job.salaryRaw ? `<span class="job-salary">${escapeHtml(job.salaryRaw)}</span>` : ''}
            </div>
            <span class="badge ${badgeCls}">${escapeHtml(statusLabel)}</span>
          </div>
          <div class="job-meta">${escapeHtml(metaParts.join(' · ') || '基础信息缺失')}</div>
          <div class="job-score-row">
            <span class="job-score-main">综合分 ${escapeHtml(String(job.totalScore ?? 0))} / 100</span>
            <span class="job-completeness">完整度 ${escapeHtml(String(job.completeness ?? 0))}%</span>
          </div>
          <div class="dim-grid">${dimCells}</div>
          ${matchedChips || missingChips ? `<div class="chip-row">${matchedChips}${missingChips}</div>` : ''}
          ${reasonsHtml}
          <div class="job-card-foot">
            <button type="button" class="btn btn-outline btn-xs" data-action="highlight" data-job-key="${escapeHtml(job.jobKey || '')}" data-card-index="${escapeHtml(cardIndexAttr)}">定位卡片</button>
            <button type="button" class="btn btn-outline-danger btn-xs" data-action="exclude" data-job-key="${escapeHtml(job.jobKey || '')}" ${isAlreadyExcluded ? 'disabled' : ''}>${isAlreadyExcluded ? '已排除' : '手工排除'}</button>
          </div>
        </article>
      `;
    })
    .join('');

  els.jobResultsList.innerHTML = html;
}

// ================== Tab 2: 求职条件 ==================

function renderProfileForm(profile, forceOverwrite = false) {
  const p = profile || DEFAULT_PROFILE;
  const confirmed = Boolean(p.confirmed);

  els.profileConfirmBadge.textContent = confirmed ? '已确认生效' : '待确认';
  els.profileConfirmBadge.className = `badge ${confirmed ? 'badge-green' : 'badge-warn'}`;

  const updatedText = p.updatedAt ? ` · 更新于 ${formatRelativeTime(p.updatedAt)}` : '';
  els.profileVersionText.textContent = confirmed
    ? `版本 v${p.version || 1}${updatedText}`
    : `版本 v${p.version || 0} · 需保存并确认后才可自动执行`;

  if (state.profileDirty && !forceOverwrite) return;

  els.pfPositions.value = (p.targetPositions || []).join(', ');
  els.pfCities.value = (p.targetCities || []).join(', ');
  els.pfAllowRemote.checked = Boolean(p.allowRemote);
  els.pfMinSalary.value = p.minSalaryK > 0 ? String(p.minSalaryK) : '';
  els.pfMaxSalary.value = p.maxSalaryK > 0 ? String(p.maxSalaryK) : '';
  els.pfSkills.value = (p.skills || []).join(', ');
  els.pfExperience.value =
    p.experienceYears !== null && p.experienceYears !== undefined && p.experienceYears !== ''
      ? String(p.experienceYears)
      : '';
  els.pfEducation.value = p.education || 'unlimited';
  els.pfNote.value = p.notes || '';
  setProfileDirty(false);
}

function setProfileDirty(dirty) {
  state.profileDirty = Boolean(dirty);
  els.profileDirtyHint.hidden = !state.profileDirty;
  if (state.profileDirty) {
    els.profileConfirmBadge.textContent = '有未保存修改';
    els.profileConfirmBadge.className = 'badge badge-warn';
  }
}

function showProfileFeedback(text, isOk = true) {
  if (!text) {
    els.profileFeedback.hidden = true;
    els.profileFeedback.textContent = '';
    return;
  }
  els.profileFeedback.hidden = false;
  els.profileFeedback.textContent = text;
  els.profileFeedback.className = `inline-feedback ${isOk ? 'is-ok' : 'is-error'}`;
}

async function handleSaveProfile(event) {
  event.preventDefault();
  showProfileFeedback('');

  const targetPositions = parseKeywordList(els.pfPositions.value);
  if (targetPositions.length === 0) {
    showProfileFeedback('请至少填写 1 个目标岗位关键词（例如：AI算法工程师）', false);
    els.pfPositions.focus();
    return;
  }

  const minSalaryK = clamp(Number(els.pfMinSalary.value || 0), 0, 500, 0);
  const maxSalaryK = clamp(Number(els.pfMaxSalary.value || 0), 0, 500, 0);
  if (minSalaryK > 0 && maxSalaryK > 0 && maxSalaryK < minSalaryK) {
    showProfileFeedback(`期望最高月薪（${maxSalaryK}K）不能低于最低月薪（${minSalaryK}K）`, false);
    return;
  }

  const payload = {
    targetPositions,
    targetCities: parseKeywordList(els.pfCities.value),
    allowRemote: els.pfAllowRemote.checked,
    minSalaryK,
    maxSalaryK,
    skills: parseKeywordList(els.pfSkills.value),
    experienceYears:
      els.pfExperience.value.trim() === ''
        ? null
        : clamp(Number(els.pfExperience.value), 0, 50, 0),
    education: els.pfEducation.value || 'unlimited',
    notes: cleanText(els.pfNote.value).slice(0, 500),
    confirmed: true
  };

  // 保存前先与当前规则做冲突校验
  const check = validateRulesConflict(payload, state.rules);
  if (!check.valid) {
    showProfileFeedback(check.errors.join('；'), false);
    return;
  }

  els.btnSaveProfile.disabled = true;
  try {
    const res = await sendToBackground(MSG.SAVE_PROFILE, payload);
    if (!res.ok) {
      showProfileFeedback(res.error || '保存求职条件失败', false);
      return;
    }

    state.profile = res.data?.profile || { ...state.profile, ...payload };
    renderProfileForm(state.profile, true);
    renderExecControls();
    clearManualBlocker();

    const warn = res.data?.warnings?.[0];
    showProfileFeedback(
      warn
        ? `求职条件已确认生效（v${state.profile.version}，提示：${warn}）`
        : `求职条件已保存并确认生效（版本 v${state.profile.version}）`,
      true
    );
    showToast('求职条件已保存并确认生效', 'ok');
  } finally {
    els.btnSaveProfile.disabled = false;
  }
}

// ================== Tab 3: 台账与回复率 + DPR 高清 Canvas 趋势图 ==================

function renderStatsCards() {
  const stats = state.stats || {};
  const today = stats.today || {};
  const allTime = stats.allTime || {};

  const todayGreeted = Number(today.greetedCount || 0);
  const dailyLimit = Number(today.dailyLimit || state.execConfig.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT);
  const remaining = Number(today.remainingQuota ?? Math.max(0, dailyLimit - todayGreeted));

  els.statTodayGreeted.textContent = String(todayGreeted);
  els.statTodayRemaining.textContent = `剩余额度 ${remaining} / ${dailyLimit}`;

  els.statAllGreeted.textContent = String(Number(allTime.totalGreeted || 0));
  els.statAllAnomalies.textContent = `未知 ${Number(allTime.unknownCount || 0)} · 失败 ${Number(allTime.failedCount || 0)}`;

  els.statResponseRate.textContent = `${Number(allTime.responseRate || 0).toFixed(1)}%`;
  els.statReplySub.textContent = `累计回复 ${Number(allTime.repliedCount || 0)} · 今日 +${Number(today.repliedCount || 0)}`;

  els.statInterviewRate.textContent = `${Number(allTime.interviewRate || 0).toFixed(1)}%`;
  els.statInterviewSub.textContent = `约面试 ${Number(allTime.interviewCount || 0)} · 不合适 ${Number(allTime.rejectedCount || 0)}`;

  drawTrendChart(stats.trend7Days || []);
}

function buildUniqueIntegerTicks(maxVal) {
  if (maxVal <= 1) return [0, 1];
  if (maxVal <= 4) {
    const out = [];
    for (let i = 0; i <= maxVal; i++) out.push(i);
    return out;
  }
  const step = Math.ceil(maxVal / 4);
  const ticks = [0];
  for (let v = step; v < maxVal; v += step) {
    ticks.push(v);
  }
  const top = Math.ceil(maxVal / step) * step;
  if (ticks[ticks.length - 1] !== top) {
    ticks.push(top);
  }
  return [...new Set(ticks)];
}

function drawRoundedTopRect(ctx, x, y, w, h, radius) {
  if (h <= 0 || w <= 0) return;
  const r = Math.min(radius, w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

function drawTrendChart(trend7Days = []) {
  const canvas = els.trendCanvas;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const wrap = canvas.parentElement;
  const rect = wrap ? wrap.getBoundingClientRect() : canvas.getBoundingClientRect();
  const cssW = Math.floor(rect.width);
  const cssH = Math.floor(rect.height);

  // 当前 Tab 隐藏导致宽度为 0 时等待切回 Tab 时重绘
  if (cssW <= 0 || cssH <= 0) return;

  const dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const items = Array.isArray(trend7Days) ? trend7Days : [];
  const maxVal = items.reduce((m, it) => Math.max(m, Number(it.greeted || 0), Number(it.replied || 0)), 0);

  if (items.length === 0 || maxVal <= 0) {
    els.trendEmpty.hidden = false;
    return;
  }
  els.trendEmpty.hidden = true;

  const padTop = 18;
  const padRight = 10;
  const padBottom = 26;
  const padLeft = 30;
  const plotW = Math.max(20, cssW - padLeft - padRight);
  const plotH = Math.max(20, cssH - padTop - padBottom);

  const ticks = buildUniqueIntegerTicks(maxVal);
  const yMax = ticks[ticks.length - 1] || 1;

  // 水平网格线与唯一 Y 轴整数刻度
  ctx.font = '10px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const tick of ticks) {
    const y = padTop + plotH - (tick / yMax) * plotH;
    ctx.strokeStyle = tick === 0 ? '#cbd5e1' : '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(y) + 0.5);
    ctx.lineTo(cssW - padRight, Math.round(y) + 0.5);
    ctx.stroke();

    ctx.fillStyle = '#64748b';
    ctx.fillText(String(tick), padLeft - 6, y);
  }

  // 7 组并列柱状图（沟通数 + 回复数）
  const groupW = plotW / items.length;
  const barGap = 3;
  const barW = Math.max(5, Math.min(14, Math.floor((groupW - 10) / 2)));

  items.forEach((item, idx) => {
    const centerX = padLeft + groupW * idx + groupW / 2;
    const greeted = Number(item.greeted || 0);
    const replied = Number(item.replied || 0);

    const gH = (greeted / yMax) * plotH;
    const rH = (replied / yMax) * plotH;
    const gX = centerX - barW - barGap / 2;
    const rX = centerX + barGap / 2;
    const gY = padTop + plotH - gH;
    const rY = padTop + plotH - rH;

    // 沟通柱（青绿 #00bebd）
    if (greeted > 0) {
      ctx.fillStyle = '#00bebd';
      drawRoundedTopRect(ctx, gX, gY, barW, gH, 3);
      ctx.fillStyle = '#0e7490';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(greeted), gX + barW / 2, gY - 2);
    }

    // 回复柱（深青 #0e7490）
    if (replied > 0) {
      ctx.fillStyle = '#0e7490';
      drawRoundedTopRect(ctx, rX, rY, barW, rH, 3);
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(replied), rX + barW / 2, rY - 2);
    }

    // X 轴日期标签
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(String(item.label || item.date?.slice(5) || ''), centerX, padTop + plotH + 7);
  });
}

function getRecordItemClass(status) {
  if (status === JOB_STATUS.UNKNOWN_RESULT) return 'is-unknown';
  if (status === JOB_STATUS.FAILED) return 'is-failed';
  return '';
}

function buildRecordStatusOptions(currentStatus) {
  const editable = [
    { value: JOB_STATUS.SENT, label: '已发送' },
    { value: JOB_STATUS.REPLIED, label: '已回复' },
    { value: JOB_STATUS.INTERVIEW, label: '约面试' },
    { value: JOB_STATUS.REJECTED, label: '不合适' }
  ];
  const exists = editable.some((o) => o.value === currentStatus);
  const list = exists
    ? editable
    : [
        {
          value: currentStatus,
          label: `${JOB_STATUS_LABELS[currentStatus] || currentStatus}（当前）`
        },
        ...editable
      ];

  return list
    .map(
      (opt) =>
        `<option value="${escapeHtml(opt.value)}" ${opt.value === currentStatus ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
    )
    .join('');
}

function renderRecordsList() {
  const list = state.records;
  els.recordsCount.textContent = String(list.length);

  if (list.length === 0) {
    els.recordsList.innerHTML = '<div class="empty-state">当前筛选条件下暂无已沟通记录。</div>';
    return;
  }

  const html = list
    .map((rec) => {
      const status = rec.status || JOB_STATUS.SENT;
      const statusLabel = JOB_STATUS_LABELS[status] || status;
      const badgeCls = getJobStatusBadgeClass(status);
      const itemCls = getRecordItemClass(status);

      const subParts = [rec.company, rec.city, rec.salaryRaw]
        .map((v) => cleanText(v))
        .filter(Boolean);
      if (typeof rec.score === 'number') {
        subParts.push(`匹配 ${rec.score}分`);
      }

      const ts = rec.updatedAt || rec.sentAt || rec.createdAt;
      const timeLabel = ts ? formatLocalDateTime(ts) : '';
      const showReason =
        Boolean(rec.reason) &&
        (status === JOB_STATUS.UNKNOWN_RESULT || status === JOB_STATUS.FAILED);

      return `
        <article class="record-item ${itemCls}">
          <div class="record-top">
            <div class="record-main">
              <div class="record-title">${escapeHtml(rec.title || '未命名职位')}</div>
              <div class="record-sub">${escapeHtml(subParts.join(' · ') || '无附加信息')}</div>
            </div>
            <span class="badge ${badgeCls}">${escapeHtml(statusLabel)}</span>
          </div>
          ${showReason ? `<div class="record-reason">${escapeHtml(rec.reason)}</div>` : ''}
          <div class="record-bottom">
            <span class="record-time">${escapeHtml(timeLabel)}</span>
            <select class="record-status-select" data-job-key="${escapeHtml(rec.jobKey || '')}" aria-label="更新沟通状态">
              ${buildRecordStatusOptions(status)}
            </select>
          </div>
        </article>
      `;
    })
    .join('');

  els.recordsList.innerHTML = html;
}

async function loadRecords() {
  const status = els.filterRecordStatus.value;
  const search = cleanText(els.searchRecords.value);
  const res = await sendToBackground(MSG.GET_RECORDS, { status, search });
  if (!res.ok) {
    showToast(res.error || '加载沟通台账失败', 'error');
    return;
  }
  state.records = Array.isArray(res.data?.records) ? res.data.records : [];
  renderRecordsList();
}

async function handleRecordStatusChange(selectEl) {
  const jobKey = selectEl.dataset.jobKey;
  const nextStatus = selectEl.value;
  if (!jobKey || !nextStatus) return;

  selectEl.disabled = true;
  try {
    const res = await sendToBackground(MSG.UPDATE_RECORD_STATUS, {
      jobKey,
      status: nextStatus
    });
    if (!res.ok) {
      showToast(res.error || '更新记录状态失败', 'error');
      await loadRecords();
      return;
    }
    if (res.data?.stats) {
      state.stats = res.data.stats;
      renderTopHeader();
      renderStatsCards();
    }
    await loadRecords();
    showToast(`已更新状态为「${JOB_STATUS_LABELS[nextStatus] || nextStatus}」`, 'ok');
  } finally {
    selectEl.disabled = false;
  }
}

// ================== Tab 4: 运行日志 ==================

function renderLogsList() {
  const list = state.logs;
  els.logsCount.textContent = String(list.length);

  if (list.length === 0) {
    els.logsList.innerHTML = '<div class="empty-state">暂无运行日志。</div>';
    return;
  }

  const html = list
    .map((log) => {
      const level = String(log.level || 'info').toLowerCase();
      const levelCls =
        level === 'error' ? 'level-error' : level === 'warn' ? 'level-warn' : 'level-info';
      const timeStr = log.timestamp ? formatLocalDateTime(log.timestamp) : '';
      const shortSess = log.sessionId ? ` · 会话:${String(log.sessionId).slice(-6)}` : '';
      const jobInfo = [log.title, log.company].filter(Boolean).join(' @ ');
      const extraMeta = [
        jobInfo,
        typeof log.score === 'number' ? `${log.score}分` : '',
        log.status ? JOB_STATUS_LABELS[log.status] || log.status : ''
      ]
        .filter(Boolean)
        .join(' | ');

      let detailHtml = '';
      if (log.detail !== null && log.detail !== undefined) {
        try {
          const pretty =
            typeof log.detail === 'string' ? log.detail : JSON.stringify(log.detail, null, 2);
          if (pretty && pretty !== '{}' && pretty !== 'null') {
            detailHtml = `
              <details class="log-detail">
                <summary>诊断详情</summary>
                <pre class="log-detail-pre">${escapeHtml(pretty)}</pre>
              </details>
            `;
          }
        } catch {
          // 忽略不可序列化对象
        }
      }

      return `
        <article class="log-item ${levelCls}">
          <div class="log-head">
            <span>${escapeHtml(timeStr)}${escapeHtml(shortSess)}</span>
            <span>${escapeHtml(level.toUpperCase())}</span>
          </div>
          <div class="log-event">${escapeHtml(log.event || 'event')}${extraMeta ? ` · ${escapeHtml(extraMeta)}` : ''}</div>
          ${log.reason ? `<div class="log-msg">${escapeHtml(log.reason)}</div>` : ''}
          ${detailHtml}
        </article>
      `;
    })
    .join('');

  els.logsList.innerHTML = html;
}

async function loadLogs() {
  const level = els.filterLogLevel.value;
  const res = await sendToBackground(MSG.GET_LOGS, { level, limit: 200 });
  if (!res.ok) {
    showToast(res.error || '加载运行日志失败', 'error');
    return;
  }
  state.logs = Array.isArray(res.data?.logs) ? res.data.logs : [];
  renderLogsList();
}

async function handleExportLogs() {
  const res = await sendToBackground(MSG.GET_LOGS, { level: 'all' });
  if (!res.ok) {
    showToast(res.error || '导出日志失败', 'error');
    return;
  }
  const payload = {
    exportedAt: Date.now(),
    total: res.data?.total || 0,
    logs: res.data?.logs || []
  };
  try {
    const out = await downloadJsonFile({
      data: payload,
      subfolder: 'boss-job-assistant-logs',
      filenamePrefix: 'boss-job-assistant-logs'
    });
    showToast(
      out.usedDownloadsApi
        ? `日志已导出至 下载/${out.filename}`
        : `运行日志已导出：${out.baseName}`,
      'ok'
    );
  } catch (err) {
    showToast(err?.message || '导出日志失败', 'error');
  }
}

async function handleClearLogsOnly() {
  const res = await sendToBackground(MSG.CLEAR_LOGS);
  if (!res.ok) {
    showToast(res.error || '清空运行日志失败', 'error');
    return;
  }
  state.logs = [];
  renderLogsList();
  showToast('运行日志已清空（已沟通去重台账不受影响）', 'ok');
}

// ================== 状态同步与内容脚本交互 ==================

function applyExecSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  if (typeof snapshot.updatedAt === 'number' && snapshot.updatedAt > 0) {
    const sig = `${snapshot.updatedAt}|${snapshot.status || ''}|${snapshot.cooldown?.remainingMs ?? ''}|${snapshot.counts?.scanned ?? ''}|${snapshot.counts?.sent ?? ''}`;
    if (sig === state.lastSnapshotSignature) {
      return;
    }
    state.lastSnapshotSignature = sig;
  }

  const prevTodayGreeted = state.stats?.today?.greetedCount;
  const prevAllReplied = state.stats?.allTime?.repliedCount;

  state.pageSnapshot = {
    ...state.pageSnapshot,
    ...snapshot,
    counts: {
      ...state.pageSnapshot.counts,
      ...(snapshot.counts || {})
    },
    cooldown: {
      ...state.pageSnapshot.cooldown,
      ...(snapshot.cooldown || {})
    }
  };
  if (snapshot.stats) {
    state.stats = snapshot.stats;
  }

  renderTopHeader();
  renderBlockerBanner();
  renderExecControls();
  renderJobResultsList();
  renderStatsCards();

  if (
    state.activeTab === 'records' &&
    snapshot.stats &&
    (snapshot.stats.today?.greetedCount !== prevTodayGreeted ||
      snapshot.stats.allTime?.repliedCount !== prevAllReplied)
  ) {
    loadRecords();
  }
}

async function refreshStats() {
  const res = await sendToBackground(MSG.GET_STATS);
  if (!res.ok || !res.data) return;
  state.stats = res.data;
  renderTopHeader();
  renderStatsCards();
}

async function refreshBackgroundState() {
  const res = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
  if (!res.ok || !res.data) {
    showToast(res.error || '无法连接扩展后台服务', 'error');
    return;
  }
  const d = res.data;
  state.profile = d.profile || { ...DEFAULT_PROFILE };
  state.rules = d.rules || state.rules;
  state.execConfig = d.execConfig || { ...DEFAULT_EXEC_CONFIG };
  state.onboarding = d.onboarding || { completed: false, completedAt: null };
  state.stats = d.stats || state.stats;

  renderOnboardingCard();
  renderTopHeader();
  renderExecControls();
  renderProfileForm(state.profile, false);
  renderStatsCards();
  renderJobResultsList();
}

async function refreshActiveTabStatus() {
  const tabId = await queryCurrentActiveTabId();
  state.activeTabId = tabId;
  reportActiveTabToLifecyclePort(tabId);

  if (typeof tabId !== 'number') {
    state.pageSnapshot.page = {
      pageType: PAGE_TYPES.UNSUPPORTED,
      loggedIn: false,
      supported: false,
      canAutoExec: false,
      reason: '未检测到活动标签页'
    };
    renderTopHeader();
    return;
  }

  const res = await sendToTab(tabId, MSG.CMD_GET_PAGE_STATUS);
  if (res.ok && res.data) {
    applyExecSnapshot(res.data);
  } else {
    state.lastSnapshotSignature = '';
    state.pageSnapshot = {
      ...state.pageSnapshot,
      status: EXEC_STATUS.IDLE,
      statusLabel: EXEC_STATUS_LABELS[EXEC_STATUS.IDLE],
      page: {
        pageType: PAGE_TYPES.UNSUPPORTED,
        loggedIn: false,
        supported: false,
        canAutoExec: false,
        reason: res.error || '当前页面非 BOSS 直聘支持页'
      },
      currentJob: null,
      blocker: null,
      counts: { scanned: 0, eligible: 0, skipped: 0, sent: 0, unknown: 0 },
      jobs: [],
      cooldown: { active: false, totalSec: 0, totalMs: 0, remainingMs: 0, remainingText: '0.0s', progress: 0 }
    };
    renderTopHeader();
    renderBlockerBanner();
    renderExecControls();
    renderJobResultsList();
  }
}

async function sendCommandToActiveTab(type, payload = {}) {
  const tabId = await queryCurrentActiveTabId();
  state.activeTabId = tabId;
  reportActiveTabToLifecyclePort(tabId);
  if (typeof tabId !== 'number') {
    return { ok: false, error: '未检测到当前活动标签页' };
  }
  return await sendToTab(tabId, type, payload);
}

// ================== 核心用户操作处理 ==================

async function handleConfirmOnboarding() {
  if (!els.chkRiskAck.checked || !els.chkGreetingAck.checked) {
    showToast('请先勾选两项安全与默认招呼语确认', 'warn');
    return;
  }
  els.btnConfirmOnboarding.disabled = true;
  try {
    const res = await sendToBackground(MSG.UPDATE_ONBOARDING, {
      riskAcknowledged: true,
      bossGreetingConfirmed: true,
      completed: true
    });
    if (!res.ok) {
      showToast(res.error || '保存确认状态失败', 'error');
      return;
    }
    state.onboarding = res.data?.onboarding || { completed: true, completedAt: Date.now() };
    state.execConfig = res.data?.execConfig || {
      ...state.execConfig,
      riskAcknowledged: true,
      bossGreetingConfirmed: true
    };
    renderOnboardingCard();
    renderTopHeader();
    renderExecControls();
    showToast('已完成首次风险与默认招呼语确认，现可开启自动总开关', 'ok');
  } finally {
    els.btnConfirmOnboarding.disabled = !(els.chkRiskAck.checked && els.chkGreetingAck.checked);
  }
}

async function handleMasterSwitchToggle() {
  if (state.savingMaster) return;
  const desired = els.toggleMasterSwitch.checked;
  const prev = Boolean(state.execConfig.masterEnabled);

  if (desired && !isOnboardingConfirmed()) {
    els.toggleMasterSwitch.checked = false;
    els.onboardingCard.hidden = false;
    showToast('请先勾选并完成上方「风险告知与默认招呼语确认」', 'warn');
    return;
  }

  state.savingMaster = true;
  els.toggleMasterSwitch.disabled = true;
  try {
    const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, { masterEnabled: desired });
    if (!res.ok) {
      els.toggleMasterSwitch.checked = prev;
      showToast(res.error || '切换总开关失败', 'error');
      return;
    }
    state.execConfig = res.data?.execConfig || { ...state.execConfig, masterEnabled: desired };
    if (res.data?.stats) state.stats = res.data.stats;
    renderTopHeader();
    renderExecControls();
    showToast(desired ? '已开启自动打招呼总开关' : '已关闭自动打招呼总开关', 'ok');
  } finally {
    state.savingMaster = false;
    els.toggleMasterSwitch.disabled = false;
  }
}

async function handleScanPage() {
  clearManualBlocker();
  els.btnScanPage.disabled = true;
  try {
    const res = await sendCommandToActiveTab(MSG.CMD_SCAN_PAGE);
    if (!res.ok) {
      showToast(res.error || '扫描当前页失败', 'error');
      return;
    }
    if (res.data) {
      applyExecSnapshot(res.data);
    }
    showToast(`扫描完成：共发现 ${state.pageSnapshot.counts?.scanned || 0} 个职位`, 'ok');
  } finally {
    renderExecControls();
  }
}

async function executeStartNow() {
  els.startConfirmBox.hidden = true;
  clearManualBlocker();

  // 启动前本地预检规则冲突与求职条件确认状态，直接给出清晰持续阻断横幅
  if (!state.profile.confirmed) {
    setManualBlocker({
      kind: 'config_conflict',
      title: '无法启动：求职条件尚未确认',
      what: '您尚未在「求职条件」中保存并确认当前求职偏好。',
      sentStatus: '未向任何岗位发送消息',
      nextStep: '请切换到「求职条件」标签页填写目标岗位并点击「保存并确认生效」。'
    });
    return;
  }

  const check = validateRulesConflict(state.profile, state.rules);
  if (!check.valid) {
    setManualBlocker({
      kind: 'config_conflict',
      title: '无法启动：匹配规则存在冲突',
      what: check.errors.join('；'),
      sentStatus: '未向任何岗位发送消息',
      nextStep: '请点击右上角「规则设置」修正冲突项后重试。'
    });
    return;
  }

  const res = await sendCommandToActiveTab(MSG.CMD_START_EXEC);
  if (!res.ok) {
    setManualBlocker({
      kind: 'start_rejected',
      title: '自动执行未启动',
      what: res.error || '当前页面不满足自动执行条件',
      sentStatus: '未向任何岗位发送消息',
      nextStep: '请确认已打开已登录的 BOSS 直聘职位列表页，并开启自动总开关后重试。'
    });
    return;
  }
  if (res.data) {
    applyExecSnapshot(res.data);
  }
  showToast('已开始受监督自动执行', 'ok');
}

function handleStartClick() {
  if (!isOnboardingConfirmed() || !state.execConfig.masterEnabled) {
    showToast('请先完成风险确认并开启自动总开关', 'warn');
    return;
  }
  if (state.execConfig.confirmBeforeStart) {
    const today = state.stats?.today || {};
    const greeted = Number(today.greetedCount || 0);
    const limit = Number(today.dailyLimit || state.execConfig.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT);
    const sessionLimitText =
      Number.isInteger(state.execConfig.sessionLimit) && state.execConfig.sessionLimit > 0
        ? `，单次上限 ${state.execConfig.sessionLimit} 次`
        : '';
    els.startConfirmText.textContent = `确认启动受监督自动打招呼？今日已沟通 ${greeted}/${limit}${sessionLimitText}，随机冷却 ${Number(state.execConfig.minIntervalSec).toFixed(1)}~${Number(state.execConfig.maxIntervalSec).toFixed(1)}s。执行期间请保持页面可见与侧边栏开启。`;
    els.startConfirmBox.hidden = false;
    return;
  }
  executeStartNow();
}

async function handlePauseOrResume() {
  const status = state.pageSnapshot.status;
  const isPaused = status === EXEC_STATUS.PAUSED || status === EXEC_STATUS.BLOCKED;
  const cmd = isPaused ? MSG.CMD_RESUME_EXEC : MSG.CMD_PAUSE_EXEC;

  if (isPaused) {
    clearManualBlocker();
  }
  const res = await sendCommandToActiveTab(cmd);
  if (!res.ok) {
    showToast(res.error || (isPaused ? '恢复执行失败' : '暂停执行失败'), 'error');
    return;
  }
  if (res.data) applyExecSnapshot(res.data);
  showToast(isPaused ? '已重新校验并恢复执行' : '已暂停自动执行', 'info');
}

async function handleStopExec() {
  els.startConfirmBox.hidden = true;
  const res = await sendCommandToActiveTab(MSG.CMD_STOP_EXEC);
  if (!res.ok) {
    showToast(res.error || '停止执行失败', 'error');
    return;
  }
  if (res.data) applyExecSnapshot(res.data);
  showToast('已停止本次自动执行', 'info');
}

async function handleEmergencyStop() {
  els.startConfirmBox.hidden = true;
  const res = await sendToBackground(MSG.CMD_EMERGENCY_STOP, {
    reason: '用户在侧边栏点击紧急停止'
  });
  if (!res.ok) {
    showToast(res.error || '紧急停止请求失败', 'error');
    return;
  }
  if (res.data?.execConfig) {
    state.execConfig = res.data.execConfig;
  }
  await refreshActiveTabStatus();
  renderTopHeader();
  renderExecControls();
  showToast('已执行紧急停止：关闭总开关并中止全部活动任务', 'warn');
}

async function handleJobCardAction(event) {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const jobKey = btn.dataset.jobKey || '';
  const cardIndexRaw = btn.dataset.cardIndex;
  const cardIndex = cardIndexRaw !== '' && cardIndexRaw !== undefined ? Number(cardIndexRaw) : undefined;

  if (action === 'highlight') {
    const res = await sendCommandToActiveTab(MSG.CMD_HIGHLIGHT_JOB, { jobKey, cardIndex });
    if (!res.ok) {
      showToast(res.error || '无法在当前页面定位该职位卡片', 'error');
    } else {
      showToast('已在页面滚动定位并高亮该职位卡片', 'ok');
    }
    return;
  }

  if (action === 'exclude' && jobKey) {
    btn.disabled = true;
    const prevIds = Array.isArray(state.rules?.exclude?.manualJobIds)
      ? state.rules.exclude.manualJobIds
      : [];
    const nextIds = [...new Set([...prevIds, jobKey])];
    const nextRules = {
      ...state.rules,
      exclude: {
        ...state.rules.exclude,
        manualJobIds: nextIds
      }
    };

    const saveRes = await sendToBackground(MSG.SAVE_RULES, nextRules);
    if (!saveRes.ok) {
      btn.disabled = false;
      showToast(saveRes.error || '手工排除失败', 'error');
      return;
    }
    state.rules = saveRes.data?.rules || nextRules;

    // 同步重新扫描当前页，使排除状态立即体现在列表与角标中
    const scanRes = await sendCommandToActiveTab(MSG.CMD_SCAN_PAGE);
    if (scanRes.ok && scanRes.data) {
      applyExecSnapshot(scanRes.data);
    } else {
      renderJobResultsList();
    }
    showToast('已将该职位加入手工排除名单', 'ok');
  }
}

// ================== Tab 切换与事件绑定 ==================

function switchTab(tabName) {
  if (!els.tabPanels[tabName]) return;
  state.activeTab = tabName;

  for (const btn of els.tabBtns) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const [name, panel] of Object.entries(els.tabPanels)) {
    panel.classList.toggle('is-active', name === tabName);
  }

  if (tabName === 'records') {
    Promise.all([refreshStats(), loadRecords()]).then(() => {
      requestAnimationFrame(() => {
        drawTrendChart(state.stats?.trend7Days || []);
      });
    });
  } else if (tabName === 'logs') {
    loadLogs();
  }
}

const debouncedLoadRecords = debounce(() => {
  loadRecords();
}, 240);

function bindEvents() {
  // 顶部操作
  els.btnOpenGuide?.addEventListener('click', () => {
    if (els.guideModal) els.guideModal.hidden = false;
  });
  const closeGuideModal = () => {
    if (els.guideModal) els.guideModal.hidden = true;
  };
  els.btnCloseGuide?.addEventListener('click', closeGuideModal);
  els.btnGuideOk?.addEventListener('click', closeGuideModal);
  els.btnGuideGotoOptions?.addEventListener('click', () => {
    closeGuideModal();
    chrome.runtime?.openOptionsPage?.();
  });
  els.guideModal?.addEventListener('click', (event) => {
    if (event.target === els.guideModal) closeGuideModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.guideModal && !els.guideModal.hidden) {
      closeGuideModal();
    }
  });
  els.btnOpenOptions.addEventListener('click', () => {
    chrome.runtime?.openOptionsPage?.();
  });
  els.btnRefreshAll.addEventListener('click', async () => {
    await Promise.all([refreshBackgroundState(), refreshActiveTabStatus()]);
    if (state.activeTab === 'records') await loadRecords();
    if (state.activeTab === 'logs') await loadLogs();
    showToast('状态已刷新', 'info');
  });

  // 阻断横幅手工收起
  els.btnDismissBlocker.addEventListener('click', () => {
    if (state.manualBlocker) {
      clearManualBlocker();
    } else if (state.pageSnapshot.blocker) {
      state.dismissedBlockerTs = state.pageSnapshot.blocker.timestamp || Date.now();
      renderBlockerBanner();
    }
  });

  // 首次风险与默认招呼语确认
  const syncOnboardingBtn = () => {
    els.btnConfirmOnboarding.disabled = !(els.chkRiskAck.checked && els.chkGreetingAck.checked);
  };
  els.chkRiskAck.addEventListener('change', syncOnboardingBtn);
  els.chkGreetingAck.addEventListener('change', syncOnboardingBtn);
  els.btnConfirmOnboarding.addEventListener('click', handleConfirmOnboarding);

  // Tab 切换
  for (const btn of els.tabBtns) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  // Tab 1 执行控制
  els.toggleMasterSwitch.addEventListener('change', handleMasterSwitchToggle);
  els.btnScanPage.addEventListener('click', handleScanPage);
  els.btnStartExec.addEventListener('click', handleStartClick);
  els.btnCancelStart.addEventListener('click', () => {
    els.startConfirmBox.hidden = true;
  });
  els.btnConfirmStart.addEventListener('click', executeStartNow);
  els.btnPauseResume.addEventListener('click', handlePauseOrResume);
  els.btnStopExec.addEventListener('click', handleStopExec);
  els.btnEmergencyStop.addEventListener('click', handleEmergencyStop);
  els.filterJobStatus.addEventListener('change', renderJobResultsList);
  els.jobResultsList.addEventListener('click', handleJobCardAction);

  // Tab 2 求职条件表单
  els.formProfile.addEventListener('submit', handleSaveProfile);
  const profileInputs = [
    els.pfPositions,
    els.pfCities,
    els.pfAllowRemote,
    els.pfMinSalary,
    els.pfMaxSalary,
    els.pfSkills,
    els.pfExperience,
    els.pfEducation,
    els.pfNote
  ];
  for (const input of profileInputs) {
    input.addEventListener('input', () => setProfileDirty(true));
    input.addEventListener('change', () => setProfileDirty(true));
  }

  // Tab 3 台账与回复率
  els.btnRefreshRecords.addEventListener('click', async () => {
    await Promise.all([refreshStats(), loadRecords()]);
    showToast('台账与回复率统计已刷新', 'info');
  });
  els.filterRecordStatus.addEventListener('change', loadRecords);
  els.searchRecords.addEventListener('input', debouncedLoadRecords);
  els.recordsList.addEventListener('change', (event) => {
    const sel = event.target.closest('.record-status-select');
    if (sel) handleRecordStatusChange(sel);
  });

  // Tab 4 运行日志
  els.filterLogLevel.addEventListener('change', loadLogs);
  els.btnRefreshLogs.addEventListener('click', loadLogs);
  els.btnExportLogs.addEventListener('click', handleExportLogs);
  els.btnClearLogs.addEventListener('click', handleClearLogsOnly);

  // 窗口缩放时重绘高清趋势图
  window.addEventListener(
    'resize',
    debounce(() => {
      if (state.activeTab === 'records') {
        drawTrendChart(state.stats?.trend7Days || []);
      }
    }, 150)
  );

  // 监听来自后台 / Content Script 的推送事件
  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_EXEC_UPDATE && message.payload) {
        applyExecSnapshot(message.payload);
      } else if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        refreshBackgroundState();
      }
    });
  }

  // 监听激活标签页切换与更新，自动上报生命周期端口并刷新页面支持状态
  if (chrome.tabs?.onActivated?.addListener) {
    chrome.tabs.onActivated.addListener((activeInfo) => {
      if (typeof activeInfo?.tabId === 'number') {
        state.activeTabId = activeInfo.tabId;
        reportActiveTabToLifecyclePort(activeInfo.tabId);
        refreshActiveTabStatus();
      }
    });
  }
  if (chrome.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (tabId === state.activeTabId && changeInfo.status === 'complete') {
        refreshActiveTabStatus();
      }
    });
  }
}

function attachUiErrorLogger() {
  let lastLoggedAt = 0;
  const report = (eventName, err) => {
    const now = Date.now();
    if (now - lastLoggedAt < 2000) return;
    lastLoggedAt = now;
    sendToBackground(MSG.APPEND_LOG, {
      level: 'error',
      event: eventName,
      reason: err?.message || String(err || '侧边栏运行异常'),
      detail: { stack: String(err?.stack || '').slice(0, 400) }
    }).catch(() => {});
  };
  window.addEventListener('error', (ev) => {
    report('sidepanel_uncaught_error', ev?.error || new Error(ev?.message || '侧边栏脚本错误'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason;
    report(
      'sidepanel_unhandled_rejection',
      reason instanceof Error ? reason : new Error(String(reason || '侧边栏异步异常'))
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

async function init() {
  attachUiErrorLogger();
  initHelpTooltips();
  renderVersion();
  bindEvents();
  state.activeTabId = await queryCurrentActiveTabId();
  connectLifecyclePort();
  await refreshBackgroundState();
  await refreshActiveTabStatus();
}

init();
