/**
 * 集中式 BOSS 直聘 DOM 选择器与可见性查询工具
 * 按稳定性降序排列，支持多级降级与无浏览器 DOM 单元测试（注入 root / win）
 */

export const SELECTORS = Object.freeze({
  list: Object.freeze({
    scrollContainers: [
      '.rec-job-list',
      '.search-job-result',
      '.job-list-container',
      '.job-list-box',
      '.page-job-inner .job-list-wrapper',
      '[class*="job-list-container"]',
      '[class*="search-job-result"]'
    ],
    cards: [
      '.job-card-box',
      '.job-card-wrapper',
      '.rec-job-list > li',
      '.job-list-box > li',
      'li.job-card-wrapper',
      '[data-jobid]',
      '.job-card'
    ],
    cardTitle: [
      '.job-name',
      'a.job-name',
      '.job-title .job-name',
      '.job-title a',
      '.job-title',
      'a[ka*="job_list_title"]',
      'a[href*="job_detail"]',
      'a[href*="job-detail"]'
    ],
    cardSalary: [
      '.job-salary',
      '.salary',
      '.salary-text',
      '[class*="salary"]'
    ],
    cardCompany: [
      '.company-name a',
      '.company-name',
      '.boss-info .company-name',
      '.company-info .name',
      '.company-info a',
      '.job-card-footer .boss-name',
      '[class*="company-name"]'
    ],
    cardCity: [
      '.company-location',
      '.job-area',
      '.job-area-wrapper',
      '.job-location',
      '.job-card-footer .company-location'
    ],
    cardTags: [
      '.tag-list li',
      '.tag-list span',
      '.tag-list .tag-item',
      '.job-info .tag-list li',
      '.job-card-body .tag-list li',
      '.job-card-footer .tag-list li',
      '[class*="tag-list"] li',
      '[class*="tag-list"] span'
    ],
    cardLink: [
      'a.job-name[href]',
      'a[href*="job_detail"]',
      'a[href*="job-detail"]',
      'a.job-card-left[href]'
    ],
    cardCommunicated: [
      '.btn-continue-chat',
      '[data-communicated="true"]',
      '[class*="communicated"]'
    ]
  }),

  detail: Object.freeze({
    panel: [
      '.job-detail-box',
      '.job-detail-container',
      '.job-detail-body',
      '.detail-box',
      '.job-banner'
    ],
    title: [
      '.job-detail-box .job-name',
      '.job-detail-box .name h1',
      '.job-detail-box .name',
      '.job-detail-header .job-name',
      '.job-detail-header h1',
      '.job-detail-container .job-name',
      '.job-detail-container h1',
      '.job-banner .name h1',
      'h1.job-name',
      '.job-detail-box h1',
      '.job-detail-box h2'
    ],
    salary: [
      '.job-detail-box .job-salary',
      '.job-detail-box .salary',
      '.job-detail-header .job-salary',
      '.job-detail-header .salary',
      '.job-detail-container .job-salary',
      '.job-detail-container .salary',
      '.job-banner .salary'
    ],
    company: [
      '.job-detail-box .company-name a',
      '.job-detail-box .company-name',
      '.job-detail-container .company-name a',
      '.job-detail-container .company-name',
      '.job-detail-header .company-name',
      '.job-detail-box .company-info a',
      '.job-detail-box a[href*="gongsi"]',
      '.job-detail-box a[href*="company"]',
      '.sider-company .company-info a',
      '.sider-company a[ka*="job-detail-company"]',
      '.job-detail-box .boss-info-attr',
      '.job-detail-container .boss-info-attr'
    ],
    city: [
      '.job-detail-box .text-city',
      '.job-detail-box .job-area',
      '.job-detail-container .text-city',
      '.job-detail-container .job-area',
      '.job-banner .text-city',
      '.job-detail-box .job-address-desc',
      '.job-detail-box .job-address',
      '.job-detail-container .job-address-desc',
      '.job-detail-container .job-address',
      '.location-address'
    ],
    experience: [
      '.job-detail-box .text-experiece',
      '.job-detail-box .text-experience',
      '.job-detail-container .text-experiece',
      '.job-detail-container .text-experience',
      '.job-banner .text-experiece',
      '.job-banner .text-experience'
    ],
    education: [
      '.job-detail-box .text-degree',
      '.job-detail-container .text-degree',
      '.job-banner .text-degree'
    ],
    tags: [
      '.job-detail-box .job-label-list li',
      '.job-detail-box .job-keyword-list li',
      '.job-detail-box .tag-list li',
      '.job-detail-box .tag-list span',
      '.job-detail-container .job-label-list li',
      '.job-detail-container .job-keyword-list li',
      '.job-detail-container .tag-list li',
      '.job-banner .tag-list li'
    ],
    description: [
      '.job-detail-box .desc',
      '.job-detail-box .job-sec-text',
      '.job-detail-box .job-detail-section .desc',
      '.job-detail-box .job-detail-text',
      '.job-detail-container .desc',
      '.job-detail-container .job-sec-text',
      '.job-detail-container .job-detail-text',
      '.job-sec-text',
      '.job-detail-section .text',
      '.job-desc'
    ],
    opContainer: [
      '.job-detail-box .job-detail-op',
      '.job-detail-box .job-op',
      '.job-detail-box .op-btn',
      '.job-detail-container .job-detail-op',
      '.job-detail-container .job-op',
      '.job-detail-container .op-btn',
      '.job-banner .btn-container',
      '.job-banner .job-op'
    ],
    actionButtons: [
      '.job-detail-box .op-btn-chat',
      '.job-detail-box a.btn-startchat',
      '.job-detail-box a.btn-start-chat',
      '.job-detail-box a.btn-start-im',
      '.job-detail-box .btn-startchat',
      '.job-detail-box .job-detail-op a',
      '.job-detail-box .job-detail-op button',
      '.job-detail-box .job-op a',
      '.job-detail-box .job-op button',
      '.job-detail-box .op-btn a',
      '.job-detail-box .op-btn button',
      '.job-detail-container .op-btn-chat',
      '.job-detail-container a.btn-startchat',
      '.job-detail-container .btn-startchat',
      '.job-detail-container .job-detail-op a',
      '.job-detail-container .job-detail-op button',
      '.job-detail-container .job-op a',
      '.job-detail-container .job-op button',
      '.job-banner a.btn-startchat',
      '.job-banner a.btn-start-chat',
      '.job-banner .btn-startchat',
      'a[ka="boss-job-detail-start-im"]',
      'a[ka*="start-im"]',
      'a[ka*="startchat"]'
    ]
  }),

  modal: Object.freeze({
    containers: [
      '.greet-boss-dialog',
      '.greet-boss-layer',
      '.greet-dialog',
      '.startchat-dialog',
      '.start-chat-dialog',
      '.chat-dialog',
      '.im-dialog',
      '.dialog-boss',
      '.boss-layer__wrapper',
      '.boss-layer__content',
      '.boss-layer',
      '.dialog-wrap',
      '.dialog-container',
      '.dialog-con',
      '.boss-popup',
      '.boss-popup__wrapper',
      '.boss-dialog',
      '.boss-dialog__wrapper',
      '.boss-modal',
      '.el-dialog',
      '.el-message-box__wrapper',
      '.el-message-box',
      '.ant-modal',
      '[role="dialog"]',
      '[role="alertdialog"]',
      '.modal-dialog',
      '.modal',
      '.popup-box',
      '.verify-slider-wrap',
      '.geetest_panel',
      '.nc-container',
      '.security-check'
    ],
    toasts: [
      '.boss-toast',
      '.toast-box',
      '.toast-wrap',
      '.toast-message',
      '.el-message',
      '.ant-message-notice',
      '[role="alert"]'
    ],
    overlays: [
      '.dialog-layer',
      '.boss-layer__mask',
      '.boss-popup-mask',
      '.modal-mask',
      '.modal-backdrop',
      '.verify-mask'
    ],
    clickable: [
      'button',
      'a',
      '[role="button"]',
      '.btn',
      '.btn-sure',
      '.btn-cancel',
      '.btn-outline',
      '.btn-primary',
      '.cancel-btn',
      '.default-btn',
      'span.btn'
    ],
    greetSuccessTexts: ['已向BOSS发送消息', '已向Boss发送消息', '已向boss发送消息'],
    stayHereText: '留在此页',
    continueChatText: '继续沟通'
  }),

  auth: Object.freeze({
    loggedIn: [
      '.nav-figure',
      '.user-nav',
      '.header-user',
      '.user-avatar',
      '.user-info',
      '[ka="header-username"]',
      'a[href*="/web/geek/chat"]',
      'a[href*="/web/geek/resume"]'
    ],
    loggedOut: [
      '.btn-sign-switch',
      '.header-login-btn',
      'a[ka="header-login"]',
      '.login-entry-page',
      '.sign-form',
      '.login-register-content'
    ]
  }),

  chat: Object.freeze({
    conversationList: [
      '.user-list',
      '.geek-list',
      '.chat-user-list',
      '.friend-list',
      '[class*="friend-list"]',
      '[class*="user-list"]'
    ],
    conversationItems: [
      '.geek-item',
      '.friend-content',
      '.user-list .friend-item',
      '.chat-user-item',
      '.conversation-item',
      '[class*="friend-item"]',
      '[class*="geek-item"]'
    ],
    convCompany: [
      '.company-name',
      '.name-box .company',
      '.source-company',
      '[class*="company"]'
    ],
    convTitle: [
      '.job-name',
      '.position-name',
      '.source-job',
      '[class*="job-name"]',
      '[class*="position"]'
    ],
    convLastMsg: [
      '.last-msg-text',
      '.msg-preview',
      '.gray',
      '[class*="last-msg"]'
    ],
    convUnread: [
      '.notice-badge',
      '.unread-num',
      '.badge',
      '[class*="unread"]'
    ],
    activeHeader: [
      '.chat-record .top-info',
      '.chat-conversation .position-content',
      '.position-main',
      '.chat-header'
    ],
    activeHeaderCompany: [
      '.company-name',
      '.base-info .company',
      '[class*="company"]'
    ],
    activeHeaderTitle: [
      '.position-name',
      '.job-name',
      '[class*="position-name"]',
      '[class*="job-name"]'
    ],
    hrMessageBubbles: [
      '.message-item.item-friend',
      '.item-friend',
      '.message-item.hr',
      '.chat-message--hr',
      '.msg-receive',
      '.message-left',
      '[data-sender="hr"]',
      '[data-role="hr"]'
    ]
  })
});

