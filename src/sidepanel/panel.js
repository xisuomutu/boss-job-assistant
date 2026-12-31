/**
 * Side Panel 主交互界面逻辑（「清新效率风」全量升级）
 * - 统一接入 src/shared/ui-kit.js（浅色/深色主题无缝同步、防溢出 ? 提示、Tag 胶囊输入、Toast）
 * - 启动建立 PORT_NAMES.SIDEPANEL_LIFECYCLE 生命周期长连接并持续上报激活 Tab ID（侧边栏关闭 SW 秒停）
 * - 紧凑 2 层状态条 + 胶囊 4-Tab + 状态驱动双态控制区 + 5 格可点击快捷筛选 + 精简折叠式 6 维进度条职位卡
 * - Tag 胶囊求职条件 + 粘性毛玻璃保存条 + 近 7 天 DPR 高清悬停明细柱图 + 台账快捷筛选/语义胶囊 + 日志搜索与一键复制诊断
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
  createScreenWakeLockController,
  debounce,
  downloadJsonFile,
  escapeHtml,
  formatCountdownSec,
  formatLocalDate,
  formatLocalDateTime,
  formatLogEntryForExport,
  formatRelativeTime,
  parseKeywordList
} from '../shared/utils.js';
import {
  applyThemeWithTransition,
  createFirstRunGate,
  createTagInput,
  createToastController,
  getNextTheme,
  initHelpTooltips,
  initTheme,
  renderEmbeddedDisclaimer
} from '../shared/ui-kit.js';
import { sanitizeDisplaySalary } from '../engine/job-normalizer.js';
import { validateRulesConflict } from '../engine/matcher.js';

const DIMENSION_LABELS = Object.freeze({
  position: '岗位',
  city: '城市',
  skills: '技能',
  experience: '经验',
  education: '学历'
});

const MISSING_LABELS = Object.freeze({
  title: '职位名',
  company: '公司名',
  city: '城市',
  experience: '经验',
  education: '学历',
  description: '职位描述'
});

const ACTIVE_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING
]);

const LIVE_ZONE_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING,
  EXEC_STATUS.PAUSED,
  EXEC_STATUS.BLOCKED
]);

const DEDUP_JOB_STATUSES = new Set([
  JOB_STATUS.SENDING,
  JOB_STATUS.SENT,
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW,
  JOB_STATUS.REJECTED,
  JOB_STATUS.EXTERNAL_PROCESSED
]);

const SKIPPED_ALL_STATUSES = new Set([
  JOB_STATUS.SKIPPED,
  JOB_STATUS.EXCLUDED,
  JOB_STATUS.EXTERNAL_PROCESSED
]);

const SENT_ALL_STATUSES = new Set([
  JOB_STATUS.SENT,
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW
]);

const REPLIED_GROUP_STATUSES = new Set([
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW
]);

const WARN_ONLY_BLOCKER_KINDS = new Set([
  'config_conflict',
  'daily_limit',
  'daily_limit_reached',
  'unsupported_page',
  'onboarding_incomplete',
  'master_disabled',
  'profile_unconfirmed',
  'rule_conflict',
  'sidepanel_closed',
  'tab_hidden',
  'communication_quota_warning',
  'session_lock_failed',
  'start_rejected'
]);

const LOG_EVENT_LABELS = Object.freeze({
  start_rejected: '启动前校验未通过',
  resume_rejected: '恢复前校验未通过',
  scan_chat_page_hint: '聊天页扫描提示',
  scan_empty_result: '扫描结果为空',
  scan_completed: '页面扫描完成',
  greet_sent: '打招呼成功',
  greet_unknown_result: '打招呼结果未知',
  breaker_communication_limit: '触发平台今日沟通上限',
  breaker_communication_quota_warning: '触发平台剩余额度提醒',
  breaker_unknown_result: '打招呼结果未知熔断',
  breaker_tab_hidden: '页面切后台自动暂停',
  breaker_user_conflict: '手动操作冲突暂停',
  session_started: '开始自动执行',
  session_completed: '自动执行完成',
  session_stopped: '已停止执行',
  emergency_stop: '紧急停止',
  chat_replies_synced: '聊天页回复同步'
});

const ANOMALY_GROUP_STATUSES = new Set([
  JOB_STATUS.UNKNOWN_RESULT,
  JOB_STATUS.FAILED,
  JOB_STATUS.SENDING
]);

const els = {
  app: document.getElementById('sp-app'),
  headerActions: document.getElementById('sp-header-actions'),
  tabsWrap: document.getElementById('sp-tabs-wrap'),
  main: document.getElementById('sp-main'),

  // 顶部状态条
  brandDot: document.getElementById('brand-status-dot'),
  version: document.getElementById('sp-version'),
  btnRefreshAll: document.getElementById('btn-refresh-all'),
  btnToggleTheme: document.getElementById('btn-toggle-theme'),
  btnOpenGuide: document.getElementById('btn-open-guide'),
  btnOpenOptions: document.getElementById('btn-open-options'),
  badgePageStatus: document.getElementById('badge-page-status'),
  badgeMasterStatus: document.getElementById('badge-master-status'),
  badgeExecStatus: document.getElementById('badge-exec-status'),
  topTodayProgress: document.getElementById('top-today-progress'),
  topTodayBar: document.getElementById('top-today-bar'),
  topResponseRate: document.getElementById('top-response-rate'),

  // 使用说明弹窗
  guideModal: document.getElementById('guide-modal'),
  guideModalBody: document.getElementById('guide-modal-body'),
  guideDisclaimerSlot: document.getElementById('guide-disclaimer-slot'),
  guideModalFoot: document.getElementById('guide-modal-foot'),
  btnCloseGuide: document.getElementById('btn-close-guide'),
  btnGuideOk: document.getElementById('btn-guide-ok'),
  btnGuideGotoOptions: document.getElementById('btn-guide-goto-options'),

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
  tabsNav: document.querySelector('.sp-tabs'),
  tabsThumb: document.getElementById('sp-tabs-thumb'),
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
  execIdleZone: document.getElementById('exec-idle-zone'),
  execLiveZone: document.getElementById('exec-live-zone'),
  liveCountdownNum: document.getElementById('live-countdown-num'),
  liveSessionBadge: document.getElementById('live-session-badge'),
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
  cooldownTrack: document.getElementById('cooldown-track'),
  cooldownBar: document.getElementById('cooldown-bar'),
  currentJobHint: document.getElementById('current-job-hint'),
  filterCounters: document.getElementById('filter-counters'),
  filterCounterBtns: Array.from(document.querySelectorAll('#filter-counters .fc-btn')),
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
  tagBoxPositions: document.getElementById('tag-box-positions'),
  tagBoxCities: document.getElementById('tag-box-cities'),
  tagBoxSkills: document.getElementById('tag-box-skills'),
  pfPositions: document.getElementById('pf-positions'),
  pfCities: document.getElementById('pf-cities'),
  pfAllowRemote: document.getElementById('pf-allow-remote'),
  pfSkills: document.getElementById('pf-skills'),
  pfExperience: document.getElementById('pf-experience'),
  pfEducation: document.getElementById('pf-education'),
  pfNote: document.getElementById('pf-note'),
  profileStickyBar: document.getElementById('profile-sticky-bar'),
  profileDirtyDot: document.getElementById('profile-dirty-dot'),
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
  trendTooltip: document.getElementById('trend-tooltip'),
  trendEmpty: document.getElementById('trend-empty'),
  recordsCount: document.getElementById('records-count'),
  btnRefreshRecords: document.getElementById('btn-refresh-records'),
  recordQuickPills: Array.from(document.querySelectorAll('#record-quick-pills .q-pill')),
  searchRecords: document.getElementById('search-records'),
  filterRecordStatus: document.getElementById('filter-record-status'),
  recordsList: document.getElementById('records-list'),

  // Tab 4: 运行日志
  logQuickPills: Array.from(document.querySelectorAll('#log-quick-pills .q-pill')),
  searchLogs: document.getElementById('search-logs'),
  filterLogLevel: document.getElementById('filter-log-level'),
  btnExportTodayLogs: document.getElementById('btn-export-today-logs'),
  btnExportLogs: document.getElementById('btn-export-logs'),
  btnClearLogs: document.getElementById('btn-clear-logs'),
  btnRefreshLogs: document.getElementById('btn-refresh-logs'),
  logsCount: document.getElementById('logs-count'),
  logsList: document.getElementById('logs-list'),

  toastContainer: document.getElementById('toast-container')
};

const showToast = createToastController(els.toastContainer, { durationMs: 3000 });
// 扩展侧边栏独立上下文防息屏锁（不受目标网站 Permissions-Policy 限制，运行活跃时生效、暂停/停止即释放）
const screenWakeLock = createScreenWakeLockController();

const state = {
  activeTab: 'exec',
  activeTabId: null,
  lifecyclePort: null,
  lifecycleReconnectTimer: null,
  lifecycleKeepaliveTimer: null,
  lifecycleUnloading: false,
  themePref: 'light',
  profile: { ...DEFAULT_PROFILE },
  rules: {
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
  stats: null,
  profileDirty: false,
  savingMaster: false,
  stoppingExec: false,
  emergencyStopping: false,
  bgStateLoaded: false,
  lastOnboardingPromptAt: 0,
  onboardingAttentionTimer: null,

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
    counts: { scanned: 0, eligible: 0, skipped: 0, sent: 0, unknown: 0, sessionSent: 0, sessionLimit: null },
    jobs: []
  },
  dismissedBlockerTs: null,
  manualBlocker: null,
  lastSnapshotSignature: '',
  lastJobsRenderSig: '',
  expandedJobKeys: new Set(),

  // 图表交互状态
  chartLayout: null,
  chartHoverIndex: -1,

  // 台账与日志缓存
  records: [],
  logs: [],
  renderedLogs: []
};

const tagInputs = {
  positions: null,
  cities: null,
  skills: null
};

let firstRunGate = null;
let helpTooltips = null;

// ================== 主题同步与版本 ==================

function updateThemeButtonTooltip(resolved) {
  if (!els.btnToggleTheme) return;
  const label = resolved === 'dark' ? '切换浅色模式' : '切换深色模式';
  els.btnToggleTheme.title = label;
  els.btnToggleTheme.setAttribute('aria-label', label);
}

function syncTheme(pref, { redrawChart = true, animate = false, triggerEl = null } = {}) {
  state.themePref = pref || 'light';
  const resolved = applyThemeWithTransition(state.themePref, {
    triggerEl: triggerEl || els.btnToggleTheme,
    animate,
    onApplied: (effective) => {
      updateThemeButtonTooltip(effective);
      if (redrawChart && state.activeTab === 'records') {
        drawTrendChart(state.stats?.trend7Days || []);
      }
    }
  });
  updateThemeButtonTooltip(resolved);
}

async function handleToggleTheme() {
  if (!requireOnboardingConfirmed()) return;
  const next = getNextTheme(state.themePref);
  syncTheme(next, { redrawChart: true, animate: true, triggerEl: els.btnToggleTheme });
  state.execConfig = { ...state.execConfig, uiTheme: next };
  const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, { uiTheme: next });
  if (!res.ok) {
    showToast(res.error || '保存主题偏好失败', 'error');
  }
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

const LIFECYCLE_KEEPALIVE_MS = 25000;
const LIFECYCLE_RECONNECT_DELAY_MS = 500;
const LIFECYCLE_READY_WAIT_MS = 80;
const LIFECYCLE_VERIFY_COMMANDS = new Set([
  MSG.CMD_START_EXEC,
  MSG.CMD_RESUME_EXEC
]);

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clearLifecycleTimers() {
  if (state.lifecycleReconnectTimer !== null) {
    clearTimeout(state.lifecycleReconnectTimer);
    state.lifecycleReconnectTimer = null;
  }
  if (state.lifecycleKeepaliveTimer !== null) {
    clearInterval(state.lifecycleKeepaliveTimer);
    state.lifecycleKeepaliveTimer = null;
  }
}

async function queryCurrentActiveTabId() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs?.[0]?.id;
    return typeof tabId === 'number' ? tabId : null;
  } catch {
    return null;
  }
}

function postLifecyclePing(tabId = state.activeTabId) {
  const port = state.lifecyclePort;
  if (!port) return false;
  try {
    const payload = typeof tabId === 'number' ? { type: 'PING', tabId } : { type: 'PING' };
    port.postMessage(payload);
    return true;
  } catch {
    if (state.lifecyclePort === port) {
      state.lifecyclePort = null;
    }
    return false;
  }
}

function scheduleLifecycleReconnect(delayMs = LIFECYCLE_RECONNECT_DELAY_MS) {
  if (state.lifecycleUnloading || document.visibilityState === 'hidden' || state.lifecyclePort) {
    return;
  }
  if (state.lifecycleReconnectTimer !== null) return;
  state.lifecycleReconnectTimer = setTimeout(() => {
    state.lifecycleReconnectTimer = null;
    if (!state.lifecycleUnloading && document.visibilityState !== 'hidden' && !state.lifecyclePort) {
      connectLifecyclePort();
    }
  }, delayMs);
}

function startLifecycleKeepalive() {
  if (state.lifecycleKeepaliveTimer !== null) return;
  state.lifecycleKeepaliveTimer = setInterval(() => {
    if (state.lifecycleUnloading || document.visibilityState === 'hidden') return;
    if (!state.lifecyclePort) {
      connectLifecyclePort();
      return;
    }
    if (!postLifecyclePing(state.activeTabId)) {
      connectLifecyclePort({ forceReconnect: true });
    }
  }, LIFECYCLE_KEEPALIVE_MS);
}

function reportActiveTabToLifecyclePort(tabId) {
  if (state.lifecycleUnloading) return;
  if (!state.lifecyclePort && document.visibilityState !== 'hidden') {
    connectLifecyclePort();
  }
  if (!state.lifecyclePort || typeof tabId !== 'number') return;
  if (!postLifecyclePing(tabId) && document.visibilityState !== 'hidden') {
    connectLifecyclePort({ forceReconnect: true });
  }
}

function handleConfigUpdatedEvent(payload) {
  if (payload?.execConfig?.uiTheme) {
    state.execConfig = { ...state.execConfig, ...payload.execConfig };
    syncTheme(payload.execConfig.uiTheme, { redrawChart: true, animate: true });
    if (payload?.reason === 'ui_theme_changed') {
      return;
    }
  }
  if (payload?.onboarding) {
    state.onboarding = { ...state.onboarding, ...payload.onboarding };
    firstRunGate?.sync(state.onboarding);
  }
  refreshBackgroundState();
  if (payload?.invalidateSession || payload?.reason === 'emergency_stop') {
    refreshActiveTabStatus();
  }
}

function connectLifecyclePort({ forceReconnect = false } = {}) {
  if (state.lifecycleUnloading) return false;

  if (state.lifecyclePort && !forceReconnect) {
    if (postLifecyclePing(state.activeTabId)) {
      startLifecycleKeepalive();
      return true;
    }
  }

  if (state.lifecyclePort) {
    const oldPort = state.lifecyclePort;
    state.lifecyclePort = null;
    try {
      oldPort.disconnect();
    } catch {
      // 忽略断开旧端口异常
    }
  }

  if (state.lifecycleReconnectTimer !== null) {
    clearTimeout(state.lifecycleReconnectTimer);
    state.lifecycleReconnectTimer = null;
  }

  try {
    const port = chrome.runtime.connect({ name: PORT_NAMES.SIDEPANEL_LIFECYCLE });
    state.lifecyclePort = port;

    port.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_EXEC_UPDATE && message.payload) {
        applyExecSnapshot(message.payload);
      } else if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        handleConfigUpdatedEvent(message.payload);
      }
    });

    port.onDisconnect.addListener(() => {
      if (state.lifecyclePort !== port) return;
      state.lifecyclePort = null;
      if (!state.lifecycleUnloading && document.visibilityState !== 'hidden') {
        scheduleLifecycleReconnect(LIFECYCLE_RECONNECT_DELAY_MS);
      }
    });

    postLifecyclePing(state.activeTabId);
    startLifecycleKeepalive();
    return true;
  } catch {
    state.lifecyclePort = null;
    return false;
  }
}

/**
 * 确保侧边栏生命周期长连接已连通并被后台 Service Worker 登记：
 * - 修复切后台/休眠导致 MV3 Service Worker 休眠断连后，返回前台点击「恢复/开始」误报 sidepanel_closed 的问题
 * - 若端口处于半开僵尸态（后台 sidePanelPorts 为空），强制重建连接并握手确认
 */
