/**
 * Popup 快捷弹窗逻辑（Apple HIG 风格）
 * - 接入统一深浅主题（initTheme / applyTheme / getNextTheme）与跨端实时同步
 * - 自动探测运行中或当前活动 BOSS 标签页，展示实时运行态迷你控台（1 位小数倒计时、进度条、暂停/恢复、急停）
 * - 实时监听 MSG.EVT_EXEC_UPDATE 与 MSG.EVT_CONFIG_UPDATED
 * - 保留核心统计指标、总开关首次确认拦截、简明使用说明弹窗（含顶部重要提醒与底部免责声明）与错误日志捕获
 * - 纯 textContent 更新（零 XSS）、零内联事件（MV3 CSP）
 */

import {
  DEFAULT_EXEC_CONFIG,
  EXEC_STATUS,
  EXEC_STATUS_LABELS,
  HARD_LIMITS
} from '../shared/constants.js';
import { MSG, sendToBackground, sendToTab } from '../shared/protocol.js';
import {
  applyTheme,
  createFirstRunGate,
  createToastController,
  getNextTheme,
  initTheme,
  renderEmbeddedDisclaimer
} from '../shared/ui-kit.js';
import { clamp, formatCountdownSec } from '../shared/utils.js';

const ACTIVE_RUN_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING
]);

const LIVE_CONSOLE_STATUSES = new Set([
  EXEC_STATUS.RUNNING,
  EXEC_STATUS.COOLDOWN,
  EXEC_STATUS.SCROLLING,
  EXEC_STATUS.PAUSED,
  EXEC_STATUS.BLOCKED
]);

const els = {
  version: document.getElementById('popup-version'),
  statusDot: document.getElementById('pop-status-dot'),
  btnToggleTheme: document.getElementById('btn-toggle-theme'),

  liveConsole: document.getElementById('pop-live-console'),
  liveStatus: document.getElementById('pop-live-status'),
  liveProgressText: document.getElementById('pop-live-progress-text'),
  liveBar: document.getElementById('pop-live-bar'),
  liveSub: document.getElementById('pop-live-sub'),
  btnLivePauseResume: document.getElementById('btn-live-pause-resume'),
  btnLiveEstop: document.getElementById('btn-live-estop'),

  today: document.getElementById('pop-today'),
  total: document.getElementById('pop-total'),
  replyRate: document.getElementById('pop-reply-rate'),
  interview: document.getElementById('pop-interview'),
  masterDesc: document.getElementById('pop-master-desc'),
  masterToggle: document.getElementById('pop-master-toggle'),
  onboardingWarn: document.getElementById('pop-onboarding-warn'),
  feedback: document.getElementById('pop-feedback'),
  btnOpenSidePanel: document.getElementById('btn-open-sidepanel'),
  btnOpenOptions: document.getElementById('btn-open-options'),

  btnOpenGuide: document.getElementById('btn-open-guide'),
  guideModal: document.getElementById('pop-guide-modal'),
  guideBody: document.getElementById('pop-guide-body'),
  guideDisclaimerSlot: document.getElementById('pop-guide-disclaimer-slot'),
  guideModalFoot: document.getElementById('pop-guide-foot'),
  btnCloseGuide: document.getElementById('btn-close-guide'),
  btnGuideOk: document.getElementById('btn-guide-ok'),
  btnGuideOptions: document.getElementById('btn-guide-options'),
  toastContainer: document.getElementById('pop-toast-container')
};

const showToast = createToastController(els.toastContainer);

const state = {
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
  session: null,
  liveTabId: null,
  pageSnapshot: null,
  lastLiveUpdatedAt: 0,
  savingToggle: false,
  savingTheme: false,
  liveActionPending: false,
  probeSeq: 0
};

let firstRunGate = null;

function syncModalExpandedState() {
  const gateActive = firstRunGate ? !firstRunGate.isPassed() : false;
  const guideOpen = Boolean(els.guideModal && !els.guideModal.hidden);
  document.body?.classList?.toggle('is-modal-expanded', gateActive || guideOpen);
}

