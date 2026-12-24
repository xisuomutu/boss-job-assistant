/**
 * 页面轻量非遮挡毛玻璃双段角标管理器
 * 约束：
 * - 仅在侧边栏打开且 showPageBadges !== false 时渲染
 * - 绝不修改平台职位列表顺序、绝不覆盖或隐藏原操作按钮
 * - 纯 DOM createElement + textContent 写入，零 innerHTML（无 XSS 风险）
 * - 侧边栏关闭或停止时立即清理全部角标与样式类
 */

import { JOB_STATUS_LABELS } from '../shared/constants.js';

const FALLBACK_LABELS = Object.freeze({
  ready: '可发送',
  candidate: '候选',
  sending: '发送中',
  sent: '已发送',
  replied: '已回复',
  interview: '约面试',
  rejected: '不合适',
  skipped: '已跳过',
  excluded: '已排除',
  parse_failed: '解析失败',
  already_communicated: '已沟通',
  external_processed: '外部已处理',
  needs_confirm: '待确认',
  unknown_result: '结果未知',
  failed: '发送失败'
});

const ALLOWED_STATUS_CLASSES = new Set(Object.keys(FALLBACK_LABELS));

function resolveStatusLabel(status, customLabel) {
  if (customLabel) return String(customLabel);
  if (JOB_STATUS_LABELS && JOB_STATUS_LABELS[status]) {
    return JOB_STATUS_LABELS[status];
  }
  return FALLBACK_LABELS[status] || '已扫描';
}

function resolveStatusClass(status) {
  return ALLOWED_STATUS_CLASSES.has(status) ? `bja-badge--${status}` : 'bja-badge--skipped';
}

function parseValidScore(score, status) {
  if (status === 'parse_failed') return null;
  if (score === null || score === undefined || score === '') return null;
  const num = Number(score);
  if (!Number.isFinite(num)) return null;
  return Math.round(num);
}

function clearElementChildren(el) {
  if (!el) return;
  if (typeof el.removeChild === 'function') {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  } else {
    el.textContent = '';
  }
}

export class BadgeOverlay {
  constructor(doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : null) {
    this.doc = doc;
    this.win = win;
    this.enabled = false;
    /** @type {Set<Element>} */
    this.modifiedHosts = new Set();
    /** @type {Element|null} */
    this.highlightedEl = null;
    /** @type {ReturnType<typeof setTimeout>|null} */
    this.highlightTimer = null;
  }

  /** 控制是否允许展示角标；关闭时立即清除全部页面角标 */
  setEnabled(enabled) {
    const next = Boolean(enabled);
    this.enabled = next;
    if (!next) {
      this.clearAll();
    }
  }

  /** 为单个卡片设置或更新毛玻璃双段轻量角标（零 innerHTML） */
  updateCardBadge(cardEl, status, options = {}) {
    if (!this.enabled || !this.doc || !cardEl || typeof cardEl.querySelector !== 'function') {
      return null;
    }

    // 仅当卡片原始定位为 static 时添加相对定位宿主类，退出时完整还原
    if (this.win && typeof this.win.getComputedStyle === 'function') {
      try {
        const pos = this.win.getComputedStyle(cardEl)?.position;
        if (pos === 'static' && cardEl.classList && !cardEl.classList.contains('bja-card-host')) {
          cardEl.classList.add('bja-card-host');
          this.modifiedHosts.add(cardEl);
        }
      } catch {
        // 忽略
      }
    }

    let badge = cardEl.querySelector(':scope > .bja-badge') || cardEl.querySelector('.bja-badge');
    if (!badge) {
      badge = this.doc.createElement('span');
      badge.setAttribute('data-bja-badge', '1');
      badge.setAttribute('aria-hidden', 'true');
      cardEl.appendChild(badge);
    }

    const label = resolveStatusLabel(status, options.label);
    const validScore = parseValidScore(options.score, status);
    const hasScore = validScore !== null;

    badge.className = `bja-badge ${resolveStatusClass(status)} ${hasScore ? 'bja-badge--has-score' : 'bja-badge--no-score'}`;
    badge.setAttribute?.('data-bja-status', String(status || ''));

    clearElementChildren(badge);

    if (hasScore) {
      const scoreEl = this.doc.createElement('span');
      scoreEl.className = 'bja-badge-score';
      scoreEl.textContent = `${validScore}分`;
      badge.appendChild(scoreEl);
    }

    const stateEl = this.doc.createElement('span');
    stateEl.className = 'bja-badge-state';
    stateEl.textContent = label;
    badge.appendChild(stateEl);

    if (options.reason) {
      badge.title = String(options.reason);
    } else {
      badge.removeAttribute?.('title');
    }

    return badge;
  }

  /** 批量同步卡片角标（移除不再存在的旧角标，不改变任何卡片顺序） */
  renderBadges(items = []) {
    if (!this.enabled || !this.doc) {
      this.clearAll();
      return;
    }

    const activeCards = new Set();
    for (const item of items || []) {
      if (!item || !item.element) continue;
      activeCards.add(item.element);
      this.updateCardBadge(item.element, item.status, {
        score: item.score,
        label: item.label,
        reason: item.reason
      });
    }

    // 清除不在本次渲染范围内的旧角标
    if (typeof this.doc.querySelectorAll === 'function') {
      const allBadges = Array.from(this.doc.querySelectorAll('.bja-badge[data-bja-badge="1"]'));
      for (const badge of allBadges) {
        if (!activeCards.has(badge.parentElement)) {
          badge.remove?.();
        }
      }
    }
  }

  /** 将目标卡片平滑滚动到视野并施加柔和青绿光晕脉冲高亮（不修改卡片布局） */
  highlightCard(cardEl) {
    if (!cardEl) return false;
    this.clearHighlight();

    if (typeof cardEl.scrollIntoView === 'function') {
      try {
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        try {
          cardEl.scrollIntoView();
        } catch {
          // 忽略
        }
      }
    }

    cardEl.classList?.add('bja-highlight-pulse');
    this.highlightedEl = cardEl;
    this.highlightTimer = setTimeout(() => {
      this.clearHighlight();
    }, 2400);
    return true;
  }

  clearHighlight() {
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    if (this.highlightedEl) {
      this.highlightedEl.classList?.remove('bja-highlight-pulse');
      this.highlightedEl = null;
    }
  }

  /** 立即清理全部注入角标、临时定位类与高亮状态 */
  clearAll() {
    this.clearHighlight();
    if (this.doc && typeof this.doc.querySelectorAll === 'function') {
      const badges = Array.from(this.doc.querySelectorAll('.bja-badge[data-bja-badge="1"]'));
      for (const badge of badges) {
        badge.remove?.();
      }
    }
    for (const host of this.modifiedHosts) {
      host?.classList?.remove('bja-card-host');
    }
    this.modifiedHosts.clear();
  }

  destroy() {
    this.enabled = false;
    this.clearAll();
  }
}

export function createBadgeOverlay(doc, win) {
  return new BadgeOverlay(doc, win);
}