async function ensureLifecyclePortReady(tabId = state.activeTabId) {
  if (state.lifecycleUnloading) return false;

  if (!state.lifecyclePort || !postLifecyclePing(tabId)) {
    connectLifecyclePort({ forceReconnect: true });
    await waitMs(LIFECYCLE_READY_WAIT_MS);
  }

  const firstCheck = await sendToBackground(MSG.GET_SIDEPANEL_STATUS);
  if (firstCheck.ok && firstCheck.data?.open === true) {
    return true;
  }

  // 后台仍认为侧边栏未连接（常见于 SW 休眠刚唤醒或旧 Port 僵尸态）：强制重连并二次握手确认
  connectLifecyclePort({ forceReconnect: true });
  await waitMs(LIFECYCLE_READY_WAIT_MS);
  const secondCheck = await sendToBackground(MSG.GET_SIDEPANEL_STATUS);
  if (secondCheck.ok && secondCheck.data?.open === true) {
    return true;
  }

  await waitMs(120);
  const finalCheck = await sendToBackground(MSG.GET_SIDEPANEL_STATUS);
  return Boolean(finalCheck.ok && finalCheck.data?.open === true);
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
    return { text: '未连接', cls: 'badge-muted' };
  }
  switch (page.pageType) {
    case PAGE_TYPES.JOB_SEARCH:
      return page.loggedIn
        ? { text: '列表页', cls: 'badge-teal' }
        : { text: '列表·未登录', cls: 'badge-warn' };
    case PAGE_TYPES.JOB_DETAIL:
      return page.loggedIn
        ? { text: '详情页', cls: 'badge-teal' }
        : { text: '详情·未登录', cls: 'badge-warn' };
    case PAGE_TYPES.CHAT:
      return page.loggedIn
        ? { text: '聊天·只读', cls: 'badge-blue' }
        : { text: '聊天·未登录', cls: 'badge-warn' };
    case PAGE_TYPES.LOGIN:
      return { text: '请先登录', cls: 'badge-warn' };
    case PAGE_TYPES.UNSUPPORTED:
    default:
      return { text: '非支持页', cls: 'badge-muted' };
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
  els.badgeMasterStatus.textContent = masterOn ? '开关:开' : '开关:关';
  els.badgeMasterStatus.className = `badge ${masterOn ? 'badge-teal' : 'badge-muted'}`;
  els.badgeMasterStatus.title = masterOn ? '自动打招呼总开关已开启' : '自动打招呼总开关已关闭';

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

  els.topTodayProgress.textContent = `${greeted}/${limit}`;
  els.topTodayBar.style.width = `${pct.toFixed(1)}%`;
  els.topResponseRate.textContent = `${Number(allTime.responseRate || 0).toFixed(1)}%`;
}