function syncThemeButton(resolved) {
  if (!els.btnToggleTheme) return;
  const isDark = resolved === 'dark';
  const label = isDark ? '切换浅色模式' : '切换深色模式';
  els.btnToggleTheme.title = label;
  els.btnToggleTheme.setAttribute('aria-label', label);
  els.btnToggleTheme.setAttribute('aria-pressed', String(isDark));
}

function showFeedback(text, kind = 'error') {
  if (!els.feedback) return;
  if (!text) {
    els.feedback.hidden = true;
    els.feedback.textContent = '';
    els.feedback.className = 'pop-feedback';
    return;
  }
  els.feedback.hidden = false;
  els.feedback.textContent = text;
  els.feedback.className = `pop-feedback ${kind === 'ok' ? 'is-ok' : 'is-error'}`;
}

function renderVersion() {
  if (!els.version) return;
  try {
    const manifest = chrome.runtime?.getManifest?.();
    const version = manifest?.version || '';
    els.version.textContent = version ? `v${version}` : 'v-';
  } catch {
    els.version.textContent = 'v-';
  }
}

function renderMetrics(stats, execConfig = state.execConfig) {
  const safeStats = stats || {};
  const today = safeStats.today || {};
  const allTime = safeStats.allTime || {};

  const greetedToday = Number(today.greetedCount || 0);
  const dailyLimit = Number(
    today.dailyLimit || execConfig?.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT
  );
  const totalGreeted = Number(allTime.totalGreeted || 0);
  const responseRate = Number(allTime.responseRate || 0);
  const interviewCount = Number(allTime.interviewCount || 0);

  els.today.textContent = `${greetedToday} / ${dailyLimit}`;
  els.total.textContent = String(totalGreeted);
  els.replyRate.textContent = `${responseRate.toFixed(1)}%`;
  els.interview.textContent = String(interviewCount);
}

function renderStatusDot() {
  if (!els.statusDot) return;
  const execConfig = state.execConfig || DEFAULT_EXEC_CONFIG;
  const onboardingReady = Boolean(
    execConfig.riskAcknowledged && execConfig.bossGreetingConfirmed
  );
  const masterOn = Boolean(execConfig.masterEnabled) && onboardingReady;

  const pageStatus = state.pageSnapshot?.status || null;
  const sessionStatus = state.session?.status || null;

  const isRunning =
    ACTIVE_RUN_STATUSES.has(pageStatus) ||
    (!pageStatus && Boolean(state.session) && (ACTIVE_RUN_STATUSES.has(sessionStatus) || !sessionStatus));
  const isBlocked = pageStatus === EXEC_STATUS.BLOCKED;
  const isPaused = pageStatus === EXEC_STATUS.PAUSED;

  els.statusDot.classList.toggle('is-running', isRunning);
  els.statusDot.classList.toggle('is-blocked', !isRunning && isBlocked);
  els.statusDot.classList.toggle('is-paused', !isRunning && !isBlocked && isPaused);
  els.statusDot.classList.toggle('is-on', !isRunning && !isBlocked && !isPaused && masterOn);
}

