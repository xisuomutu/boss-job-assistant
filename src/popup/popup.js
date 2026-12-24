/**
 * Popup 极简弹窗逻辑（宽 320px）
 * - 动态读取 manifest 版本号
 * - 展示今日沟通、累计沟通、累计回复率、约面试数
 * - 自动总开关切换（未完成首次确认时阻断，失败自动回滚 checkbox）
 * - 一键打开侧边栏 / 规则设置页
 */

import { DEFAULT_EXEC_CONFIG, HARD_LIMITS } from '../shared/constants.js';
import { MSG, sendToBackground } from '../shared/protocol.js';

const els = {
  version: document.getElementById('popup-version'),
  statusDot: document.getElementById('pop-status-dot'),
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
  btnCloseGuide: document.getElementById('btn-close-guide'),
  btnGuideOk: document.getElementById('btn-guide-ok'),
  btnGuideOptions: document.getElementById('btn-guide-options')
};

const state = {
  execConfig: { ...DEFAULT_EXEC_CONFIG },
  stats: null,
  savingToggle: false
};

function showFeedback(text, kind = 'error') {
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
  try {
    const manifest = chrome.runtime?.getManifest?.();
    const version = manifest?.version || '';
    els.version.textContent = version ? `v${version}` : 'v-';
  } catch {
    els.version.textContent = 'v-';
  }
}

function renderSnapshot(snapshot) {
  const execConfig = snapshot?.execConfig || DEFAULT_EXEC_CONFIG;
  const stats = snapshot?.stats || {};
  const today = stats.today || {};
  const allTime = stats.allTime || {};

  state.execConfig = execConfig;
  state.stats = stats;

  const greetedToday = Number(today.greetedCount || 0);
  const dailyLimit = Number(today.dailyLimit || execConfig.dailyLimit || HARD_LIMITS.MAX_DAILY_LIMIT);
  const totalGreeted = Number(allTime.totalGreeted || 0);
  const responseRate = Number(allTime.responseRate || 0);
  const interviewCount = Number(allTime.interviewCount || 0);

  els.today.textContent = `${greetedToday} / ${dailyLimit}`;
  els.total.textContent = String(totalGreeted);
  els.replyRate.textContent = `${responseRate.toFixed(1)}%`;
  els.interview.textContent = String(interviewCount);

  const onboardingReady = Boolean(execConfig.riskAcknowledged && execConfig.bossGreetingConfirmed);
  const masterOn = Boolean(execConfig.masterEnabled) && onboardingReady;

  els.masterToggle.checked = masterOn;
  els.statusDot.classList.toggle('is-on', masterOn);
  els.onboardingWarn.hidden = onboardingReady;

  if (!onboardingReady) {
    els.masterDesc.textContent = '需先到侧边栏完成首次安全确认';
  } else if (masterOn) {
    els.masterDesc.textContent = `已开启 · 冷却 ${Number(execConfig.minIntervalSec).toFixed(1)}~${Number(execConfig.maxIntervalSec).toFixed(1)}s`;
  } else {
    els.masterDesc.textContent = '当前已关闭 · 开启后可在侧边栏启动';
  }
}

async function loadSnapshot() {
  const res = await sendToBackground(MSG.GET_STATE_SNAPSHOT);
  if (!res.ok) {
    showFeedback(res.error || '加载后台状态失败', 'error');
    return;
  }
  showFeedback('');
  renderSnapshot(res.data);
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
      stats: res.data?.stats || state.stats
    });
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
  els.masterToggle.addEventListener('change', handleMasterToggleChange);
  els.btnOpenSidePanel.addEventListener('click', handleOpenSidePanel);
  els.btnOpenOptions.addEventListener('click', handleOpenOptions);

  const closeGuide = () => {
    if (els.guideModal) els.guideModal.hidden = true;
  };
  els.btnOpenGuide?.addEventListener('click', () => {
    if (els.guideModal) els.guideModal.hidden = false;
  });
  els.btnCloseGuide?.addEventListener('click', closeGuide);
  els.btnGuideOk?.addEventListener('click', closeGuide);
  els.btnGuideOptions?.addEventListener('click', () => {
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
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === MSG.EVT_CONFIG_UPDATED) {
        loadSnapshot();
      }
    });
  }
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

attachPopupErrorLogger();
renderVersion();
bindEvents();
loadSnapshot();