function renderBlockerBanner() {
  const activeBlocker = state.manualBlocker || state.pageSnapshot.blocker;
  if (!activeBlocker) {
    els.blockerBanner.hidden = true;
    return;
  }

  if (
    !state.manualBlocker &&
    activeBlocker.timestamp &&
    state.dismissedBlockerTs === activeBlocker.timestamp
  ) {
    els.blockerBanner.hidden = true;
    return;
  }

  const isWarnOnly = WARN_ONLY_BLOCKER_KINDS.has(activeBlocker.kind);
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

function setElementInert(el, value) {
  if (!el) return;
  const locked = Boolean(value);
  el.inert = locked;
  if (locked) {
    el.setAttribute('inert', '');
  } else {
    el.removeAttribute('inert');
  }
}

function promptOnboardingRequired() {
  if (!state.bgStateLoaded || isOnboardingConfirmed()) return;
  if (firstRunGate && !firstRunGate.isPassed()) return;

  if (els.onboardingCard) {
    els.onboardingCard.hidden = false;
    els.onboardingCard.classList.remove('is-attention');
    void els.onboardingCard.offsetWidth;
    els.onboardingCard.classList.add('is-attention');
    if (state.onboardingAttentionTimer !== null) {
      clearTimeout(state.onboardingAttentionTimer);
    }
    state.onboardingAttentionTimer = setTimeout(() => {
      state.onboardingAttentionTimer = null;
      els.onboardingCard?.classList.remove('is-attention');
    }, 750);
  }

  const now = Date.now();
  if (now - state.lastOnboardingPromptAt >= 1800) {
    state.lastOnboardingPromptAt = now;
    showToast('请先完成上方「首次使用必读」两项确认，再点击其他按钮或切换标签页', 'warn');
  }
}

function requireOnboardingConfirmed({ silent = false } = {}) {
  if (isOnboardingConfirmed()) return true;
  if (!silent) {
    promptOnboardingRequired();
  }
  return false;
}

/**
 * 首次使用必读未完成时，锁定除 #onboarding-card 外的所有按钮、控件与标签页切换；
 * 完成两项确认后立即全量解锁恢复正常交互。
 */
function syncOnboardingLockState() {
  const locked = !isOnboardingConfirmed();

  els.app?.classList.toggle('is-onboarding-locked', locked);
  if (locked) {
    helpTooltips?.hide?.();
    if (els.startConfirmBox) els.startConfirmBox.hidden = true;
    if (state.activeTab !== 'exec') {
      switchTab('exec', { force: true });
    }
  } else if (state.onboardingAttentionTimer !== null) {
    clearTimeout(state.onboardingAttentionTimer);
    state.onboardingAttentionTimer = null;
    els.onboardingCard?.classList.remove('is-attention');
  }

  const headerAndBannerBtns = [
    els.btnRefreshAll,
    els.btnToggleTheme,
    els.btnOpenGuide,
    els.btnOpenOptions,
    els.btnDismissBlocker
  ];
  for (const btn of headerAndBannerBtns) {
    if (btn) btn.disabled = locked;
  }
  setElementInert(els.blockerBanner, locked);

  setElementInert(els.tabsNav, locked);
  for (const btn of els.tabBtns) {
    btn.disabled = locked;
    if (locked) {
      btn.setAttribute('aria-disabled', 'true');
      btn.tabIndex = -1;
    } else {
      btn.removeAttribute('aria-disabled');
      btn.tabIndex = btn.classList.contains('is-active') ? 0 : -1;
    }
  }

  for (const panel of Object.values(els.tabPanels)) {
    setElementInert(panel, locked);
  }
  if (els.main) {
    for (const tipBtn of els.main.querySelectorAll('.help-tip')) {
      tipBtn.disabled = locked;
    }
  }

  if (els.filterJobStatus) els.filterJobStatus.disabled = locked;
  for (const btn of els.filterCounterBtns) {
    btn.disabled = locked;
  }
  if (els.btnCancelStart) els.btnCancelStart.disabled = locked;
  if (els.btnConfirmStart) els.btnConfirmStart.disabled = locked;

  const otherTabControls = [
    els.btnSaveProfile,
    els.btnRefreshRecords,
    els.filterRecordStatus,
    els.searchRecords,
    els.btnExportTodayLogs,
    els.btnExportLogs,
    els.btnClearLogs,
    els.btnRefreshLogs,
    els.filterLogLevel,
    els.searchLogs,
    ...els.recordQuickPills,
    ...els.logQuickPills
  ];
  for (const ctrl of otherTabControls) {
    if (ctrl) ctrl.disabled = locked;
  }
}

function renderOnboardingCard() {
  const confirmed = isOnboardingConfirmed();
  els.onboardingCard.hidden = confirmed;
  if (!confirmed) {
    els.chkRiskAck.checked = Boolean(state.execConfig?.riskAcknowledged);
    els.chkGreetingAck.checked = Boolean(state.execConfig?.bossGreetingConfirmed);
    els.btnConfirmOnboarding.disabled = !(els.chkRiskAck.checked && els.chkGreetingAck.checked);
  }
  syncOnboardingLockState();
}

// ================== Tab 1: 状态驱动控制区与 5 格筛选 ==================

function syncFilterCounterHighlight(filterVal) {
  for (const btn of els.filterCounterBtns) {
    btn.classList.toggle('is-active', btn.dataset.filter === filterVal);
  }
}

function syncExecutionWakeLock() {
  const isActive = ACTIVE_STATUSES.has(state.pageSnapshot.status);
  if (isActive && !state.lifecycleUnloading && document.visibilityState !== 'hidden') {
    screenWakeLock.acquire().catch(() => {});
  } else {
    screenWakeLock.release().catch(() => {});
  }
}

function renderExecControls() {
  const snap = state.pageSnapshot;
  const status = snap.status || EXEC_STATUS.IDLE;
  const isActive = ACTIVE_STATUSES.has(status);
  const isLiveZone = LIVE_ZONE_STATUSES.has(status);
  const isPaused = status === EXEC_STATUS.PAUSED || status === EXEC_STATUS.BLOCKED;
  const onboardingReady = isOnboardingConfirmed();
  const masterOn = Boolean(state.execConfig.masterEnabled) && onboardingReady;

  syncExecutionWakeLock();

  els.toggleMasterSwitch.checked = masterOn;
  els.toggleMasterSwitch.disabled = !onboardingReady || state.savingMaster;
  if (!onboardingReady) {
    els.masterSwitchHint.textContent = '请先完成上方「首次使用必读」两项确认再解锁使用';
  } else if (!state.profile.confirmed) {
    els.masterSwitchHint.textContent = '请前往「求职条件」填写并确认生效后再开始执行';
  } else if (masterOn) {
    const sessLim = state.execConfig.sessionLimit;
    const sessHint = Number.isInteger(sessLim) && sessLim > 0 ? ` · 本次上限 ${sessLim}` : '';
    els.masterSwitchHint.textContent = `已开启 · 随机间隔 ${Number(state.execConfig.minIntervalSec).toFixed(1)}~${Number(state.execConfig.maxIntervalSec).toFixed(1)}s${sessHint}`;
  } else {
    els.masterSwitchHint.textContent = '总开关已关闭（仅支持只读扫描，不会点击立即沟通）';
  }

  // 双态切换：空闲/完成/停止 vs 运行/冷却/滚动/暂停/阻断
  els.execIdleZone.hidden = isLiveZone;
  els.execLiveZone.hidden = !isLiveZone;

  els.btnScanPage.disabled = !onboardingReady || isActive || status === EXEC_STATUS.SCANNING;
  els.btnStartExec.disabled = !onboardingReady || isActive || !masterOn;

  if (isPaused) {
    els.btnPauseResume.textContent = '恢复';
    els.btnPauseResume.disabled = !onboardingReady || !masterOn;
  } else {
    els.btnPauseResume.textContent = '暂停';
    els.btnPauseResume.disabled = !onboardingReady || !isActive;
  }
  els.btnStopExec.disabled =
    !onboardingReady || state.stoppingExec || state.emergencyStopping || !(isActive || isPaused);
  els.btnEmergencyStop.disabled = !onboardingReady || state.emergencyStopping;

  // 实时监控卡片状态与冷却倒计时（1 位小数）
  els.execLiveZone.classList.toggle('is-paused', status === EXEC_STATUS.PAUSED);
  els.execLiveZone.classList.toggle('is-blocked', status === EXEC_STATUS.BLOCKED);

  const counts = snap.counts || {};
  const sessSent = Number(counts.sessionSent ?? counts.sent ?? 0);
  const sessLimit = counts.sessionLimit ?? state.execConfig.sessionLimit ?? null;
  els.liveSessionBadge.textContent =
    Number.isInteger(sessLimit) && sessLimit > 0
      ? `本次 ${sessSent}/${sessLimit}`
      : `本次已发 ${sessSent}`;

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

    els.liveCountdownNum.textContent = remText;
    els.cooldownLabel.textContent = `/ ${totalText} 随机冷却`;
    els.cooldownBar.classList.remove('is-indeterminate');
    els.cooldownBar.style.width = `${pct.toFixed(1)}%`;
  } else if (status === EXEC_STATUS.SCROLLING) {
    els.liveCountdownNum.textContent = '加载中';
    els.cooldownLabel.textContent = '自动向下滚动获取更多职位';
    els.cooldownBar.classList.add('is-indeterminate');
    els.cooldownBar.style.width = '50%';
  } else if (status === EXEC_STATUS.PAUSED) {
    els.liveCountdownNum.textContent = '已暂停';
    els.cooldownLabel.textContent = '可点击「恢复」重验并继续';
    els.cooldownBar.classList.remove('is-indeterminate');
    els.cooldownBar.style.width = '0%';
  } else if (status === EXEC_STATUS.BLOCKED) {
    els.liveCountdownNum.textContent = '已熔断';
    els.cooldownLabel.textContent = '请查看顶部阻断告警指引';
    els.cooldownBar.classList.remove('is-indeterminate');
    els.cooldownBar.style.width = '100%';
  } else {
    els.liveCountdownNum.textContent = EXEC_STATUS_LABELS[status] || '运行中';
    els.cooldownLabel.textContent = '受监督评估与打招呼中';
    els.cooldownBar.classList.add('is-indeterminate');
    els.cooldownBar.style.width = '60%';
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
  els.cntScanned.textContent = String(counts.scanned ?? 0);
  els.cntEligible.textContent = String(counts.eligible ?? counts.ready ?? 0);
  els.cntSkipped.textContent = String(counts.skipped ?? 0);
  els.cntSent.textContent = String(counts.sent ?? 0);
  els.cntUnknown.textContent = String(counts.unknown ?? 0);

  syncFilterCounterHighlight(els.filterJobStatus.value);
}

// ================== 精简折叠式职位结果列表 ==================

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

function getScoreRingClass(status) {
  if (status === JOB_STATUS.READY) return 'score-high';
  if (status === JOB_STATUS.SENT || status === JOB_STATUS.REPLIED || status === JOB_STATUS.INTERVIEW) {
    return 'score-sent';
  }
  if (status === JOB_STATUS.NEEDS_CONFIRM || status === JOB_STATUS.CANDIDATE || status === JOB_STATUS.UNKNOWN_RESULT) {
    return 'score-warn';
  }
  if (status === JOB_STATUS.FAILED || status === JOB_STATUS.PARSE_FAILED) {
    return 'score-danger';
  }
  return 'score-low';
}

function getJobItemAccentClass(status) {
  if (status === JOB_STATUS.UNKNOWN_RESULT) return 'is-unknown';
  if (status === JOB_STATUS.FAILED || status === JOB_STATUS.PARSE_FAILED) return 'is-failed';
  return '';
}

function filterJobsForDisplay(jobs, filterVal) {
  if (!Array.isArray(jobs)) return [];
  if (!filterVal || filterVal === 'all') return jobs;
  if (filterVal === 'skipped_all') {
    return jobs.filter((j) => SKIPPED_ALL_STATUSES.has(j?.status));
  }
  if (filterVal === 'sent_all') {
    return jobs.filter((j) => SENT_ALL_STATUSES.has(j?.status));
  }
  if (filterVal === 'deduplicated') {
    return jobs.filter((j) => j?.dedup?.blocked || DEDUP_JOB_STATUSES.has(j?.status));
  }
  return jobs.filter((j) => j?.status === filterVal);
}

function computeJobsSignature(jobs, filterVal, manualExcluded) {
  const parts = [filterVal, manualExcluded.join(',')];
  for (const j of jobs) {
    parts.push(`${j.jobKey}:${j.status}:${j.totalScore}:${j.completeness}:${(j.skipReasons || []).length}`);
  }
  return parts.join('|');
}

function renderEmptyStateHtml(iconType, title, desc) {
  let svgInner = '';
  if (iconType === 'search') {
    svgInner =
      '<circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>';
  } else if (iconType === 'records') {
    svgInner =
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line>';
  } else {
    svgInner =
      '<polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line>';
  }
  return `
    <div class="empty-state">
      <div class="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${svgInner}</svg>
      </div>
      <p class="empty-title">${escapeHtml(title)}</p>
      <p class="empty-desc">${escapeHtml(desc)}</p>
    </div>
  `;
}

function renderJobResultsList(force = false) {
  const allJobs = Array.isArray(state.pageSnapshot.jobs) ? state.pageSnapshot.jobs : [];
  const filterVal = els.filterJobStatus.value;
  const manualIds = Array.isArray(state.rules?.exclude?.manualJobIds)
    ? state.rules.exclude.manualJobIds
    : [];

  const sig = computeJobsSignature(allJobs, filterVal, manualIds);
  if (!force && sig === state.lastJobsRenderSig) {
    return;
  }
  state.lastJobsRenderSig = sig;

  const filtered = filterJobsForDisplay(allJobs, filterVal);
  els.jobListCount.textContent = `${filtered.length}/${allJobs.length}`;

  if (filtered.length === 0) {
    els.jobResultsList.innerHTML =
      allJobs.length === 0
        ? renderEmptyStateHtml(
            'search',
            '暂无扫描结果',
            '打开 BOSS 直聘职位列表页后，点击「扫描当前页」查看 5 维可解释匹配结果。'
          )
        : renderEmptyStateHtml(
            'search',
            '当前筛选下无匹配职位',
            '可点击上方其他指标胶囊或切换状态下拉框查看其余职位。'
          );
    return;
  }

  const manualExcludedSet = new Set(manualIds);

  const html = filtered
    .map((job) => {
      const jobKey = job.jobKey || '';
      const status = job.status || JOB_STATUS.SKIPPED;
      const statusLabel = job.statusLabel || JOB_STATUS_LABELS[status] || status;
      const badgeCls = getJobStatusBadgeClass(status);
      const ringCls = getScoreRingClass(status);
      const itemCls = getJobItemAccentClass(status);
      const isOpen = state.expandedJobKeys.has(jobKey);

      const metaParts = [job.company, job.city, job.experienceRaw, job.educationRaw]
        .map((v) => cleanText(v))
        .filter(Boolean);

      const matched = Array.isArray(job.matchedKeywords) ? job.matchedKeywords : [];
      const reasons = Array.isArray(job.skipReasons) ? job.skipReasons.filter(Boolean) : [];
      const missing = Array.isArray(job.missingFields) ? job.missingFields : [];

      // 折叠态单行摘要：有跳过/异常原因优先展示首因，否则展示前 3 个命中关键词
      let summaryLineHtml = '';
      if (reasons.length > 0) {
        const reasonCls =
          status === JOB_STATUS.EXCLUDED || status === JOB_STATUS.FAILED || status === JOB_STATUS.PARSE_FAILED
            ? 'job-summary-reason is-danger'
            : status === JOB_STATUS.NEEDS_CONFIRM || status === JOB_STATUS.UNKNOWN_RESULT
              ? 'job-summary-reason is-warn'
              : 'job-summary-reason';
        summaryLineHtml = `<div class="job-summary-line"><span class="${reasonCls}">${escapeHtml(reasons[0])}</span></div>`;
      } else if (matched.length > 0) {
        const previewChips = matched
          .slice(0, 3)
          .map((kw) => `<span class="chip">${escapeHtml(kw)}</span>`)
          .join('');
        const moreChip =
          matched.length > 3 ? `<span class="chip">+${escapeHtml(String(matched.length - 3))}</span>` : '';
        summaryLineHtml = `<div class="job-summary-line">${previewChips}${moreChip}</div>`;
      }

      // 展开态 5 维微型横向进度条（对应 theme.css --dim-* 语义色）
      const dims = job.dimensions || {};
      const dimBarsHtml = Object.entries(DIMENSION_LABELS)
        .map(([k, label]) => {
          const d = dims[k];
          const unconfigured = Boolean(d && d.configured === false);
          const rawScore = !unconfigured && d && typeof d.rawScore === 'number' ? clamp(Math.round(d.rawScore), 0, 100, 0) : 0;
          const displayVal = unconfigured ? '不限' : d && typeof d.rawScore === 'number' ? `${rawScore}` : '-';
          const rowCls = unconfigured
            ? `dim-bar-row dim-${k} is-unconfigured`
            : `dim-bar-row dim-${k}`;
          return `
            <div class="${rowCls}">
              <div class="dim-bar-top"><span>${escapeHtml(label)}</span><strong>${escapeHtml(displayVal)}</strong></div>
              <div class="dim-track"><div class="dim-fill" style="width:${unconfigured ? 0 : rawScore}%"></div></div>
            </div>
          `;
        })
        .join('');

      const allMatchedChips = matched
        .slice(0, 12)
        .map((kw) => `<span class="chip">${escapeHtml(kw)}</span>`)
        .join('');
      const missingChips = missing
        .map((f) => `<span class="chip chip-missing">缺:${escapeHtml(MISSING_LABELS[f] || f)}</span>`)
        .join('');

      const detailReasonCls =
        status === JOB_STATUS.EXCLUDED || status === JOB_STATUS.FAILED || status === JOB_STATUS.UNKNOWN_RESULT
          ? 'reason-list'
          : 'reason-list is-muted';
      const reasonsHtml =
        reasons.length > 0
          ? `<ul class="${detailReasonCls}">${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
          : '';

      const isAlreadyExcluded = status === JOB_STATUS.EXCLUDED || manualExcludedSet.has(jobKey);
      const cardIndexAttr = Number.isInteger(job.cardIndex) ? String(job.cardIndex) : '';
      const scoreText = status === JOB_STATUS.PARSE_FAILED ? '--' : String(job.totalScore ?? 0);
      const displaySalary = sanitizeDisplaySalary(job.salaryRaw);

      return `
        <article class="job-item ${itemCls} ${isOpen ? 'is-open' : ''}" data-job-key="${escapeHtml(jobKey)}">
          <div class="job-summary" data-action="toggle-job" data-job-key="${escapeHtml(jobKey)}" role="button" tabindex="0" aria-expanded="${isOpen ? 'true' : 'false'}">
            <div class="score-ring ${ringCls}">
              <span>${escapeHtml(scoreText)}</span>
              <small>分</small>
            </div>
            <div class="job-main">
              <div class="job-row1">
                <div class="job-title-wrap">
                  <span class="job-title">${escapeHtml(job.title || '未命名职位')}</span>
                  ${displaySalary ? `<span class="job-salary">${escapeHtml(displaySalary)}</span>` : ''}
                </div>
                <div class="job-row1-right">
                  <span class="badge ${badgeCls}">${escapeHtml(statusLabel)}</span>
                  <span class="job-chevron" aria-hidden="true">▾</span>
                </div>
              </div>
              <div class="job-meta">${escapeHtml(metaParts.join(' · ') || '基础信息缺失')}</div>
              ${summaryLineHtml}
            </div>
          </div>
          <div class="job-detail">
            <div class="dim-bars">${dimBarsHtml}</div>
            ${allMatchedChips || missingChips ? `<div class="chip-row">${allMatchedChips}${missingChips}</div>` : ''}
            ${reasonsHtml}
            <div class="job-card-foot">
              <span class="job-completeness">详情完整度 ${escapeHtml(String(job.completeness ?? 0))}%</span>
              <div class="job-foot-actions">
                <button type="button" class="btn btn-outline btn-xs" data-action="highlight" data-job-key="${escapeHtml(jobKey)}" data-card-index="${escapeHtml(cardIndexAttr)}">定位卡片</button>
                <button type="button" class="btn btn-outline-danger btn-xs" data-action="exclude" data-job-key="${escapeHtml(jobKey)}" ${isAlreadyExcluded ? 'disabled' : ''}>${isAlreadyExcluded ? '已排除' : '手工排除'}</button>
              </div>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  els.jobResultsList.innerHTML = html;
}

// ================== Tab 2: 求职条件（Tag 胶囊 + 粘性保存条） ==================

function initProfileTagInputs() {
  tagInputs.positions = createTagInput({
    container: els.tagBoxPositions,
    hiddenInput: els.pfPositions,
    placeholder: '如：AI算法工程师（回车添加）',
    onChange: () => setProfileDirty(true)
  });
  tagInputs.cities = createTagInput({
    container: els.tagBoxCities,
    hiddenInput: els.pfCities,
    placeholder: '如：成都、上海（留空不限）',
    onChange: () => setProfileDirty(true)
  });
  tagInputs.skills = createTagInput({
    container: els.tagBoxSkills,
    hiddenInput: els.pfSkills,
    placeholder: '如：Python, PyTorch, RAG',
    onChange: () => setProfileDirty(true)
  });

  // 标签点击聚焦对应 Tag 输入框
  for (const lbl of document.querySelectorAll('label[data-tag-focus]')) {
    lbl.addEventListener('click', (event) => {
      event.preventDefault();
      const targetKey = lbl.dataset.tagFocus;
      tagInputs[targetKey]?.focus?.();
    });
  }
}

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

  tagInputs.positions?.setTags(p.targetPositions || [], { notify: false });
  tagInputs.cities?.setTags(p.targetCities || [], { notify: false });
  tagInputs.skills?.setTags(p.skills || [], { notify: false });

  els.pfAllowRemote.checked = Boolean(p.allowRemote);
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
  els.profileStickyBar.classList.toggle('is-dirty', state.profileDirty);
  els.profileDirtyDot.hidden = !state.profileDirty;

  if (state.profileDirty) {
    els.profileDirtyHint.textContent = '有未保存修改，请保存并确认后方可自动执行';
    els.profileConfirmBadge.textContent = '有未保存修改';
    els.profileConfirmBadge.className = 'badge badge-warn';
  } else {
    els.profileDirtyHint.textContent = state.profile.confirmed
      ? '当前条件已确认生效'
      : '填写完毕后点击保存并确认生效';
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
  if (!requireOnboardingConfirmed()) return;
  showProfileFeedback('');

  // 提交前强制落盘尚未按回车的胶囊文本
  tagInputs.positions?.commitPending();
  tagInputs.cities?.commitPending();
  tagInputs.skills?.commitPending();

  const targetPositions = parseKeywordList(els.pfPositions.value);
  if (targetPositions.length === 0) {
    showProfileFeedback('请至少填写 1 个目标岗位关键词（例如：AI算法工程师）', false);
    tagInputs.positions?.focus();
    return;
  }

  const payload = {
    targetPositions,
    targetCities: parseKeywordList(els.pfCities.value),
    allowRemote: els.pfAllowRemote.checked,
    skills: parseKeywordList(els.pfSkills.value),
    experienceYears:
      els.pfExperience.value.trim() === ''
        ? null
        : clamp(Number(els.pfExperience.value), 0, 50, 0),
    education: els.pfEducation.value || 'unlimited',
    notes: cleanText(els.pfNote.value).slice(0, 500),
    confirmed: true
  };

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
    els.btnSaveProfile.disabled = !isOnboardingConfirmed();
  }
}

// ================== Tab 3: 台账与回复率 + DPR 高清悬停 Canvas 柱图 ==================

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

function getThemeChartPalette() {
  const cs = getComputedStyle(document.documentElement);
  const readVar = (name) => cs.getPropertyValue(name).trim();
  const fontMain = readVar('--font-main') || 'sans-serif';
  return {
    greetedBar: readVar('--chart-greeted') || readVar('--accent'),
    repliedBar: readVar('--chart-replied') || readVar('--green-solid'),
    grid: readVar('--chart-grid') || readVar('--separator'),
    axis: readVar('--chart-axis') || readVar('--border-strong'),
    mutedText: readVar('--text-muted') || readVar('--chart-label'),
    labelText: readVar('--chart-label') || readVar('--text-secondary'),
    valueText: readVar('--text-primary'),
    hoverCol: readVar('--chart-bar-bg') || readVar('--accent-soft'),
    fontMain,
    fontDisplay: readVar('--font-display') || fontMain
  };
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

  if (cssW <= 0 || cssH <= 0) return;

  const dpr = Math.max(1, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const items = Array.isArray(trend7Days) ? trend7Days : [];
  const maxVal = items.reduce((m, it) => Math.max(m, Number(it.greeted || 0), Number(it.replied || 0)), 0);

  if (items.length === 0 || maxVal <= 0) {
    state.chartLayout = null;
    els.trendTooltip.hidden = true;
    els.trendEmpty.hidden = false;
    return;
  }
  els.trendEmpty.hidden = true;

  const palette = getThemeChartPalette();
  const padTop = 20;
  const padRight = 10;
  const padBottom = 28;
  const padLeft = 32;
  const plotW = Math.max(20, cssW - padLeft - padRight);
  const plotH = Math.max(20, cssH - padTop - padBottom);
  const groupW = plotW / items.length;

  state.chartLayout = {
    cssW,
    cssH,
    padTop,
    padLeft,
    plotW,
    plotH,
    groupW,
    items
  };

  const ticks = buildUniqueIntegerTicks(maxVal);
  const yMax = ticks[ticks.length - 1] || 1;

  // 水平网格线与唯一 Y 轴整数刻度
  ctx.font = `11px ${palette.fontMain}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const tick of ticks) {
    const y = padTop + plotH - (tick / yMax) * plotH;
    ctx.strokeStyle = tick === 0 ? palette.axis : palette.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(y) + 0.5);
    ctx.lineTo(cssW - padRight, Math.round(y) + 0.5);
    ctx.stroke();

    ctx.fillStyle = palette.mutedText;
    ctx.fillText(String(tick), padLeft - 8, y);
  }

  // 7 组并列平滑胶囊圆角柱
  const barGap = 4;
  const barW = Math.max(6, Math.min(13, Math.floor((groupW - 12) / 2)));
  const barRadius = Math.min(barW / 2, 6);

  items.forEach((item, idx) => {
    const colLeft = padLeft + groupW * idx;
    const centerX = colLeft + groupW / 2;

    if (idx === state.chartHoverIndex) {
      ctx.fillStyle = palette.hoverCol;
      ctx.beginPath();
      ctx.roundRect?.(colLeft + 2, padTop - 4, groupW - 4, plotH + 6, 8);
      if (!ctx.roundRect) {
        ctx.rect(colLeft + 2, padTop - 4, groupW - 4, plotH + 6);
      }
      ctx.fill();
    }

    const greeted = Number(item.greeted || 0);
    const replied = Number(item.replied || 0);

    const gH = (greeted / yMax) * plotH;
    const rH = (replied / yMax) * plotH;
    const gX = centerX - barW - barGap / 2;
    const rX = centerX + barGap / 2;
    const gY = padTop + plotH - gH;
    const rY = padTop + plotH - rH;

    ctx.font = `600 10.5px ${palette.fontDisplay}`;

    if (greeted > 0) {
      ctx.fillStyle = palette.greetedBar;
      drawRoundedTopRect(ctx, gX, gY, barW, gH, barRadius);
      ctx.fillStyle = palette.greetedBar;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(greeted), gX + barW / 2, gY - 3);
    }

    if (replied > 0) {
      ctx.fillStyle = palette.repliedBar;
      drawRoundedTopRect(ctx, rX, rY, barW, rH, barRadius);
      ctx.fillStyle = palette.repliedBar;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(replied), rX + barW / 2, rY - 3);
    }

    ctx.font = `${idx === state.chartHoverIndex ? '600 ' : ''}11px ${palette.fontMain}`;
    ctx.fillStyle = idx === state.chartHoverIndex ? palette.valueText : palette.labelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(String(item.label || item.date?.slice(5) || ''), centerX, padTop + plotH + 9);
  });
}

function handleChartMouseMove(event) {
  const layout = state.chartLayout;
  if (!layout || !layout.items.length) {
    els.trendTooltip.hidden = true;
    return;
  }
  const rect = els.trendCanvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;

  if (x < layout.padLeft || x > layout.padLeft + layout.plotW || y < 0 || y > layout.cssH) {
    handleChartMouseLeave();
    return;
  }

  const idx = clamp(Math.floor((x - layout.padLeft) / layout.groupW), 0, layout.items.length - 1, 0);
  const item = layout.items[idx];
  if (!item) return;

  if (state.chartHoverIndex !== idx) {
    state.chartHoverIndex = idx;
    drawTrendChart(layout.items);
  }

  const greeted = Number(item.greeted || 0);
  const replied = Number(item.replied || 0);
  const rate = greeted > 0 ? `${Math.min(100, (replied / greeted) * 100).toFixed(1)}%` : '0.0%';
  const dateLabel = item.date || item.label || '';

  els.trendTooltip.textContent = `${dateLabel}｜沟通 ${greeted} · 回复 ${replied} · 回复率 ${rate}`;
  els.trendTooltip.hidden = false;

  const tipW = els.trendTooltip.offsetWidth || 160;
  const centerX = layout.padLeft + layout.groupW * idx + layout.groupW / 2;
  const left = clamp(centerX - tipW / 2, 4, Math.max(4, layout.cssW - tipW - 4), 4);
  els.trendTooltip.style.left = `${Math.round(left)}px`;
  els.trendTooltip.style.top = '4px';
}

function handleChartMouseLeave() {
  if (state.chartHoverIndex !== -1) {
    state.chartHoverIndex = -1;
    drawTrendChart(state.stats?.trend7Days || []);
  }
  els.trendTooltip.hidden = true;
}

// ================== 台账列表与快捷筛选 ==================

function getRecordItemClass(status) {
  if (status === JOB_STATUS.UNKNOWN_RESULT) return 'is-unknown';
  if (status === JOB_STATUS.FAILED) return 'is-failed';
  return '';
}

function getRecordSelectSemanticClass(status) {
  switch (status) {
    case JOB_STATUS.SENT:
      return 'status-sent';
    case JOB_STATUS.REPLIED:
      return 'status-replied';
    case JOB_STATUS.INTERVIEW:
      return 'status-interview';
    case JOB_STATUS.REJECTED:
      return 'status-rejected';
    case JOB_STATUS.UNKNOWN_RESULT:
      return 'status-unknown';
    case JOB_STATUS.FAILED:
      return 'status-failed';
    default:
      return '';
  }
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

function syncRecordQuickPills(statusVal) {
  for (const btn of els.recordQuickPills) {
    btn.classList.toggle('is-active', btn.dataset.recFilter === statusVal);
  }
}

function renderRecordsList() {
  const list = state.records;
  els.recordsCount.textContent = String(list.length);

  if (list.length === 0) {
    els.recordsList.innerHTML = renderEmptyStateHtml(
      'records',
      '暂无匹配沟通记录',
      '可切换筛选胶囊、清空搜索词，或在执行沟通后查看台账统计。'
    );
    return;
  }

  const html = list
    .map((rec) => {
      const status = rec.status || JOB_STATUS.SENT;
      const statusLabel = JOB_STATUS_LABELS[status] || status;
      const badgeCls = getJobStatusBadgeClass(status);
      const itemCls = getRecordItemClass(status);
      const selectCls = getRecordSelectSemanticClass(status);

      const subParts = [rec.company, rec.city, sanitizeDisplaySalary(rec.salaryRaw)]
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
            <select class="record-status-select ${selectCls}" data-job-key="${escapeHtml(rec.jobKey || '')}" aria-label="更新沟通状态">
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
  const filterVal = els.filterRecordStatus.value;
  syncRecordQuickPills(filterVal);

  const isGroupFilter = filterVal === 'replied_group' || filterVal === 'anomaly_group';
  const backendStatus = isGroupFilter ? 'all' : filterVal;
  const search = cleanText(els.searchRecords.value);

  const res = await sendToBackground(MSG.GET_RECORDS, { status: backendStatus, search });
  if (!res.ok) {
    showToast(res.error || '加载沟通台账失败', 'error');
    return;
  }

  let records = Array.isArray(res.data?.records) ? res.data.records : [];
  if (filterVal === 'replied_group') {
    records = records.filter((r) => REPLIED_GROUP_STATUSES.has(r.status));
  } else if (filterVal === 'anomaly_group') {
    records = records.filter((r) => ANOMALY_GROUP_STATUSES.has(r.status));
  }

  state.records = records;
  renderRecordsList();
}

async function handleRecordStatusChange(selectEl) {
  if (!requireOnboardingConfirmed()) return;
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

// ================== Tab 4: 运行日志（搜索 + 异常筛选 + 一键复制诊断） ==================

function syncLogQuickPills(levelVal) {
  for (const btn of els.logQuickPills) {
    btn.classList.toggle('is-active', btn.dataset.logFilter === levelVal);
  }
}

function renderLogsList() {
  const levelFilter = els.filterLogLevel.value;
  const query = cleanText(els.searchLogs.value).toLowerCase();
  syncLogQuickPills(levelFilter);

  let filtered = state.logs;
  if (levelFilter === 'warn_error') {
    filtered = filtered.filter((l) => {
      const lv = String(l.level || '').toLowerCase();
      return lv === 'warn' || lv === 'error';
    });
  } else if (levelFilter && levelFilter !== 'all') {
    filtered = filtered.filter((l) => String(l.level || '').toLowerCase() === levelFilter);
  }

  if (query) {
    filtered = filtered.filter((l) => {
      const eventLabel = LOG_EVENT_LABELS[l.event] || '';
      const statusLabel = JOB_STATUS_LABELS[l.status] || EXEC_STATUS_LABELS[l.status] || '';
      const timeLabel = l.timestamp ? formatLocalDateTime(l.timestamp) : '';
      const hay = `${timeLabel} ${l.event || ''} ${eventLabel} ${l.title || ''} ${l.company || ''} ${l.reason || ''} ${l.status || ''} ${statusLabel}`.toLowerCase();
      return hay.includes(query);
    });
  }

  state.renderedLogs = filtered;
  els.logsCount.textContent = `${filtered.length}/${state.logs.length}`;

  if (filtered.length === 0) {
    els.logsList.innerHTML = renderEmptyStateHtml(
      'logs',
      '暂无匹配运行日志',
      '尝试切换日志级别或清空搜索关键词以查看完整记录。'
    );
    return;
  }

  const html = filtered
    .map((log, idx) => {
      const level = String(log.level || 'info').toLowerCase();
      const levelCls =
        level === 'error' ? 'level-error' : level === 'warn' ? 'level-warn' : 'level-info';
      const pillCls =
        level === 'error' ? 'is-error' : level === 'warn' ? 'is-warn' : '';
      const timeStr = log.timestamp ? formatLocalDateTime(log.timestamp) : '';
      const shortSess = log.sessionId ? ` · 会话:${String(log.sessionId).slice(-6)}` : '';
      const jobInfo = [log.title, log.company].filter(Boolean).join(' @ ');
      const statusLabel = log.status
        ? JOB_STATUS_LABELS[log.status] || EXEC_STATUS_LABELS[log.status] || log.status
        : '';
      const extraMeta = [
        jobInfo,
        typeof log.score === 'number' ? `${log.score}分` : '',
        statusLabel
      ]
        .filter(Boolean)
        .join(' | ');
      const rawEvent = log.event || 'event';
      const eventDisplay = LOG_EVENT_LABELS[rawEvent]
        ? `${LOG_EVENT_LABELS[rawEvent]} (${rawEvent})`
        : rawEvent;

      let detailHtml = '';
      if (log.detail !== null && log.detail !== undefined) {
        try {
          const pretty =
            typeof log.detail === 'string' ? log.detail : JSON.stringify(log.detail, null, 2);
          if (pretty && pretty !== '{}' && pretty !== 'null') {
            detailHtml = `
              <details class="log-detail">
                <summary>诊断详情</summary>
                <div class="log-detail-bar">
                  <button type="button" class="btn btn-outline btn-xs" data-action="copy-log-detail" data-log-index="${escapeHtml(String(idx))}">复制诊断</button>
                </div>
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
            <span class="log-level-pill ${pillCls}">${escapeHtml(level.toUpperCase())}</span>
          </div>
          <div class="log-event">${escapeHtml(eventDisplay)}${extraMeta ? ` · ${escapeHtml(extraMeta)}` : ''}</div>
          ${log.reason ? `<div class="log-msg">${escapeHtml(log.reason)}</div>` : ''}
          ${detailHtml}
        </article>
      `;
    })
    .join('');

  els.logsList.innerHTML = html;
}

async function loadLogs() {
  const res = await sendToBackground(MSG.GET_LOGS, { level: 'all', limit: 200 });
  if (!res.ok) {
    showToast(res.error || '加载运行日志失败', 'error');
    return;
  }
  state.logs = Array.isArray(res.data?.logs) ? res.data.logs : [];
  renderLogsList();
}

async function handleCopyLogDetail(btn) {
  if (!requireOnboardingConfirmed()) return;
  const idx = Number(btn.dataset.logIndex);
  const log = Number.isInteger(idx) ? state.renderedLogs[idx] : null;
  if (!log || log.detail === undefined || log.detail === null) return;

  const text =
    typeof log.detail === 'string' ? log.detail : JSON.stringify(log.detail, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制诊断详情 JSON', 'ok');
  } catch {
    showToast('复制失败，请手动展开选中文本复制', 'error');
  }
}

async function exportLogsByScope({ todayOnly = false } = {}) {
  const res = await sendToBackground(
    MSG.GET_LOGS,
    todayOnly ? { level: 'all', todayOnly: true } : { level: 'all' }
  );
  if (!res.ok) {
    showToast(res.error || '导出日志失败', 'error');
    return;
  }

  const now = Date.now();
  const rawLogs = Array.isArray(res.data?.logs) ? res.data.logs : [];
  const targetDate = res.data?.date || formatLocalDate(now);
  // 前端二次按日期兜底过滤：即使旧版 Service Worker 尚未重载返回了全量日志，也保证「仅导出今日」绝不混入历史日期
  const scopedLogs = todayOnly
    ? rawLogs.filter((item) => item?.timestamp && formatLocalDate(item.timestamp) === targetDate)
    : rawLogs;

  if (todayOnly && scopedLogs.length === 0) {
    showToast(`今日（${targetDate}）暂无运行日志可导出`, 'info');
    return;
  }

  const formattedLogs = scopedLogs.map((item) => formatLogEntryForExport(item));
  const exportedAtText = formatLocalDateTime(now);
  const payload = todayOnly
    ? {
        exportedAt: exportedAtText,
        scope: 'today',
        date: targetDate,
        total: formattedLogs.length,
        logs: formattedLogs
      }
    : {
        exportedAt: exportedAtText,
        scope: 'all',
        total: formattedLogs.length,
        logs: formattedLogs
      };

  try {
    const out = await downloadJsonFile({
      data: payload,
      subfolder: 'boss-job-assistant-logs',
      filenamePrefix: todayOnly
        ? 'boss-job-assistant-logs-today'
        : 'boss-job-assistant-logs',
      now
    });
    if (todayOnly) {
      showToast(
        out.usedDownloadsApi
          ? `今日日志（${formattedLogs.length} 条）已导出至 下载/${out.filename}`
          : `今日运行日志（${formattedLogs.length} 条）已导出：${out.baseName}`,
        'ok'
      );
    } else {
      showToast(
        out.usedDownloadsApi
          ? `日志已导出至 下载/${out.filename}`
          : `运行日志已导出：${out.baseName}`,
        'ok'
      );
    }
  } catch (err) {
    showToast(err?.message || '导出日志失败', 'error');
  }
}

async function handleExportTodayLogs() {
  if (!requireOnboardingConfirmed()) return;
  await exportLogsByScope({ todayOnly: true });
}

async function handleExportLogs() {
  if (!requireOnboardingConfirmed()) return;
  await exportLogsByScope({ todayOnly: false });
}

async function handleClearLogsOnly() {
  if (!requireOnboardingConfirmed()) return;
  const res = await sendToBackground(MSG.CLEAR_LOGS);
  if (!res.ok) {
    showToast(res.error || '清空运行日志失败', 'error');
    return;
  }
  state.logs = [];
  state.renderedLogs = [];
  renderLogsList();
  showToast('运行日志已清空（已沟通去重台账不受影响）', 'ok');
}

// ================== 状态同步与内容脚本交互 ==================

function applyExecSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  if (typeof snapshot.updatedAt === 'number' && snapshot.updatedAt > 0) {
    const sig = `${snapshot.updatedAt}|${snapshot.status || ''}|${snapshot.cooldown?.remainingMs ?? ''}|${snapshot.counts?.scanned ?? ''}|${snapshot.counts?.sent ?? ''}|${snapshot.blocker?.timestamp ?? ''}`;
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
  renderJobResultsList(false);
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
    document.documentElement?.classList?.remove('bja-first-run-active');
    document.body?.classList?.remove('bja-first-run-active');
    showToast(res.error || '无法连接扩展后台服务', 'error');
    return;
  }
  const d = res.data;
  state.bgStateLoaded = true;
  state.profile = d.profile || { ...DEFAULT_PROFILE };
  state.rules = d.rules || state.rules;
  state.execConfig = d.execConfig || { ...DEFAULT_EXEC_CONFIG };
  state.onboarding = d.onboarding || {
    completed: false,
    completedAt: null,
    disclaimerAccepted: false,
    disclaimerAcceptedAt: null,
    guideViewed: false,
    guideViewedAt: null
  };
  state.stats = d.stats || state.stats;

  if (state.execConfig.uiTheme) {
    syncTheme(state.execConfig.uiTheme, { redrawChart: false });
  }

  firstRunGate?.sync(state.onboarding);
  renderOnboardingCard();
  renderTopHeader();
  renderExecControls();
  renderProfileForm(state.profile, false);
  renderStatsCards();
  renderJobResultsList(false);
}

async function refreshActiveTabStatus() {
  const tabId = await queryCurrentActiveTabId();
  state.activeTabId = tabId;
  if (!state.lifecyclePort && !state.lifecycleUnloading && document.visibilityState !== 'hidden') {
    await ensureLifecyclePortReady(tabId);
  } else {
    reportActiveTabToLifecyclePort(tabId);
  }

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
    state.lastJobsRenderSig = '';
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
      counts: { scanned: 0, eligible: 0, skipped: 0, sent: 0, unknown: 0, sessionSent: 0, sessionLimit: null },
      jobs: [],
      cooldown: { active: false, totalSec: 0, totalMs: 0, remainingMs: 0, remainingText: '0.0s', progress: 0 }
    };
    renderTopHeader();
    renderBlockerBanner();
    renderExecControls();
    renderJobResultsList(true);
  }
}

async function sendCommandToActiveTab(type, payload = {}) {
  const tabId = await queryCurrentActiveTabId();
  state.activeTabId = tabId;
  if (LIFECYCLE_VERIFY_COMMANDS.has(type) || !state.lifecyclePort) {
    await ensureLifecyclePortReady(tabId);
  } else {
    reportActiveTabToLifecyclePort(tabId);
  }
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
    requestAnimationFrame(() => updateTabSlider());
    showToast('已完成首次使用必读确认，全部按钮与标签页已解锁', 'ok');
  } finally {
    els.btnConfirmOnboarding.disabled = !(els.chkRiskAck.checked && els.chkGreetingAck.checked);
  }
}

async function handleMasterSwitchToggle() {
  if (state.savingMaster) return;
  if (!requireOnboardingConfirmed()) {
    els.toggleMasterSwitch.checked = false;
    return;
  }
  const desired = els.toggleMasterSwitch.checked;
  const prev = Boolean(state.execConfig.masterEnabled);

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
    els.toggleMasterSwitch.disabled = !isOnboardingConfirmed();
  }
}

async function handleScanPage() {
  if (!requireOnboardingConfirmed()) return;
  clearManualBlocker();
  els.btnScanPage.disabled = true;
  try {
    const res = await sendCommandToActiveTab(MSG.CMD_SCAN_PAGE);
    if (!res.ok) {
      const errMsg = res.error || '扫描当前页失败';
      const isChatHint =
        state.pageSnapshot.page?.pageType === PAGE_TYPES.CHAT || errMsg.includes('聊天页');

      if (res.data && typeof res.data === 'object') {
        applyExecSnapshot(res.data);
      }
      if (isChatHint) {
        // 聊天页只读同步回复，不保留上一页残留的旧职位列表误导用户
        state.lastJobsRenderSig = '';
        state.pageSnapshot = {
          ...state.pageSnapshot,
          currentJob: null,
          counts: {
            ...state.pageSnapshot.counts,
            scanned: 0,
            eligible: 0,
            skipped: 0,
            sent: 0,
            unknown: 0
          },
          jobs: []
        };
        renderJobResultsList(true);
        showToast(errMsg, 'warn');
      } else {
        showToast(errMsg, 'error');
      }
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
  if (!requireOnboardingConfirmed()) return;
  els.startConfirmBox.hidden = true;
  clearManualBlocker();
  state.dismissedBlockerTs = null;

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
      nextStep: '请点击右上角齿轮图标进入「规则设置」修正冲突项后重试。'
    });
    return;
  }

  const res = await sendCommandToActiveTab(MSG.CMD_START_EXEC);
  if (!res.ok) {
    if (res.data && typeof res.data === 'object') {
      applyExecSnapshot(res.data);
    } else {
      await refreshActiveTabStatus();
    }

    // 优先保留执行器下发的精准阻断详情（避免用笼统文案覆盖聊天页/风控/上限等精确提示）
    const preciseBlocker = state.pageSnapshot.blocker;
    if (preciseBlocker && (preciseBlocker.what || preciseBlocker.message)) {
      state.dismissedBlockerTs = null;
      renderBlockerBanner();
      renderExecControls();
      showToast(res.error || preciseBlocker.title || '自动执行未启动', 'warn');
      return;
    }

    const errMsg = res.error || '当前页面不满足自动执行条件';
    const isChatPage =
      state.pageSnapshot.page?.pageType === PAGE_TYPES.CHAT || errMsg.includes('聊天页');
    setManualBlocker({
      kind: isChatPage ? 'unsupported_page' : 'start_rejected',
      title: isChatPage ? '当前位于聊天页，无法自动打招呼' : '自动执行未启动',
      what: errMsg,
      sentStatus: '未向任何岗位发送消息',
      nextStep: isChatPage
        ? '聊天页仅支持只读检测回复率，请切换到 BOSS 直聘职位列表页（/web/geek/jobs）后再点击「开始执行」。'
        : '请确认已打开已登录的 BOSS 直聘职位列表页，并开启自动总开关后重试。'
    });
    renderExecControls();
    return;
  }
  if (res.data) {
    applyExecSnapshot(res.data);
  }
  showToast('已开始受监督自动执行', 'ok');
}

function handleStartClick() {
  if (!requireOnboardingConfirmed()) return;
  if (!state.execConfig.masterEnabled) {
    showToast('请先开启自动打招呼总开关', 'warn');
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
  if (!requireOnboardingConfirmed()) return;
  const status = state.pageSnapshot.status;
  const isPaused = status === EXEC_STATUS.PAUSED || status === EXEC_STATUS.BLOCKED;
  const cmd = isPaused ? MSG.CMD_RESUME_EXEC : MSG.CMD_PAUSE_EXEC;

  if (isPaused) {
    clearManualBlocker();
    state.dismissedBlockerTs = null;
  }
  const res = await sendCommandToActiveTab(cmd);
  if (!res.ok) {
    if (res.data && typeof res.data === 'object') {
      applyExecSnapshot(res.data);
    }
    showToast(res.error || (isPaused ? '恢复执行失败' : '暂停执行失败'), 'error');
    return;
  }
  if (res.data) applyExecSnapshot(res.data);
  showToast(isPaused ? '已重新校验并恢复执行' : '已暂停自动执行', 'info');
}

async function handleStopExec() {
  if (!requireOnboardingConfirmed()) return;
  if (state.stoppingExec) return;
  state.stoppingExec = true;
  els.btnStopExec.disabled = true;
  els.startConfirmBox.hidden = true;
  try {
    const res = await sendCommandToActiveTab(MSG.CMD_STOP_EXEC);
    if (!res.ok) {
      showToast(res.error || '停止执行失败', 'error');
      return;
    }
    if (res.data) applyExecSnapshot(res.data);
    showToast('已停止本次自动执行', 'info');
  } finally {
    state.stoppingExec = false;
    renderExecControls();
  }
}

async function handleEmergencyStop() {
  if (!requireOnboardingConfirmed()) return;
  if (state.emergencyStopping) return;
  state.emergencyStopping = true;
  els.btnEmergencyStop.disabled = true;
  els.startConfirmBox.hidden = true;
  try {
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
    showToast('已执行紧急停止：关闭总开关并中止全部活动任务', 'warn');
  } finally {
    state.emergencyStopping = false;
    renderExecControls();
  }
}

function toggleJobCardExpanded(summaryEl) {
  const jobKey = summaryEl.dataset.jobKey;
  if (!jobKey) return;
  const item = summaryEl.closest('.job-item');
  if (!item) return;

  if (state.expandedJobKeys.has(jobKey)) {
    state.expandedJobKeys.delete(jobKey);
    item.classList.remove('is-open');
    summaryEl.setAttribute('aria-expanded', 'false');
  } else {
    state.expandedJobKeys.add(jobKey);
    item.classList.add('is-open');
    summaryEl.setAttribute('aria-expanded', 'true');
  }
}

async function handleJobCardAction(event) {
  if (!requireOnboardingConfirmed()) return;
  const btn = event.target.closest('button[data-action]');
  if (btn) {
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

      const scanRes = await sendCommandToActiveTab(MSG.CMD_SCAN_PAGE);
      if (scanRes.ok && scanRes.data) {
        applyExecSnapshot(scanRes.data);
      } else {
        renderJobResultsList(true);
      }
      showToast('已将该职位加入手工排除名单', 'ok');
    }
    return;
  }

  const summaryEl = event.target.closest('.job-summary[data-action="toggle-job"]');
  if (summaryEl) {
    toggleJobCardExpanded(summaryEl);
  }
}

// ================== Tab 切换与事件绑定 ==================

function updateTabSlider() {
  const thumb = els.tabsThumb;
  const nav = els.tabsNav;
  if (!thumb || !nav) return;
  const activeBtn = els.tabBtns.find((btn) => btn.classList.contains('is-active'));
  if (!activeBtn) return;

  const left = activeBtn.offsetLeft - 3;
  const width = activeBtn.offsetWidth;
  if (width <= 0) return;
  thumb.style.width = `${width}px`;
  thumb.style.transform = `translateX(${Math.max(0, left)}px)`;
}

function switchTab(tabName, { force = false } = {}) {
  if (!els.tabPanels[tabName]) return;
  if (!force && !requireOnboardingConfirmed()) return;
  state.activeTab = tabName;

  const locked = !isOnboardingConfirmed();
  for (const btn of els.tabBtns) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.tabIndex = !locked && active ? 0 : -1;
  }
  for (const [name, panel] of Object.entries(els.tabPanels)) {
    panel.classList.toggle('is-active', name === tabName);
  }
  updateTabSlider();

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
}, 220);

const debouncedFilterLogs = debounce(() => {
  renderLogsList();
}, 150);

function bindEvents() {
  // 首次使用必读未完成时：在捕获阶段拦截所有锁定区点击并给出温和提醒
  const handleLockedZoneClick = (event) => {
    if (isOnboardingConfirmed()) return;
    if (firstRunGate && !firstRunGate.isPassed()) return;
    event.preventDefault();
    event.stopPropagation();
    promptOnboardingRequired();
  };
  for (const zone of [els.headerActions, els.tabsWrap, els.main, els.blockerBanner]) {
    zone?.addEventListener('click', handleLockedZoneClick, true);
  }

  // 顶部操作与弹窗
  els.btnToggleTheme?.addEventListener('click', handleToggleTheme);
  els.btnOpenGuide?.addEventListener('click', () => {
    if (!requireOnboardingConfirmed()) return;
    if (firstRunGate) {
      firstRunGate.openGuide();
    } else if (els.guideModal) {
      els.guideModal.hidden = false;
    }
  });
  const closeGuideModal = () => {
    if (firstRunGate?.isMandatoryGuideOpen()) return;
    if (firstRunGate) {
      firstRunGate.closeGuide();
    } else if (els.guideModal) {
      els.guideModal.hidden = true;
    }
  };
  els.btnCloseGuide?.addEventListener('click', closeGuideModal);
  els.btnGuideOk?.addEventListener('click', closeGuideModal);
  els.btnGuideGotoOptions?.addEventListener('click', () => {
    if (firstRunGate?.isMandatoryGuideOpen()) return;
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
    if (!requireOnboardingConfirmed()) return;
    chrome.runtime?.openOptionsPage?.();
  });
  els.btnRefreshAll.addEventListener('click', async () => {
    if (!requireOnboardingConfirmed()) return;
    await Promise.all([refreshBackgroundState(), refreshActiveTabStatus()]);
    if (state.activeTab === 'records') await loadRecords();
    if (state.activeTab === 'logs') await loadLogs();
    showToast('状态已刷新', 'info');
  });

  // 阻断横幅手工收起（同步清空内容脚本内存中的 blocker，防止切页/重开后复活）
  els.btnDismissBlocker.addEventListener('click', () => {
    if (!requireOnboardingConfirmed()) return;
    const hadManual = Boolean(state.manualBlocker);
    const pageBlocker = state.pageSnapshot.blocker;
    if (hadManual) {
      state.manualBlocker = null;
    }
    if (pageBlocker) {
      state.dismissedBlockerTs = pageBlocker.timestamp || Date.now();
      state.pageSnapshot.blocker = null;
      sendCommandToActiveTab(MSG.CMD_DISMISS_BLOCKER).catch(() => {});
    }
    if (hadManual || pageBlocker) {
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

  // Tab 切换（点击 + 左右方向键无障碍键盘导航）
  for (let i = 0; i < els.tabBtns.length; i++) {
    const btn = els.tabBtns[i];
    btn.tabIndex = btn.classList.contains('is-active') ? 0 : -1;
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      if (!requireOnboardingConfirmed()) return;
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const nextIdx = (i + delta + els.tabBtns.length) % els.tabBtns.length;
      const nextBtn = els.tabBtns[nextIdx];
      switchTab(nextBtn.dataset.tab);
      nextBtn.focus();
    });
  }

  // Tab 1 执行控制
  els.toggleMasterSwitch.addEventListener('change', handleMasterSwitchToggle);
  els.btnScanPage.addEventListener('click', handleScanPage);
  els.btnStartExec.addEventListener('click', handleStartClick);
  els.btnCancelStart.addEventListener('click', () => {
    if (!requireOnboardingConfirmed()) return;
    els.startConfirmBox.hidden = true;
  });
  els.btnConfirmStart.addEventListener('click', executeStartNow);
  els.btnPauseResume.addEventListener('click', handlePauseOrResume);
  els.btnStopExec.addEventListener('click', handleStopExec);
  els.btnEmergencyStop.addEventListener('click', handleEmergencyStop);

  // 5 格快捷筛选计数器与下拉框双向联动
  els.filterCounters?.addEventListener('click', (event) => {
    if (!requireOnboardingConfirmed()) return;
    const btn = event.target.closest('.fc-btn[data-filter]');
    if (!btn) return;
    const filterVal = btn.dataset.filter || 'all';
    els.filterJobStatus.value = filterVal;
    syncFilterCounterHighlight(filterVal);
    renderJobResultsList(true);
  });

  els.filterJobStatus.addEventListener('change', () => {
    if (!requireOnboardingConfirmed()) return;
    syncFilterCounterHighlight(els.filterJobStatus.value);
    renderJobResultsList(true);
  });

  els.jobResultsList.addEventListener('click', handleJobCardAction);
  els.jobResultsList.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      const summaryEl = event.target.closest('.job-summary[data-action="toggle-job"]');
      if (summaryEl) {
        event.preventDefault();
        if (!requireOnboardingConfirmed()) return;
        toggleJobCardExpanded(summaryEl);
      }
    }
  });

  // Tab 2 求职条件表单
  els.formProfile.addEventListener('submit', handleSaveProfile);
  const profileInputs = [
    els.pfAllowRemote,
    els.pfExperience,
    els.pfEducation,
    els.pfNote
  ];
  for (const input of profileInputs) {
    input.addEventListener('input', () => setProfileDirty(true));
    input.addEventListener('change', () => setProfileDirty(true));
  }

  // Tab 3 台账与回复率 + Canvas 悬停
  els.trendCanvas?.addEventListener('mousemove', handleChartMouseMove);
  els.trendCanvas?.addEventListener('mouseleave', handleChartMouseLeave);

  els.btnRefreshRecords.addEventListener('click', async () => {
    if (!requireOnboardingConfirmed()) return;
    await Promise.all([refreshStats(), loadRecords()]);
    showToast('台账与回复率统计已刷新', 'info');
  });
  for (const pill of els.recordQuickPills) {
    pill.addEventListener('click', () => {
      if (!requireOnboardingConfirmed()) return;
      els.filterRecordStatus.value = pill.dataset.recFilter || 'all';
      loadRecords();
    });
  }
  els.filterRecordStatus.addEventListener('change', () => {
    if (!requireOnboardingConfirmed()) return;
    loadRecords();
  });
  els.searchRecords.addEventListener('input', () => {
    if (!requireOnboardingConfirmed()) return;
    debouncedLoadRecords();
  });
  els.recordsList.addEventListener('change', (event) => {
    if (!requireOnboardingConfirmed()) return;
    const sel = event.target.closest('.record-status-select');
    if (sel) handleRecordStatusChange(sel);
  });

  // Tab 4 运行日志（搜索 + 快捷筛选 + 复制诊断）
  for (const pill of els.logQuickPills) {
    pill.addEventListener('click', () => {
      if (!requireOnboardingConfirmed()) return;
      els.filterLogLevel.value = pill.dataset.logFilter || 'all';
      renderLogsList();
    });
  }
  els.filterLogLevel.addEventListener('change', () => {
    if (!requireOnboardingConfirmed()) return;
    renderLogsList();
  });
  els.searchLogs.addEventListener('input', () => {
    if (!requireOnboardingConfirmed()) return;
    debouncedFilterLogs();
  });
  els.btnRefreshLogs.addEventListener('click', () => {
    if (!requireOnboardingConfirmed()) return;
    loadLogs();
  });
  els.btnExportTodayLogs?.addEventListener('click', handleExportTodayLogs);
  els.btnExportLogs.addEventListener('click', handleExportLogs);
  els.btnClearLogs.addEventListener('click', handleClearLogsOnly);
  els.logsList.addEventListener('click', (event) => {
    const copyBtn = event.target.closest('button[data-action="copy-log-detail"]');
    if (copyBtn) {
      handleCopyLogDetail(copyBtn);
    }
  });

  // 窗口缩放时重绘高清趋势图与 Segmented Control 滑块位置
  if (typeof ResizeObserver !== 'undefined' && els.tabsNav) {
    const tabResizeObserver = new ResizeObserver(() => updateTabSlider());
    tabResizeObserver.observe(els.tabsNav);
  }
  window.addEventListener(
    'resize',
    debounce(() => {
      updateTabSlider();
      if (state.activeTab === 'records') {
        drawTrendChart(state.stats?.trend7Days || []);
      }
    }, 120)
  );

  // 监听来自后台 / Content Script 的推送事件
  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_EXEC_UPDATE && message.payload) {
        applyExecSnapshot(message.payload);
      } else if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        handleConfigUpdatedEvent(message.payload);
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

  // 切回前台或重新获得焦点时：若隐藏期间 Service Worker 休眠断开了长连接，立刻自愈重连并同步页面状态
  document.addEventListener('visibilitychange', () => {
    syncExecutionWakeLock();
    if (document.visibilityState === 'visible' && !state.lifecycleUnloading) {
      ensureLifecyclePortReady(state.activeTabId)
        .then(() => refreshActiveTabStatus())
        .catch(() => {});
    }
  });
  window.addEventListener('focus', () => {
    if (!state.lifecycleUnloading && !state.lifecyclePort && document.visibilityState !== 'hidden') {
      ensureLifecyclePortReady(state.activeTabId).catch(() => {});
    }
  });
  // 侧边栏真正关闭卸载时：立刻停止定时器和重连、释放防息屏锁并主动断开端口，保障后台零延迟停机
  window.addEventListener('pagehide', () => {
    state.lifecycleUnloading = true;
    clearLifecycleTimers();
    screenWakeLock.release().catch(() => {});
    const port = state.lifecyclePort;
    state.lifecyclePort = null;
    if (port) {
      try {
        port.disconnect();
      } catch {
        // 忽略关闭时断开异常
      }
    }
  });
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

function initSidePanelFirstRunGate() {
  renderEmbeddedDisclaimer(els.guideDisclaimerSlot);
  firstRunGate = createFirstRunGate({
    guideModal: els.guideModal,
    guideBody: els.guideModalBody,
    guideModalFoot: els.guideModalFoot,
    guideTriggerBtn: els.btnOpenGuide,
    currentSurface: 'sidepanel',
    onAcceptDisclaimer: async () => {
      const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { disclaimerAccepted: true });
      if (res.ok && res.data?.onboarding) {
        state.onboarding = res.data.onboarding;
      }
      return res;
    },
    onCompleteGuide: async () => {
      const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { guideViewed: true });
      if (res.ok) {
        if (res.data?.onboarding) {
          state.onboarding = res.data.onboarding;
        }
        requestAnimationFrame(() => updateTabSlider());
        showToast('已完成免责声明与使用说明确认，欢迎正式使用', 'ok');
      }
      return res;
    }
  });
}

async function init() {
  const themeState = initTheme((resolved, pref) => {
    state.themePref = pref;
    updateThemeButtonTooltip(resolved);
    requestAnimationFrame(() => {
      if (state.activeTab === 'records') {
        drawTrendChart(state.stats?.trend7Days || []);
      }
    });
  });
  state.themePref = themeState.pref;
  updateThemeButtonTooltip(themeState.resolved);

  attachUiErrorLogger();
  helpTooltips = initHelpTooltips();
  initProfileTagInputs();
  initSidePanelFirstRunGate();
  renderVersion();
  bindEvents();
  requestAnimationFrame(() => updateTabSlider());
  state.activeTabId = await queryCurrentActiveTabId();
  connectLifecyclePort();
  await refreshBackgroundState();
  await refreshActiveTabStatus();
}

init();