function renderLiveConsole() {
  if (!els.liveConsole) return;
  const snap = state.pageSnapshot;
  const status = snap?.status || null;

  if (!snap || !LIVE_CONSOLE_STATUSES.has(status)) {
    els.liveConsole.hidden = true;
    els.liveConsole.classList.remove('is-paused', 'is-blocked');
    renderStatusDot();
    return;
  }

  const isPaused = status === EXEC_STATUS.PAUSED;
  const isBlocked = status === EXEC_STATUS.BLOCKED;
  const isCooldown = status === EXEC_STATUS.COOLDOWN;

  els.liveConsole.hidden = false;
  els.liveConsole.classList.toggle('is-paused', isPaused);
  els.liveConsole.classList.toggle('is-blocked', isBlocked);

  // 状态主文案（含 1 位小数冷却倒计时）
  const cooldown = snap.cooldown || {};
  let statusText = EXEC_STATUS_LABELS[status] || '自动执行中';
  if (isCooldown) {
    const remainText =
      cooldown.remainingText || formatCountdownSec(cooldown.remainingMs || 0);
    statusText = `随机冷却中 ${remainText}`;
  } else if (isPaused) {
    statusText = '已暂停执行';
  } else if (isBlocked) {
    statusText = '异常熔断已暂停';
  }
  els.liveStatus.textContent = statusText;

  // 本次已发进度
  const counts = snap.counts || {};
  const sessionSent = Number(counts.sessionSent ?? counts.sent ?? 0);
  const sessionLimit = Number(
    counts.sessionLimit || state.execConfig?.sessionLimit || HARD_LIMITS.MAX_SESSION_LIMIT
  );
  els.liveProgressText.textContent = `本次已发 ${sessionSent} / ${sessionLimit}`;

  // 实时微进度条
  const sessionPct =
    sessionLimit > 0 ? clamp(Math.round((sessionSent / sessionLimit) * 100), 0, 100, 0) : 0;
  let barWidth = 0;
  if (isCooldown) {
    const cdPct = Number(cooldown.progress);
    barWidth = Number.isFinite(cdPct) ? clamp(cdPct, 4, 100, 4) : 4;
  } else if (isBlocked) {
    barWidth = 100;
  } else if (isPaused) {
    barWidth = Math.max(15, sessionPct);
  } else if (status === EXEC_STATUS.SCROLLING) {
    barWidth = Math.max(24, sessionPct);
  } else {
    barWidth = sessionSent > 0 ? Math.max(12, sessionPct) : 32;
  }

  els.liveBar.style.width = `${barWidth}%`;

  // 精简副信息（熔断原因或当前处理岗位）
  let subText = '';
  if (isBlocked && (snap.blocker?.what || snap.blocker?.title)) {
    subText = snap.blocker.what || snap.blocker.title;
  } else if (snap.currentJob?.title) {
    const companyPart = snap.currentJob.company ? ` · ${snap.currentJob.company}` : '';
    subText = `当前：${snap.currentJob.title}${companyPart}`;
  }
  if (subText) {
    els.liveSub.hidden = false;
    els.liveSub.textContent = subText;
  } else {
    els.liveSub.hidden = true;
    els.liveSub.textContent = '';
  }

  // 暂停 / 恢复按钮状态
  const showResume = isPaused || isBlocked;
  els.btnLivePauseResume.textContent = showResume ? '恢复' : '暂停';
  els.btnLivePauseResume.className = showResume
    ? 'btn btn-soft btn-xs'
    : 'btn btn-secondary btn-xs';
  els.btnLivePauseResume.disabled = state.liveActionPending;
  els.btnLiveEstop.disabled = state.liveActionPending;

  renderStatusDot();
}

function applyPageSnapshot(snap, tabId = null) {
  if (!snap || typeof snap !== 'object') return;
  const incomingTs = Number(snap.updatedAt || 0);
  if (incomingTs > 0 && state.lastLiveUpdatedAt > 0 && incomingTs < state.lastLiveUpdatedAt) {
    return;
  }
  if (incomingTs > 0) {
    state.lastLiveUpdatedAt = incomingTs;
  }
  if (typeof tabId === 'number') {
    state.liveTabId = tabId;
  }

  const prevWasLive = LIVE_CONSOLE_STATUSES.has(state.pageSnapshot?.status);
  state.pageSnapshot = snap;

  if (snap.stats) {
    state.stats = snap.stats;
    renderMetrics(snap.stats, state.execConfig);
  }

  const nowIsLive = LIVE_CONSOLE_STATUSES.has(snap.status);
  if (!nowIsLive && prevWasLive) {
    state.session = null;
  }

  renderLiveConsole();
}

