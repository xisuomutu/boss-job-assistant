/**
 * 全端共享前端 UI 工具库（零依赖、纯 DOM textContent、严格符合 MV3 CSP）
 * 提供：主题解析与防闪白初始化、防溢出 ? 悬停提示、Tag 胶囊输入器、Toast 控制器
 */

import { UI_THEMES } from './constants.js';
import { clamp, parseKeywordList } from './utils.js';

export const THEME_STORAGE_KEY = 'bja_ui_theme';
export const FIRST_RUN_CACHE_KEY = 'bja_first_run_passed';
export const FIRST_RUN_ACTIVE_CLASS = 'bja-first-run-active';

function normalizeThemePref(pref) {
  return UI_THEMES.includes(pref) ? pref : 'light';
}

function getSystemPrefersDark() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  } catch {
    return false;
  }
}

/**
 * 将主题偏好（'light' | 'dark' | 'system'）解析为实际主题（'light' | 'dark'）
 */
export function resolveEffectiveTheme(pref = 'light') {
  const normalized = normalizeThemePref(pref);
  if (normalized === 'dark') return 'dark';
  if (normalized === 'light') return 'light';
  return getSystemPrefersDark() ? 'dark' : 'light';
}

/**
 * 应用主题到 document.documentElement 并安全写入 localStorage（防首帧闪白）
 * 返回实际生效主题 'light' | 'dark'
 */
export function applyTheme(pref = 'light') {
  const normalized = normalizeThemePref(pref);
  const resolved = resolveEffectiveTheme(normalized);

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = normalized;
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    }
  } catch {
    // 忽略无 localStorage 或受限环境
  }

  return resolved;
}

/**
 * 页面启动时立即从 localStorage 预渲染主题避免闪白，并监听系统配色变更
 * 返回：{ pref, resolved, dispose }
 */
export function initTheme(onChange) {
  let cachedPref = 'light';
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(THEME_STORAGE_KEY);
      if (raw) cachedPref = normalizeThemePref(raw);
    }
  } catch {
    // 忽略读取失败
  }

  const initialResolved = applyTheme(cachedPref);

  let mediaQuery = null;
  const handleMediaChange = () => {
    const currentPref =
      (typeof document !== 'undefined' && document.documentElement?.dataset?.themePref) ||
      cachedPref;
    if (currentPref === 'system') {
      const nextResolved = applyTheme('system');
      if (typeof onChange === 'function') {
        onChange(nextResolved, 'system');
      }
    }
  };

  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(handleMediaChange);
      }
    }
  } catch {
    mediaQuery = null;
  }

  function dispose() {
    if (!mediaQuery) return;
    try {
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      } else if (typeof mediaQuery.removeListener === 'function') {
        mediaQuery.removeListener(handleMediaChange);
      }
    } catch {
      // 忽略清理异常
    }
  }

  return { pref: cachedPref, resolved: initialResolved, dispose };
}

let activeThemeTransitionSeq = 0;
let pendingThemeTargetResolved = null;

/**
 * 同步切换主题并可选播放覆盖全视口的径向扩散动画（View Transitions API）
 * - 切换瞬间通过 is-theme-switching 临时关闭局部元素过渡，消除粘性毛玻璃栏等区域的滞后感
 * - 支持 prefers-reduced-motion 与旧版浏览器无动画安全降级（仍保证零局部延迟）
 */