/**
 * 判断元素当前是否对用户可见（兼容真实浏览器 DOM 与轻量 Mock DOM）
 * @param {Element|null|undefined} el
 * @param {Window|null|undefined} [win]
 * @returns {boolean}
 */
export function isElementVisible(el, win) {
  if (!el || typeof el !== 'object') return false;
  if (el.isConnected === false) return false;
  if (el.hidden === true) return false;
  if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') {
    return false;
  }

  // 检查内联样式
  if (el.style) {
    if (el.style.display === 'none' || el.style.visibility === 'hidden' || el.style.visibility === 'collapse') {
      return false;
    }
    if (el.style.opacity === '0') {
      return false;
    }
  }

  // 检查计算样式
  const view = win || el.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const style = view.getComputedStyle(el);
      if (style) {
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
          return false;
        }
        if (style.opacity !== '' && style.opacity !== undefined && Number(style.opacity) === 0) {
          return false;
        }
      }
    } catch {
      // 忽略异常节点
    }
  }

  // 检查边界尺寸（仅当真实提供尺寸且宽高全为 0 时视为不可见）
  if (typeof el.getBoundingClientRect === 'function') {
    try {
      const rect = el.getBoundingClientRect();
      if (rect && rect.width === 0 && rect.height === 0) {
        return false;
      }
    } catch {
      // 忽略
    }
  }

  return true;
}