function renderSnapshot(snapshot) {
  const execConfig = { ...DEFAULT_EXEC_CONFIG, ...(snapshot?.execConfig || {}) };
  const stats = snapshot?.stats || state.stats || {};

  state.execConfig = execConfig;
  state.stats = stats;
  if (Object.prototype.hasOwnProperty.call(snapshot || {}, 'session')) {
    state.session = snapshot.session || null;
  }
  if (snapshot?.onboarding && typeof snapshot.onboarding === 'object') {
    state.onboarding = { ...state.onboarding, ...snapshot.onboarding };
    if (firstRunGate) {
      firstRunGate.sync(state.onboarding);
      syncModalExpandedState();
    }
  }

  const resolvedTheme = applyTheme(execConfig.uiTheme);
  syncThemeButton(resolvedTheme);

  renderMetrics(stats, execConfig);

  const onboardingReady = Boolean(execConfig.riskAcknowledged && execConfig.bossGreetingConfirmed);
  const masterOn = Boolean(execConfig.masterEnabled) && onboardingReady;

  els.masterToggle.checked = masterOn;
  els.onboardingWarn.hidden = onboardingReady;

  if (!onboardingReady) {
    els.masterDesc.textContent = '需先到侧边栏完成首次安全确认';
  } else if (masterOn) {
    els.masterDesc.textContent = `已开启 · 冷却 ${Number(execConfig.minIntervalSec).toFixed(1)}~${Number(execConfig.maxIntervalSec).toFixed(1)}s`;
  } else {
    els.masterDesc.textContent = '当前已关闭 · 开启后可在侧边栏启动';
  }

  renderStatusDot();
}

async function queryActiveTabId() {
  try {
    if (!chrome.tabs?.query) return null;
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabId = tabs?.[0]?.id;
    return typeof tabId === 'number' ? tabId : null;
  } catch {
    return null;
  }
}

async function probeLiveTabStatus(session) {
  const mySeq = ++state.probeSeq;
  const candidateIds = [];

  if (typeof session?.tabId === 'number') {
    candidateIds.push(session.tabId);
  }
  const activeTabId = await queryActiveTabId();
  if (typeof activeTabId === 'number' && !candidateIds.includes(activeTabId)) {
    candidateIds.push(activeTabId);
  }

  if (mySeq !== state.probeSeq) return;

  if (candidateIds.length === 0) {
    state.pageSnapshot = null;
    state.liveTabId = null;
    renderLiveConsole();
    return;
  }

  let fallbackResult = null;
  for (const tabId of candidateIds) {
    const res = await sendToTab(tabId, MSG.CMD_GET_PAGE_STATUS);
    if (mySeq !== state.probeSeq) return;
    if (res?.ok && res.data) {
      if (LIVE_CONSOLE_STATUSES.has(res.data.status)) {
        applyPageSnapshot(res.data, tabId);
        return;
      }
      if (!fallbackResult) {
        fallbackResult = { data: res.data, tabId };
      }
    }
  }

  if (mySeq !== state.probeSeq) return;

  if (fallbackResult) {
    applyPageSnapshot(fallbackResult.data, fallbackResult.tabId);
  } else {
    state.pageSnapshot = null;
    state.liveTabId = null;
    renderLiveConsole();
  }
}

async function loadSnapshot({ skipProbe = false, clearFeedback = true } = {}) {
  const res = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
  if (!res.ok) {
    document.documentElement?.classList?.remove('bja-first-run-active');
    document.body?.classList?.remove('bja-first-run-active');
    showFeedback(res.error || '加载后台状态失败', 'error');
    return;
  }
  if (clearFeedback) {
    showFeedback('');
  }
  renderSnapshot(res.data);
  if (!skipProbe) {
    await probeLiveTabStatus(res.data?.session || null);
  }
}