export function applyThemeWithTransition(
  pref = 'light',
  { triggerEl = null, animate = true, durationMs = 420, onApplied = null } = {}
) {
  const normalized = normalizeThemePref(pref);
  const nextResolved = resolveEffectiveTheme(normalized);
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const prevResolved = root?.dataset?.theme || null;

  const performApply = () => {
    const resolved = applyTheme(normalized);
    if (typeof onApplied === 'function') {
      onApplied(resolved, normalized);
    }
    return resolved;
  };

  // 若已有指向同一目标主题的动画正在执行，避免并发广播重复打断
  if (pendingThemeTargetResolved && pendingThemeTargetResolved === nextResolved) {
    return nextResolved;
  }

  let reducedMotion = false;
  try {
    reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    reducedMotion = false;
  }

  const shouldChange = prevResolved !== null && prevResolved !== nextResolved;
  const canViewTransition =
    Boolean(animate) &&
    !reducedMotion &&
    shouldChange &&
    Boolean(root) &&
    typeof document !== 'undefined' &&
    typeof document.startViewTransition === 'function' &&
    typeof root.animate === 'function';

  if (!canViewTransition) {
    if (root && shouldChange) {
      root.classList?.add?.('is-theme-switching');
      performApply();
      void root.offsetHeight;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          root.classList?.remove?.('is-theme-switching');
        });
      } else {
        root.classList?.remove?.('is-theme-switching');
      }
    } else {
      performApply();
    }
    return nextResolved;
  }

  const vw = Math.max(1, Number(window?.innerWidth) || 380);
  const vh = Math.max(1, Number(window?.innerHeight) || 640);
  let x = vw - 56;
  let y = 24;
  if (triggerEl && typeof triggerEl.getBoundingClientRect === 'function') {
    const rect = triggerEl.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    }
  }
  const endRadius = Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y)) + 4;

  activeThemeTransitionSeq += 1;
  const mySeq = activeThemeTransitionSeq;
  pendingThemeTargetResolved = nextResolved;
  root.classList?.add?.('is-theme-switching', 'is-theme-transitioning');

  try {
    const transition = document.startViewTransition(() => {
      performApply();
      void root.offsetHeight;
    });

    Promise.resolve(transition?.ready)
      .then(() => {
        if (mySeq !== activeThemeTransitionSeq) return;
        root.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${endRadius}px at ${x}px ${y}px)`
            ]
          },
          {
            duration: Math.max(160, Number(durationMs) || 420),
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      })
      .catch(() => {});

    Promise.resolve(transition?.finished)
      .catch(() => {})
      .finally(() => {
        if (mySeq === activeThemeTransitionSeq) {
          pendingThemeTargetResolved = null;
          root.classList?.remove?.('is-theme-switching', 'is-theme-transitioning');
        }
      });
  } catch {
    if (mySeq === activeThemeTransitionSeq) {
      pendingThemeTargetResolved = null;
      root.classList?.remove?.('is-theme-switching', 'is-theme-transitioning');
    }
    performApply();
  }

  return nextResolved;
}

/**
 * 在亮色与暗色之间切换（若当前为 'system' 则切换到与当前实际生效色相反的主题）
 */
export function getNextTheme(currentPref = 'light') {
  const effective = resolveEffectiveTheme(currentPref);
  return effective === 'dark' ? 'light' : 'dark';
}

let activeHelpTooltipHandle = null;

/**
 * 统一防溢出 ? 悬停/聚焦/点击提示浮层（纯 textContent 零 XSS，自动四边避让，防误勾 checkbox）
 */
export function initHelpTooltips() {
  if (typeof document === 'undefined' || !document.body) {
    return { hide() {}, dispose() {} };
  }
  if (activeHelpTooltipHandle) {
    return activeHelpTooltipHandle;
  }

  const popover = document.createElement('div');
  popover.className = 'help-tooltip-popover';
  popover.setAttribute('role', 'tooltip');
  popover.hidden = true;
  document.body.appendChild(popover);

  let activeTrigger = null;

  function hidePopover() {
    activeTrigger = null;
    popover.hidden = true;
    popover.textContent = '';
  }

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

  const onMouseOver = (event) => {
    const trigger = event.target?.closest?.('.help-tip[data-tip]');
    if (trigger && trigger !== activeTrigger) {
      showPopover(trigger);
    }
  };

  const onMouseOut = (event) => {
    if (!activeTrigger) return;
    const fromTrigger = event.target?.closest?.('.help-tip[data-tip]');
    if (!fromTrigger || fromTrigger !== activeTrigger) return;
    const toTrigger = event.relatedTarget?.closest?.('.help-tip[data-tip]');
    if (toTrigger === activeTrigger) return;
    if (document.activeElement !== activeTrigger) {
      hidePopover();
    }
  };

  const onFocusIn = (event) => {
    const trigger = event.target?.closest?.('.help-tip[data-tip]');
    if (trigger) {
      showPopover(trigger);
    }
  };

  const onFocusOut = (event) => {
    if (!activeTrigger) return;
    const fromTrigger = event.target?.closest?.('.help-tip[data-tip]');
    if (fromTrigger === activeTrigger) {
      hidePopover();
    }
  };

  const onClick = (event) => {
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
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && activeTrigger) {
      hidePopover();
    }
  };

  const onReposition = () => {
    if (activeTrigger && !popover.hidden) {
      positionPopover(activeTrigger);
    }
  };

  document.addEventListener('mouseover', onMouseOver);
  document.addEventListener('mouseout', onMouseOut);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('scroll', onReposition, true);
  window.addEventListener('resize', onReposition);

  function dispose() {
    document.removeEventListener('mouseover', onMouseOver);
    document.removeEventListener('mouseout', onMouseOut);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('click', onClick);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('scroll', onReposition, true);
    window.removeEventListener('resize', onReposition);
    popover.remove();
    if (activeHelpTooltipHandle === handle) {
      activeHelpTooltipHandle = null;
    }
  }

  const handle = { hide: hidePopover, dispose };
  activeHelpTooltipHandle = handle;
  return handle;
}

const DELIMITER_RE = /[,，、;；\r\n|]/;

/**
 * 通用零依赖 Tag 胶囊输入控制器
 * - 支持 Enter / 英文逗号 / 中文逗号 / 顿号 / 分号生成胶囊
 * - 支持粘贴整段逗号/换行文本自动拆分去重
 * - 支持 Backspace 删除最后一个胶囊、点击 × 删除
 * - 自动将逗号分隔字符串同步回 hiddenInput，保持既有校验逻辑与无障碍兼容
 */
export function createTagInput({
  container,
  hiddenInput = null,
  placeholder = '输入后按回车或逗号添加',
  onChange = null
} = {}) {
  if (!container) {
    throw new Error('createTagInput 缺少 container 容器');
  }

  container.classList.add('tag-input-box');
  container.textContent = '';

  const rawInput = document.createElement('input');
  rawInput.type = 'text';
  rawInput.className = 'tag-raw-input';
  rawInput.placeholder = placeholder;
  rawInput.autocomplete = 'off';
  rawInput.spellcheck = false;
  container.appendChild(rawInput);

  let tags = [];
  let isComposing = false;

  function syncHidden() {
    if (hiddenInput) {
      hiddenInput.value = tags.join(', ');
    }
  }

  function emitChange() {
    syncHidden();
    if (typeof onChange === 'function') {
      onChange([...tags], tags.join(', '));
    }
  }

  function renderPills() {
    // 仅重建胶囊节点，保留 rawInput 焦点不中断
    while (container.firstChild && container.firstChild !== rawInput) {
      container.removeChild(container.firstChild);
    }
    const frag = document.createDocumentFragment();
    for (let i = 0; i < tags.length; i++) {
      const tag = tags[i];
      const pill = document.createElement('span');
      pill.className = 'tag-pill';

      const textSpan = document.createElement('span');
      textSpan.className = 'tag-pill-text';
      textSpan.textContent = tag;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tag-del';
      delBtn.dataset.tagIndex = String(i);
      delBtn.setAttribute('aria-label', `删除 ${tag}`);
      delBtn.textContent = '×';

      pill.appendChild(textSpan);
      pill.appendChild(delBtn);
      frag.appendChild(pill);
    }
    container.insertBefore(frag, rawInput);
    rawInput.placeholder = tags.length === 0 ? placeholder : '';
  }

  function addRawText(text) {
    const incoming = parseKeywordList(text);
    if (incoming.length === 0) return false;
    const existingLower = new Set(tags.map((t) => t.toLowerCase()));
    let added = false;
    for (const item of incoming) {
      const key = item.toLowerCase();
      if (!existingLower.has(key)) {
        existingLower.add(key);
        tags.push(item);
        added = true;
      }
    }
    if (added) {
      renderPills();
      emitChange();
    }
    return added;
  }

  function commitPending() {
    const val = rawInput.value;
    if (!val || !val.trim()) {
      rawInput.value = '';
      return false;
    }
    rawInput.value = '';
    return addRawText(val);
  }

  const onContainerClick = (event) => {
    const delBtn = event.target?.closest?.('.tag-del');
    if (delBtn && container.contains(delBtn)) {
      event.preventDefault();
      event.stopPropagation();
      const idx = Number(delBtn.dataset.tagIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < tags.length) {
        tags.splice(idx, 1);
        renderPills();
        emitChange();
      }
      rawInput.focus();
      return;
    }
    rawInput.focus();
  };

  const onCompositionStart = () => {
    isComposing = true;
  };

  const onCompositionEnd = () => {
    isComposing = false;
    if (DELIMITER_RE.test(rawInput.value)) {
      commitPending();
    }
  };

  const onKeyDown = (event) => {
    if (isComposing) return;
    if (
      event.key === 'Enter' ||
      event.key === ',' ||
      event.key === '，' ||
      event.key === ';' ||
      event.key === '；' ||
      event.key === '、'
    ) {
      event.preventDefault();
      commitPending();
      return;
    }
    if (event.key === 'Backspace' && rawInput.value === '' && tags.length > 0) {
      tags.pop();
      renderPills();
      emitChange();
    }
  };

  const onInput = () => {
    if (isComposing) return;
    if (DELIMITER_RE.test(rawInput.value)) {
      commitPending();
    }
  };

  const onPaste = (event) => {
    const pasted = event.clipboardData?.getData?.('text') || '';
    if (pasted && DELIMITER_RE.test(pasted)) {
      event.preventDefault();
      const combined = rawInput.value ? `${rawInput.value},${pasted}` : pasted;
      rawInput.value = '';
      addRawText(combined);
    }
  };

  const onBlur = () => {
    commitPending();
  };

  container.addEventListener('click', onContainerClick);
  rawInput.addEventListener('compositionstart', onCompositionStart);
  rawInput.addEventListener('compositionend', onCompositionEnd);
  rawInput.addEventListener('keydown', onKeyDown);
  rawInput.addEventListener('input', onInput);
  rawInput.addEventListener('paste', onPaste);
  rawInput.addEventListener('blur', onBlur);

  function setTags(nextInput, { notify = false } = {}) {
    tags = parseKeywordList(nextInput);
    rawInput.value = '';
    renderPills();
    syncHidden();
    if (notify && typeof onChange === 'function') {
      onChange([...tags], tags.join(', '));
    }
  }

  function getTags() {
    commitPending();
    return [...tags];
  }

  function focus() {
    rawInput.focus();
  }

  function destroy() {
    container.removeEventListener('click', onContainerClick);
    rawInput.removeEventListener('compositionstart', onCompositionStart);
    rawInput.removeEventListener('compositionend', onCompositionEnd);
    rawInput.removeEventListener('keydown', onKeyDown);
    rawInput.removeEventListener('input', onInput);
    rawInput.removeEventListener('paste', onPaste);
    rawInput.removeEventListener('blur', onBlur);
  }

  // 若 hiddenInput 已有初始值则同步水合
  if (hiddenInput?.value) {
    setTags(hiddenInput.value);
  } else {
    renderPills();
    syncHidden();
  }

  return {
    setTags,
    getTags,
    focus,
    commitPending,
    destroy,
    inputElement: rawInput
  };
}

/**
 * 统一轻量 Toast 控制器（返回函数同时挂载 .show / .clear，兼容函数调用与对象调用）
 */
export function createToastController(container, { durationMs: defaultDuration = 3200 } = {}) {
  const timers = new Set();

  function show(message, kind = 'info', durationMs = defaultDuration) {
    if (!container || !message) return null;
    const node = document.createElement('div');
    const kindCls =
      kind === 'ok' ? 'is-ok' : kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : '';
    node.className = kindCls ? `toast ${kindCls}` : 'toast';
    node.setAttribute('role', 'status');
    node.textContent = String(message);
    container.appendChild(node);

    const timer = setTimeout(() => {
      timers.delete(timer);
      node.remove();
    }, Math.max(800, Number(durationMs) || defaultDuration));
    timers.add(timer);
    return node;
  }

  function clear() {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
    if (container) {
      container.textContent = '';
    }
  }

  show.show = show;
  show.clear = clear;
  return show;
}

/* ================= 首次使用两步强门禁与内嵌免责声明 ================= */

/** 规范化 4 条免责声明（首次门禁弹窗与三端「使用说明」同源复用） */
export const DISCLAIMER_ITEMS = Object.freeze([
  Object.freeze({
    title: '1. 本地运行与隐私边界',
    text: '本插件仅在您当前浏览器本地运行，不连接任何远程服务器；您的求职条件、匹配规则、沟通台账与运行日志全部保存在本地浏览器，不上传账号信息与简历，聊天页仅只读检测 HR 回复状态，绝不采集或存储聊天正文。'
  }),
  Object.freeze({
    title: '2. 平台规则合规与人工前台监督',
    text: '自动打招呼仅在您主动确认并开启总开关后按您的规则辅助点击，使用期间须保持 BOSS 页面前台可见且侧边栏处于打开状态；遇验证码、安全校验、沟通上限或异常页面时插件会自动暂停，绝不提供任何验证码或风控绕过功能。'
  }),
  Object.freeze({
    title: '3. 默认招呼语机制与结果无保证',
    text: '插件仅辅助触发「立即沟通」，发送内容完全使用您在 BOSS 官方【消息通知 → 设置招呼语】中自行配置的默认招呼语；规则评分与筛选结果仅作效率参考，不对岗位真实性、HR 回复率、面试邀约或录用结果作任何保证。'
  }),
  Object.freeze({
    title: '4. 风险自担与免责约定',
    text: '在第三方招聘平台使用任何浏览器辅助工具均可能面临平台策略变动、频率限制、风控核验或账号受限等风险；您自愿使用本插件并独立承担全部操作风险与后果，开发者不对由此产生的任何直接或间接损失承担责任。'
  })
]);

/** 三端「使用说明」打开位置统一提示 */
export const GUIDE_ENTRY_TIPS = Object.freeze([
  Object.freeze({
    surface: 'sidepanel',
    label: '侧边栏',
    location: '点击侧边栏右上角的「?」问号图标'
  }),
  Object.freeze({
    surface: 'popup',
    label: '快捷弹窗',
    location: '点击扩展弹窗顶部的「说明」按钮'
  }),
  Object.freeze({
    surface: 'options',
    label: '规则设置页',
    location: '点击设置页左侧（窄屏顶部）的「使用说明」按钮'
  })
]);

/** 判断首次「免责声明 + 看完使用说明」两步强门禁是否已全部通过 */
export function isFirstRunGatePassed(onboarding) {
  return Boolean(onboarding?.disclaimerAccepted && onboarding?.guideViewed);
}

function buildDisclaimerListEl() {
  const list = document.createElement('ol');
  list.className = 'disclaimer-list';
  for (const item of DISCLAIMER_ITEMS) {
    const li = document.createElement('li');
    li.className = 'disclaimer-item';

    const title = document.createElement('strong');
    title.className = 'disclaimer-item-title';
    title.textContent = item.title;

    const text = document.createElement('p');
    text.className = 'disclaimer-item-text';
    text.textContent = item.text;

    li.appendChild(title);
    li.appendChild(text);
    list.appendChild(li);
  }
  return list;
}

function buildGuideEntryCalloutEl(currentSurface = '') {
  const box = document.createElement('div');
  box.className = 'guide-entry-callout';

  const head = document.createElement('div');
  head.className = 'guide-entry-head';

  const qMark = document.createElement('span');
  qMark.className = 'guide-entry-q';
  qMark.setAttribute('aria-hidden', 'true');
  qMark.textContent = '?';

  const headText = document.createElement('span');
  headText.textContent = '日后如何重新打开「使用说明」？';

  head.appendChild(qMark);
  head.appendChild(headText);

  const ul = document.createElement('ul');
  ul.className = 'guide-entry-list';
  for (const tip of GUIDE_ENTRY_TIPS) {
    const li = document.createElement('li');
    if (currentSurface && tip.surface === currentSurface) {
      li.className = 'is-current';
      li.textContent = `${tip.label}（当前页面）：${tip.location}`;
    } else {
      li.textContent = `${tip.label}：${tip.location}`;
    }
    ul.appendChild(li);
  }

  const foot = document.createElement('p');
  foot.className = 'guide-entry-foot';
  foot.textContent = '提示：使用说明底部同样完整嵌入了本免责声明，日后可随时查阅。';

  box.appendChild(head);
  box.appendChild(ul);
  box.appendChild(foot);
  return box;
}

/**
 * 向指定容器渲染标准化的内嵌免责声明块（幂等，纯 DOM API 零 innerHTML）
 */
export function renderEmbeddedDisclaimer(container) {
  if (!container || typeof document === 'undefined') return null;

  const existing = container.querySelector?.('.guide-disclaimer-box');
  const box = document.createElement('section');
  box.className = 'guide-disclaimer-box';
  box.setAttribute('aria-label', '免责声明');

  const head = document.createElement('div');
  head.className = 'guide-disclaimer-head';

  const title = document.createElement('h3');
  title.className = 'guide-disclaimer-title';
  title.textContent = '免责声明与风险提示';

  const badge = document.createElement('span');
  badge.className = 'badge badge-warn';
  badge.textContent = '重要必读';

  head.appendChild(title);
  head.appendChild(badge);

  const note = document.createElement('p');
  note.className = 'guide-disclaimer-note';
  note.textContent = '继续使用本插件即表示您已充分理解并同意以上全部免责条款。';

  box.appendChild(head);
  box.appendChild(buildDisclaimerListEl());
  box.appendChild(note);

  if (existing && existing.parentNode) {
    existing.parentNode.replaceChild(box, existing);
  } else {
    container.appendChild(box);
  }
  return box;
}

/**
 * 首次使用两步强门禁控制器：
 * Step 1：强制阅读并勾选同意免责声明（同时清晰告知三端使用说明入口位置）
 * Step 2：必须进入并完整查看「使用说明」（内嵌免责声明，滑到底部或无需滚动即解锁确认按钮）后正式解锁
 */
export function createFirstRunGate({
  container = null,
  guideModal = null,
  guideBody = null,
  guideModalFoot = null,
  guideTriggerBtn = null,
  currentSurface = 'sidepanel',
  onAcceptDisclaimer = null,
  onCompleteGuide = null,
  onOpenGuide = null
} = {}) {
  if (typeof document === 'undefined' || !document.body) {
    return {
      sync() {},
      openGuide() {},
      closeGuide() {
        return true;
      },
      isMandatoryGuideOpen() {
        return false;
      },
      isPassed() {
        return false;
      },
      destroy() {}
    };
  }

  const host = container || document.body;
  const isCompact = currentSurface === 'popup';

  // 若使用说明弹窗正文尚未嵌入免责声明，自动补齐保证同源一致
  if (guideBody && !guideBody.querySelector('.guide-disclaimer-box')) {
    renderEmbeddedDisclaimer(guideBody);
  }

  let currentOnboarding = {
    completed: false,
    disclaimerAccepted: false,
    guideViewed: false
  };
  let mandatoryGuideOpen = false;
  let reachedGuideBottom = false;
  let userScrolledGuide = false;
  let accepting = false;
  let completing = false;

  function setFirstRunActiveState(active, { persist = false } = {}) {
    const isActive = Boolean(active);
    document.documentElement?.classList?.toggle?.(FIRST_RUN_ACTIVE_CLASS, isActive);
    document.body?.classList?.toggle?.(FIRST_RUN_ACTIVE_CLASS, isActive);
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          if (isActive) {
            localStorage.removeItem(FIRST_RUN_CACHE_KEY);
          } else {
            localStorage.setItem(FIRST_RUN_CACHE_KEY, '1');
          }
        }
      } catch {
        // 忽略受限环境
      }
    }
  }

  // 首次加载时按本地缓存预判是否处于首次强门禁阶段，避免异步读取存储前闪现正式主界面
  let cachedPassed = false;
  try {
    if (typeof localStorage !== 'undefined') {
      cachedPassed = localStorage.getItem(FIRST_RUN_CACHE_KEY) === '1';
    }
  } catch {
    cachedPassed = false;
  }
  if (!cachedPassed) {
    setFirstRunActiveState(true);
  }

  // 1. 构建强制门禁弹窗（Step 1 免责声明 / Step 2 待查看锁屏）
  const backdrop = document.createElement('div');
  backdrop.className = isCompact ? 'first-run-backdrop is-compact' : 'first-run-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'bja-first-run-title');
  backdrop.hidden = true;

  const card = document.createElement('div');
  card.className = 'first-run-card';

  const head = document.createElement('div');
  head.className = 'first-run-head';

  const titleRow = document.createElement('div');
  titleRow.className = 'first-run-title-row';

  const titleEl = document.createElement('h2');
  titleEl.className = 'first-run-title';
  titleEl.id = 'bja-first-run-title';
  titleEl.textContent = '首次使用须知与免责声明';

  const stepBadge = document.createElement('span');
  stepBadge.className = 'badge badge-teal';
  stepBadge.textContent = '首次必读';

  titleRow.appendChild(titleEl);
  titleRow.appendChild(stepBadge);

  const subEl = document.createElement('p');
  subEl.className = 'first-run-sub';
  subEl.textContent = '请先完成以下 2 步确认，完成后三端将自动同步解锁正式使用。';

  const stepsEl = document.createElement('div');
  stepsEl.className = 'first-run-steps';

  const step1Pill = document.createElement('span');
  step1Pill.className = 'first-run-step is-active';
  step1Pill.textContent = '1. 免责声明';

  const stepSep = document.createElement('span');
  stepSep.className = 'first-run-step-sep';
  stepSep.setAttribute('aria-hidden', 'true');
  stepSep.textContent = '→';

  const step2Pill = document.createElement('span');
  step2Pill.className = 'first-run-step';
  step2Pill.textContent = '2. 查看使用说明';

  stepsEl.appendChild(step1Pill);
  stepsEl.appendChild(stepSep);
  stepsEl.appendChild(step2Pill);

  head.appendChild(titleRow);
  head.appendChild(subEl);
  head.appendChild(stepsEl);

  const body = document.createElement('div');
  body.className = 'first-run-body';

  // Step 1 正文：免责声明 + 使用说明入口位置提示
  const step1Pane = document.createElement('div');
  step1Pane.className = 'first-run-step-pane';
  step1Pane.appendChild(buildDisclaimerListEl());
  step1Pane.appendChild(buildGuideEntryCalloutEl(currentSurface));

  // Step 2 锁屏正文：已同意免责声明，等待点击查看使用说明
  const step2Pane = document.createElement('div');
  step2Pane.className = 'first-run-step-pane';
  step2Pane.hidden = true;

  const step2Notice = document.createElement('div');
  step2Notice.className = 'disclaimer-item';

  const step2NoticeTitle = document.createElement('strong');
  step2NoticeTitle.className = 'disclaimer-item-title';
  step2NoticeTitle.textContent = '还差最后一步：完整查看一次「使用说明」';

  const step2NoticeText = document.createElement('p');
  step2NoticeText.className = 'disclaimer-item-text';
  step2NoticeText.textContent =
    '您已同意免责声明。为避免误操作并了解配置入口，请点击下方按钮（或页面内已高亮的「使用说明」入口）查看完使用说明与底部免责声明，点击确认后即可正式使用。';

  step2Notice.appendChild(step2NoticeTitle);
  step2Notice.appendChild(step2NoticeText);
  step2Pane.appendChild(step2Notice);
  step2Pane.appendChild(buildGuideEntryCalloutEl(currentSurface));

  body.appendChild(step1Pane);
  body.appendChild(step2Pane);

  // 底部操作区
  const foot = document.createElement('div');
  foot.className = 'first-run-foot';

  const gateErrorEl = document.createElement('div');
  gateErrorEl.className = 'first-run-error';
  gateErrorEl.setAttribute('role', 'alert');
  gateErrorEl.hidden = true;

  // Step 1 底部控件
  const step1Foot = document.createElement('div');
  step1Foot.className = 'first-run-step-pane';

  const agreeLabel = document.createElement('label');
  agreeLabel.className = 'first-run-check';

  const agreeCheckbox = document.createElement('input');
  agreeCheckbox.type = 'checkbox';

  const agreeText = document.createElement('span');
  agreeText.textContent = '我已完整阅读并同意以上免责声明，愿自行承担全部使用风险';

  agreeLabel.appendChild(agreeCheckbox);
  agreeLabel.appendChild(agreeText);

  const acceptBtn = document.createElement('button');
  acceptBtn.type = 'button';
  acceptBtn.className = 'btn btn-primary btn-block';
  acceptBtn.disabled = true;
  acceptBtn.textContent = '同意免责声明，下一步：查看使用说明 →';

  step1Foot.appendChild(agreeLabel);
  step1Foot.appendChild(acceptBtn);

  // Step 2 底部控件
  const step2Foot = document.createElement('div');
  step2Foot.className = 'first-run-step-pane';
  step2Foot.hidden = true;

  const openGuideStepBtn = document.createElement('button');
  openGuideStepBtn.type = 'button';
  openGuideStepBtn.className = 'btn btn-primary btn-block';
  openGuideStepBtn.textContent = '打开并查看「使用说明」 →';

  step2Foot.appendChild(openGuideStepBtn);

  foot.appendChild(gateErrorEl);
  foot.appendChild(step1Foot);
  foot.appendChild(step2Foot);

  card.appendChild(head);
  card.appendChild(body);
  card.appendChild(foot);
  backdrop.appendChild(card);
  host.appendChild(backdrop);

  // 2. 在既有使用说明弹窗中挂载强制必读顶部提示条与底部确认栏（默认隐藏，不影响日常自由查看）
  let guideBanner = null;
  if (guideBody && guideBody.parentNode) {
    guideBanner = document.createElement('div');
    guideBanner.className = 'guide-gate-banner';
    guideBanner.hidden = true;

    const bBadge = document.createElement('span');
    bBadge.className = 'guide-gate-badge';
    bBadge.textContent = '第 2/2 步';

    const bText = document.createElement('span');
    bText.textContent = '请完整阅读使用说明与底部免责声明，滑到底部后点击下方按钮解锁插件。';

    guideBanner.appendChild(bBadge);
    guideBanner.appendChild(bText);
    guideBody.parentNode.insertBefore(guideBanner, guideBody);
  }

  let guideConfirmBar = null;
  let guideConfirmError = null;
  let guideConfirmBtn = null;
  if (guideModalFoot) {
    guideConfirmBar = document.createElement('div');
    guideConfirmBar.className = 'first-run-guide-confirm-bar';
    guideConfirmBar.hidden = true;

    guideConfirmError = document.createElement('div');
    guideConfirmError.className = 'first-run-error';
    guideConfirmError.setAttribute('role', 'alert');
    guideConfirmError.hidden = true;

    guideConfirmBtn = document.createElement('button');
    guideConfirmBtn.type = 'button';
    guideConfirmBtn.className = 'btn btn-secondary btn-block';
    guideConfirmBtn.disabled = true;
    guideConfirmBtn.textContent = '请先下滑看完使用说明与免责声明';

    guideConfirmBar.appendChild(guideConfirmError);
    guideConfirmBar.appendChild(guideConfirmBtn);
    guideModalFoot.appendChild(guideConfirmBar);
  }

  function showGateError(msg) {
    if (!msg) {
      gateErrorEl.hidden = true;
      gateErrorEl.textContent = '';
      return;
    }
    gateErrorEl.textContent = String(msg);
    gateErrorEl.hidden = false;
  }

  function showGuideConfirmError(msg) {
    if (!guideConfirmError) return;
    if (!msg) {
      guideConfirmError.hidden = true;
      guideConfirmError.textContent = '';
      return;
    }
    guideConfirmError.textContent = String(msg);
    guideConfirmError.hidden = false;
  }

  function updateGuideConfirmButtonUI() {
    if (!guideConfirmBtn) return;
    if (completing) {
      guideConfirmBtn.disabled = true;
      guideConfirmBtn.textContent = '正在解锁...';
      return;
    }
    if (reachedGuideBottom) {
      guideConfirmBtn.disabled = false;
      guideConfirmBtn.className = 'btn btn-primary btn-block';
      guideConfirmBtn.textContent = '我已看完使用说明，开始正式使用';
    } else {
      guideConfirmBtn.disabled = true;
      guideConfirmBtn.className = 'btn btn-secondary btn-block';
      guideConfirmBtn.textContent = '请先下滑看完使用说明与免责声明';
    }
  }

  function checkGuideScrollReached() {
    if (!mandatoryGuideOpen) return;
    if (!guideBody) {
      reachedGuideBottom = true;
      updateGuideConfirmButtonUI();
      return;
    }
    const { scrollTop, clientHeight, scrollHeight } = guideBody;
    if (clientHeight <= 0 || scrollHeight <= 0) {
      updateGuideConfirmButtonUI();
      return;
    }
    if (
      scrollHeight <= clientHeight + 16 ||
      scrollTop + clientHeight >= scrollHeight - 24
    ) {
      reachedGuideBottom = true;
    }
    updateGuideConfirmButtonUI();
  }

  function setSpotlight(active) {
    if (!guideTriggerBtn) return;
    guideTriggerBtn.classList.toggle('is-guide-spotlight', Boolean(active));
  }

  function enterMandatoryGuideMode() {
    if (!guideModal) return;
    mandatoryGuideOpen = true;
    reachedGuideBottom = false;
    userScrolledGuide = false;
    showGuideConfirmError('');

    if (guideBody && !guideBody.querySelector('.guide-disclaimer-box')) {
      renderEmbeddedDisclaimer(guideBody);
    }

    acceptBtn.blur?.();
    openGuideStepBtn.blur?.();
    backdrop.hidden = true;
    guideModal.classList.add('is-mandatory-guide');
    if (isCompact) guideModal.classList.add('is-compact');
    if (guideBanner) guideBanner.hidden = false;
    if (guideModalFoot) guideModalFoot.classList.add('is-mandatory-foot');
    if (guideConfirmBar) guideConfirmBar.hidden = false;

    if (typeof onOpenGuide === 'function') {
      onOpenGuide({ mandatory: true });
    }
    guideModal.hidden = false;
    if (guideBody) {
      guideBody.scrollTop = 0;
    }

    updateGuideConfirmButtonUI();
    checkGuideScrollReached();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!mandatoryGuideOpen) return;
        if (guideBody && !userScrolledGuide) {
          guideBody.scrollTop = 0;
        }
        checkGuideScrollReached();
      });
    }
    setTimeout(() => {
      if (!mandatoryGuideOpen) return;
      if (guideBody && !userScrolledGuide) {
        guideBody.scrollTop = 0;
      }
      checkGuideScrollReached();
    }, 90);
  }

  function exitMandatoryGuideMode({ closeModal = false } = {}) {
    mandatoryGuideOpen = false;
    reachedGuideBottom = false;
    userScrolledGuide = false;
    showGuideConfirmError('');
    if (guideModal) {
      guideModal.classList.remove('is-mandatory-guide', 'is-compact');
      if (closeModal) guideModal.hidden = true;
    }
    if (guideBanner) guideBanner.hidden = true;
    if (guideModalFoot) guideModalFoot.classList.remove('is-mandatory-foot');
    if (guideConfirmBar) guideConfirmBar.hidden = true;
  }

  function renderGateStep(step) {
    showGateError('');
    if (step === 1) {
      titleEl.textContent = '首次使用须知与免责声明';
      subEl.textContent = '请先完成以下 2 步确认，完成后三端将自动同步解锁正式使用。';
      step1Pill.className = 'first-run-step is-active';
      step2Pill.className = 'first-run-step';
      step1Pane.hidden = false;
      step2Pane.hidden = true;
      step1Foot.hidden = false;
      step2Foot.hidden = true;
      acceptBtn.disabled = !agreeCheckbox.checked || accepting;
      acceptBtn.textContent = accepting ? '正在保存...' : '同意免责声明，下一步：查看使用说明 →';
    } else {
      titleEl.textContent = '请查看使用说明以解锁插件';
      subEl.textContent = '第 1 步已完成，查看完使用说明（含底部免责声明）后即可正式开始使用。';
      step1Pill.className = 'first-run-step is-done';
      step2Pill.className = 'first-run-step is-active';
      step1Pane.hidden = true;
      step2Pane.hidden = false;
      step1Foot.hidden = true;
      step2Foot.hidden = false;
    }
  }

  function sync(onboarding = {}) {
    currentOnboarding = {
      completed: Boolean(onboarding?.completed),
      disclaimerAccepted: Boolean(onboarding?.disclaimerAccepted),
      guideViewed: Boolean(onboarding?.disclaimerAccepted && onboarding?.guideViewed)
    };

    if (isFirstRunGatePassed(currentOnboarding)) {
      const wasMandatory = mandatoryGuideOpen;
      exitMandatoryGuideMode({ closeModal: wasMandatory });
      backdrop.hidden = true;
      setSpotlight(false);
      setFirstRunActiveState(false, { persist: true });
      return;
    }

    setFirstRunActiveState(true, { persist: true });

    if (!currentOnboarding.disclaimerAccepted) {
      exitMandatoryGuideMode({ closeModal: true });
      setSpotlight(false);
      renderGateStep(1);
      backdrop.hidden = false;
      return;
    }

    // disclaimerAccepted === true && guideViewed === false
    setSpotlight(true);
    if (accepting) {
      // 正在由 Step 1 点击回调过渡至强制使用说明，避免并发广播把弹窗短暂切回 Step 2 过渡页
      return;
    }
    if (mandatoryGuideOpen && guideModal && !guideModal.hidden) {
      backdrop.hidden = true;
      checkGuideScrollReached();
    } else {
      renderGateStep(2);
      backdrop.hidden = false;
    }
  }

  function openGuide() {
    if (!isFirstRunGatePassed(currentOnboarding)) {
      if (!currentOnboarding.disclaimerAccepted) {
        renderGateStep(1);
        backdrop.hidden = false;
        return;
      }
      enterMandatoryGuideMode();
      return;
    }

    exitMandatoryGuideMode({ closeModal: false });
    if (typeof onOpenGuide === 'function') {
      onOpenGuide({ mandatory: false });
    }
    if (guideModal) {
      guideModal.hidden = false;
    }
  }

  function closeGuide() {
    if (mandatoryGuideOpen) return false;
    if (guideModal) {
      guideModal.hidden = true;
    }
    return true;
  }

  // 事件绑定
  const onAgreeChange = () => {
    acceptBtn.disabled = !agreeCheckbox.checked || accepting;
    if (agreeCheckbox.checked) showGateError('');
  };

  const onAcceptClick = async () => {
    if (!agreeCheckbox.checked || accepting) return;
    accepting = true;
    showGateError('');
    acceptBtn.disabled = true;
    acceptBtn.textContent = '正在保存...';
    try {
      const res = typeof onAcceptDisclaimer === 'function' ? await onAcceptDisclaimer() : { ok: true };
      if (res === false || (res && res.ok === false)) {
        showGateError(res?.error || '保存免责声明确认失败，请重试');
        return;
      }
      currentOnboarding = {
        ...currentOnboarding,
        disclaimerAccepted: true
      };
      setSpotlight(true);
      if (guideModal) {
        enterMandatoryGuideMode();
      } else {
        renderGateStep(2);
        backdrop.hidden = false;
      }
    } catch (err) {
      showGateError(err?.message || '保存免责声明确认失败，请重试');
    } finally {
      accepting = false;
      acceptBtn.disabled = !agreeCheckbox.checked;
      acceptBtn.textContent = '同意免责声明，下一步：查看使用说明 →';
    }
  };

  const onOpenGuideStepClick = () => {
    enterMandatoryGuideMode();
  };

  const onGuideConfirmClick = async () => {
    if (!mandatoryGuideOpen || completing || !reachedGuideBottom) return;

    completing = true;
    showGuideConfirmError('');
    updateGuideConfirmButtonUI();
    try {
      const res = typeof onCompleteGuide === 'function' ? await onCompleteGuide() : { ok: true };
      if (res === false || (res && res.ok === false)) {
        showGuideConfirmError(res?.error || '解锁失败，请重试');
        return;
      }
      currentOnboarding = {
        ...currentOnboarding,
        disclaimerAccepted: true,
        guideViewed: true
      };
      exitMandatoryGuideMode({ closeModal: true });
      backdrop.hidden = true;
      setSpotlight(false);
      setFirstRunActiveState(false, { persist: true });
    } catch (err) {
      showGuideConfirmError(err?.message || '解锁失败，请重试');
    } finally {
      completing = false;
      updateGuideConfirmButtonUI();
    }
  };

  const onGuideBodyScroll = () => {
    if (!mandatoryGuideOpen) return;
    if (guideBody && guideBody.scrollTop > 0) {
      userScrolledGuide = true;
    }
    if (!reachedGuideBottom) {
      checkGuideScrollReached();
    }
  };

  const onWindowResize = () => {
    if (mandatoryGuideOpen) {
      checkGuideScrollReached();
    }
  };

  // 强拦截 Esc 与遮罩/关闭按钮点击，防止绕过首次门禁（挂在 window 捕获阶段，先于所有 document/window 监听）
  const onWindowKeyDownCapture = (event) => {
    if (event.key !== 'Escape') return;
    if (!backdrop.hidden || mandatoryGuideOpen) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };

  const onGuideModalClickCapture = (event) => {
    if (!mandatoryGuideOpen) return;
    const isBackdropClick = event.target === guideModal;
    const isCloseBtn = Boolean(
      event.target?.closest?.('#btn-close-guide, .pop-guide-close, [data-guide-close]')
    );
    if (isBackdropClick || isCloseBtn) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  };

  agreeCheckbox.addEventListener('change', onAgreeChange);
  acceptBtn.addEventListener('click', onAcceptClick);
  openGuideStepBtn.addEventListener('click', onOpenGuideStepClick);
  if (guideConfirmBtn) guideConfirmBtn.addEventListener('click', onGuideConfirmClick);
  if (guideBody) guideBody.addEventListener('scroll', onGuideBodyScroll, { passive: true });
  if (guideModal) guideModal.addEventListener('click', onGuideModalClickCapture, true);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('keydown', onWindowKeyDownCapture, true);

  function destroy() {
    agreeCheckbox.removeEventListener('change', onAgreeChange);
    acceptBtn.removeEventListener('click', onAcceptClick);
    openGuideStepBtn.removeEventListener('click', onOpenGuideStepClick);
    if (guideConfirmBtn) guideConfirmBtn.removeEventListener('click', onGuideConfirmClick);
    if (guideBody) guideBody.removeEventListener('scroll', onGuideBodyScroll);
    if (guideModal) guideModal.removeEventListener('click', onGuideModalClickCapture, true);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('keydown', onWindowKeyDownCapture, true);
    setSpotlight(false);
    exitMandatoryGuideMode({ closeModal: false });
    setFirstRunActiveState(false);
    backdrop.remove();
    if (guideBanner) guideBanner.remove();
    if (guideConfirmBar) guideConfirmBar.remove();
  }

  return {
    sync,
    openGuide,
    closeGuide,
    isMandatoryGuideOpen: () => mandatoryGuideOpen,
    isPassed: () => isFirstRunGatePassed(currentOnboarding),
    destroy
  };
}