/**
 * 内部单条选择器匹配
 * @param {string|object} selector
 * @param {Document|Element} root
 * @returns {Element[]}
 */
function querySelectorEntry(selector, root) {
  if (!root) return [];
  try {
    if (typeof selector === 'string') {
      if (typeof root.querySelectorAll !== 'function') return [];
      return Array.from(root.querySelectorAll(selector));
    }
    if (selector && typeof selector === 'object') {
      if (selector.type === 'text') {
        if (typeof root.querySelectorAll !== 'function') return [];
        const tag = selector.tag || '*';
        const target = String(selector.text || '').trim();
        const nodes = Array.from(root.querySelectorAll(tag));
        return nodes.filter((node) => {
          const txt = String(node.textContent || '').trim();
          return selector.exact ? txt === target : txt.includes(target);
        });
      }
      if (selector.type === 'attr' && selector.name) {
        if (typeof root.querySelectorAll !== 'function') return [];
        const attrSel =
          selector.value !== undefined
            ? `[${selector.name}="${selector.value}"]`
            : `[${selector.name}]`;
        return Array.from(root.querySelectorAll(attrSel));
      }
    }
  } catch {
    return [];
  }
  return [];
}

/**
 * 按多级回退选择器列表查找第一个匹配元素
 * @param {Array<string|object>} selectorList
 * @param {Document|Element} [root]
 * @param {{ visibleOnly?: boolean, win?: Window }} [options]
 * @returns {Element|null}
 */
export function findOne(selectorList, root = typeof document !== 'undefined' ? document : null, options = {}) {
  if (!Array.isArray(selectorList) || !root) return null;
  const { visibleOnly = false, win } = options || {};

  for (const selector of selectorList) {
    const matches = querySelectorEntry(selector, root);
    if (!matches.length) continue;
    if (!visibleOnly) return matches[0];
    const visible = matches.find((el) => isElementVisible(el, win));
    if (visible) return visible;
  }
  return null;
}

/**
 * 按多级回退选择器列表查找全部匹配元素
 * @param {Array<string|object>} selectorList
 * @param {Document|Element} [root]
 * @param {{ visibleOnly?: boolean, merge?: boolean, win?: Window }} [options]
 * @returns {Element[]}
 */
export function findAll(selectorList, root = typeof document !== 'undefined' ? document : null, options = {}) {
  if (!Array.isArray(selectorList) || !root) return [];
  const { visibleOnly = false, merge = false, win } = options || {};

  if (!merge) {
    for (const selector of selectorList) {
      const matches = querySelectorEntry(selector, root);
      const filtered = visibleOnly ? matches.filter((el) => isElementVisible(el, win)) : matches;
      if (filtered.length > 0) {
        return Array.from(new Set(filtered));
      }
    }
    return [];
  }

  const collected = new Set();
  for (const selector of selectorList) {
    const matches = querySelectorEntry(selector, root);
    for (const el of matches) {
      if (!visibleOnly || isElementVisible(el, win)) {
        collected.add(el);
      }
    }
  }
  return Array.from(collected);
}