async function handleToggleTheme() {
  if (state.savingTheme) return;
  const prevPref =
    state.execConfig?.uiTheme || document.documentElement?.dataset?.themePref || 'light';
  const nextTheme = getNextTheme(prevPref);

  state.savingTheme = true;
  if (els.btnToggleTheme) els.btnToggleTheme.disabled = true;

  const resolved = applyTheme(nextTheme);
  state.execConfig = { ...state.execConfig, uiTheme: nextTheme };
  syncThemeButton(resolved);

  try {
    const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, { uiTheme: nextTheme });
    if (!res.ok) {
      const rollbackResolved = applyTheme(prevPref);
      state.execConfig = { ...state.execConfig, uiTheme: prevPref };
      syncThemeButton(rollbackResolved);
      showFeedback(res.error || '保存主题设置失败', 'error');
      return;
    }
    if (res.data?.execConfig) {
      state.execConfig = { ...state.execConfig, ...res.data.execConfig };
      const synced = applyTheme(state.execConfig.uiTheme);
      syncThemeButton(synced);
    }
  } catch (err) {
    const rollbackResolved = applyTheme(prevPref);
    state.execConfig = { ...state.execConfig, uiTheme: prevPref };
    syncThemeButton(rollbackResolved);
    showFeedback(err?.message || '切换主题时发生异常', 'error');
  } finally {
    state.savingTheme = false;
    if (els.btnToggleTheme) els.btnToggleTheme.disabled = false;
  }
}

async function handleLivePauseResume() {
  if (state.liveActionPending) return;
  const currentStatus = state.pageSnapshot?.status;
  if (!LIVE_CONSOLE_STATUSES.has(currentStatus)) return;

  let targetTabId =
    typeof state.liveTabId === 'number'
      ? state.liveTabId
      : typeof state.session?.tabId === 'number'
        ? state.session.tabId
        : null;

  if (targetTabId === null) {
    targetTabId = await queryActiveTabId();
  }
  if (typeof targetTabId !== 'number') {
    showFeedback('未找到正在运行的 BOSS 标签页，请打开侧边栏操作', 'error');
    return;
  }

  const isResume =
    currentStatus === EXEC_STATUS.PAUSED || currentStatus === EXEC_STATUS.BLOCKED;
  state.liveActionPending = true;
  els.btnLivePauseResume.disabled = true;
  els.btnLiveEstop.disabled = true;
  showFeedback('');

  try {
    const res = isResume
      ? await sendToTab(targetTabId, MSG.CMD_RESUME_EXEC)
      : await sendToTab(targetTabId, MSG.CMD_PAUSE_EXEC, {
          reason: '用户在快捷弹窗中点击暂停执行'
        });

    if (!res.ok) {
      showFeedback(res.error || (isResume ? '恢复执行失败' : '暂停执行失败'), 'error');
      return;
    }
    if (res.data) {
      applyPageSnapshot(res.data, targetTabId);
    }
    showFeedback(isResume ? '已恢复受监督自动执行' : '已暂停自动执行', 'ok');
  } catch (err) {
    showFeedback(err?.message || '执行控制指令异常', 'error');
  } finally {
    state.liveActionPending = false;
    renderLiveConsole();
  }
}

async function handleLiveEmergencyStop() {
  if (state.liveActionPending) return;
  state.liveActionPending = true;
  els.btnLivePauseResume.disabled = true;
  els.btnLiveEstop.disabled = true;
  showFeedback('');

  try {
    const res = await sendToBackground(MSG.CMD_EMERGENCY_STOP);
    if (!res.ok) {
      showFeedback(res.error || '紧急停止失败，请重试或直接关闭 BOSS 页面', 'error');
      return;
    }
    state.probeSeq += 1;
    state.pageSnapshot = null;
    state.session = null;
    state.lastLiveUpdatedAt = Date.now();
    renderLiveConsole();
    renderSnapshot({
      execConfig: res.data?.execConfig || { ...state.execConfig, masterEnabled: false },
      stats: state.stats,
      session: null
    });
    showFeedback('已触发紧急停止，总开关已关闭', 'ok');
  } catch (err) {
    showFeedback(err?.message || '紧急停止时发生异常', 'error');
  } finally {
    state.liveActionPending = false;
    renderLiveConsole();
  }
}

async function handleMasterToggleChange() {
  if (state.savingToggle) return;
  const desired = els.masterToggle.checked;
  const prev = Boolean(state.execConfig?.masterEnabled);
  const onboardingReady = Boolean(
    state.execConfig?.riskAcknowledged && state.execConfig?.bossGreetingConfirmed
  );

  if (desired && !onboardingReady) {
    els.masterToggle.checked = false;
    els.onboardingWarn.hidden = false;
    showFeedback('请先点击下方「打开侧边栏」完成风险告知与默认招呼语确认', 'error');
    return;
  }

  state.savingToggle = true;
  els.masterToggle.disabled = true;
  showFeedback('');

  try {
    const res = await sendToBackground(MSG.SAVE_EXEC_CONFIG, {
      masterEnabled: desired
    });
    if (!res.ok) {
      els.masterToggle.checked = prev;
      showFeedback(res.error || '切换自动总开关失败', 'error');
      return;
    }
    renderSnapshot({
      execConfig: res.data?.execConfig || { ...state.execConfig, masterEnabled: desired },
      stats: res.data?.stats || state.stats,
      session: desired ? state.session : null
    });
    if (!desired) {
      state.probeSeq += 1;
      state.pageSnapshot = null;
      renderLiveConsole();
    }
    showFeedback(desired ? '已开启自动打招呼总开关' : '已关闭自动打招呼总开关', 'ok');
  } catch (err) {
    els.masterToggle.checked = prev;
    showFeedback(err?.message || '切换总开关时发生异常', 'error');
  } finally {
    state.savingToggle = false;
    els.masterToggle.disabled = false;
  }
}

async function handleOpenSidePanel() {
  showFeedback('');
  try {
    if (!chrome.sidePanel?.open) {
      showFeedback('当前浏览器版本不支持自动打开侧边栏，请从浏览器侧边栏图标打开', 'error');
      return;
    }
    const win = await chrome.windows.getLastFocused();
    if (typeof win?.id !== 'number') {
      showFeedback('未检测到活动浏览器窗口', 'error');
      return;
    }
    await chrome.sidePanel.open({ windowId: win.id });
    window.close();
  } catch (err) {
    showFeedback(err?.message || '打开侧边栏失败，请重试', 'error');
  }
}

function handleOpenOptions() {
  if (chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
}

function bindEvents() {
  els.btnToggleTheme?.addEventListener('click', handleToggleTheme);
  els.btnLivePauseResume?.addEventListener('click', handleLivePauseResume);
  els.btnLiveEstop?.addEventListener('click', handleLiveEmergencyStop);
  els.masterToggle.addEventListener('change', handleMasterToggleChange);
  els.btnOpenSidePanel.addEventListener('click', handleOpenSidePanel);
  els.btnOpenOptions.addEventListener('click', handleOpenOptions);

  const closeGuide = () => {
    if (!firstRunGate || firstRunGate.isMandatoryGuideOpen()) return;
    firstRunGate.closeGuide();
    syncModalExpandedState();
  };
  els.btnOpenGuide?.addEventListener('click', () => {
    firstRunGate?.openGuide();
    syncModalExpandedState();
  });
  els.btnCloseGuide?.addEventListener('click', closeGuide);
  els.btnGuideOk?.addEventListener('click', closeGuide);
  els.btnGuideOptions?.addEventListener('click', () => {
    if (firstRunGate?.isMandatoryGuideOpen()) return;
    closeGuide();
    handleOpenOptions();
  });
  els.guideModal?.addEventListener('click', (event) => {
    if (event.target === els.guideModal) closeGuide();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.guideModal && !els.guideModal.hidden) {
      closeGuide();
    }
  });

  if (chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (message?.type === MSG.EVT_EXEC_UPDATE && message.payload) {
        const senderTabId = typeof sender?.tab?.id === 'number' ? sender.tab.id : null;
        if (
          state.liveTabId === null ||
          senderTabId === null ||
          senderTabId === state.liveTabId ||
          LIVE_CONSOLE_STATUSES.has(message.payload.status)
        ) {
          state.probeSeq += 1;
          applyPageSnapshot(message.payload, senderTabId);
        }
        return;
      }

      if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        const payload = message.payload || {};
        if (payload.execConfig?.uiTheme) {
          state.execConfig = { ...state.execConfig, ...payload.execConfig };
          const resolved = applyTheme(state.execConfig.uiTheme);
          syncThemeButton(resolved);
        }
        if (payload.onboarding && typeof payload.onboarding === 'object') {
          state.onboarding = { ...state.onboarding, ...payload.onboarding };
          firstRunGate?.sync(state.onboarding);
          syncModalExpandedState();
        }
        if (payload.reason === 'ui_theme_changed') {
          return;
        }
        if (payload.reason === 'onboarding_updated') {
          if (payload.execConfig) {
            renderSnapshot({
              execConfig: payload.execConfig,
              stats: state.stats,
              onboarding: state.onboarding
            });
          }
          return;
        }
        if (payload.reason === 'emergency_stop') {
          state.probeSeq += 1;
          state.pageSnapshot = null;
          state.session = null;
          renderLiveConsole();
        }
        loadSnapshot({
          skipProbe: !payload.invalidateSession || payload.reason === 'emergency_stop',
          clearFeedback: false
        });
      }
    });
  }
}

function initFirstRunGate() {
  if (els.guideDisclaimerSlot) {
    renderEmbeddedDisclaimer(els.guideDisclaimerSlot);
  }
  firstRunGate = createFirstRunGate({
    guideModal: els.guideModal,
    guideBody: els.guideBody,
    guideModalFoot: els.guideModalFoot,
    guideTriggerBtn: els.btnOpenGuide,
    currentSurface: 'popup',
    onAcceptDisclaimer: async () => {
      const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { disclaimerAccepted: true });
      if (res.ok && res.data?.onboarding) {
        state.onboarding = { ...state.onboarding, ...res.data.onboarding };
      }
      return res;
    },
    onCompleteGuide: async () => {
      const res = await sendToBackground(MSG.UPDATE_ONBOARDING, { guideViewed: true });
      if (res.ok) {
        state.onboarding = {
          ...state.onboarding,
          ...(res.data?.onboarding || { disclaimerAccepted: true, guideViewed: true })
        };
        showToast('已完成免责声明与使用说明确认，欢迎正式使用', 'ok');
        setTimeout(() => syncModalExpandedState(), 0);
      }
      return res;
    },
    onOpenGuide: () => {
      document.body?.classList?.add('is-modal-expanded');
    }
  });
}

function attachPopupErrorLogger() {
  let lastLoggedAt = 0;
  const report = (eventName, err) => {
    const now = Date.now();
    if (now - lastLoggedAt < 2000) return;
    lastLoggedAt = now;
    sendToBackground(MSG.APPEND_LOG, {
      level: 'error',
      event: eventName,
      reason: err?.message || String(err || '弹窗运行异常'),
      detail: { stack: String(err?.stack || '').slice(0, 400) }
    }).catch(() => {});
  };
  window.addEventListener('error', (ev) => {
    report('popup_uncaught_error', ev?.error || new Error(ev?.message || '弹窗脚本错误'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev?.reason;
    report(
      'popup_unhandled_rejection',
      reason instanceof Error ? reason : new Error(String(reason || '弹窗异步异常'))
    );
  });
}

const initialTheme = initTheme((resolved) => {
  syncThemeButton(resolved);
});
syncThemeButton(initialTheme.resolved);

attachPopupErrorLogger();
renderVersion();
initFirstRunGate();
bindEvents();
loadSnapshot();
