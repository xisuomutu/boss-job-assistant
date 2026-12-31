/**
 * BOSS 直聘 DOM 适配与安全校验层
 * 纯函数优先，全部函数支持显式注入 (doc, win) 以便单元测试与本地 Mock 页面直接复用
 * 严格遵循：只读解析、防串岗强校验、按钮唯一性/禁区拦截、零风控绕过
 */

import {
  FORBIDDEN_ACTION_KEYWORDS,
  PAGE_TYPES,
  RISK_CONTROL_KEYWORDS
} from '../shared/constants.js';
import { cleanText, createScreenWakeLockController, isAllowedBossHost } from '../shared/utils.js';
import { SELECTORS, findAll, findOne, isElementVisible } from './selectors.js';

const COMM_LIMIT_KEYWORDS = Object.freeze([
  '您已达到沟通上限',
  '达到沟通上限',
  '沟通已达上限',
  '今日沟通次数已达上限',
  '今日沟通已达上限',
  '沟通次数已用完',
  '开聊次数已达上限',
  '沟通人数已达上限',
  '今日打招呼已达上限'
]);

const COMM_LIMIT_PATTERNS = Object.freeze([
  /您?(?:今日|今天)已(?:与|跟)\s*\d+\s*位\s*boss\s*沟通(?:[，,\s]*(?:休息一下|明天再来)|(?![^。！!]{0,24}(?:还剩|仅剩|剩余|还可)))/i,
  /休息一下[，,\s]*明天再来/,
  /(?:今日|今天)沟通(?:次数|人数)?已(?:达|达到)上限/
]);

const COMM_QUOTA_WARNING_PATTERNS = Object.freeze([
  /(?:今日|今天)?(?:还剩|仅剩|剩余)\s*\d+\s*(?:位|个|次|份)?\s*(?:boss|老板)?(?:可沟通|可聊|可投|沟通机会|沟通次数|开聊)/i,
  /(?:今日|今天)?还(?:可|能)(?:与|跟)?\s*\d+\s*(?:位|个)?\s*boss\s*沟通/i,
  /您?(?:今日|今天)已(?:与|跟)\s*\d+\s*(?:位|个)?\s*boss\s*沟通[^。！!]{0,24}(?:还剩|仅剩|剩余|还可)/i,
  /沟通(?:次数|额度|上限)(?:即将|快要)(?:用完|达到上限|达上限)/i
]);

/** 零 class 依赖文本锚点仅识别强特征风控词，避免误伤常规页面文案 */
const STRICT_TEXT_ANCHOR_RISK_KEYWORDS = Object.freeze([
  '安全验证',
  '行为验证',
  '滑块验证',
  '滑动验证',
  '拖动滑块',
  '人机验证',
  '异常访问',
  '操作过于频繁',
  '账号异常'
]);

const JOB_CONTENT_CONTAINER_CLASSES = new Set([
  'job-detail-box',
  'job-detail-container',
  'job-detail-body',
  'rec-job-list',
  'job-list-box',
  'job-card-box',
  'job-card-wrapper',
  'job-sec-text',
  'chat-record'
]);

function isCommunicationLimitText(txt) {
  if (!txt) return false;
  if (COMM_LIMIT_KEYWORDS.some((kw) => txt.includes(kw))) return true;
  if (COMM_QUOTA_WARNING_PATTERNS.some((re) => re.test(txt))) return false;
  return COMM_LIMIT_PATTERNS.some((re) => re.test(txt));
}

function isCommunicationQuotaWarningText(txt) {
  if (!txt) return false;
  if (COMM_LIMIT_KEYWORDS.some((kw) => txt.includes(kw))) return false;
  return COMM_QUOTA_WARNING_PATTERNS.some((re) => re.test(txt));
}

/** 统一根据弹窗/浮层文本分类阻断类型 */
function classifyBlockerText(txt, { allowUnknown = false, strictRiskOnly = false } = {}) {
  const clean = cleanText(txt);
  if (!clean) return null;

  if (isCommunicationLimitText(clean)) {
    return {
      blocked: true,
      kind: 'communication_limit',
      message: `检测到 BOSS 直聘提示「今日沟通已达上限」：${clean.slice(0, 80)}`,
      detail: clean.slice(0, 120)
    };
  }

  if (isCommunicationQuotaWarningText(clean)) {
    return {
      blocked: true,
      kind: 'communication_quota_warning',
      message: `检测到 BOSS 直聘剩余沟通额度提醒：${clean.slice(0, 80)}`,
      detail: clean.slice(0, 120)
    };
  }

  if (!strictRiskOnly && LOGIN_BLOCK_KEYWORDS.some((kw) => clean.includes(kw))) {
    return {
      blocked: true,
      kind: 'login_required',
      message: '检测到登录失效或登录弹窗，已暂停执行，请重新登录后再操作。',
      detail: clean.slice(0, 120)
    };
  }

  if (RESUME_PROMPT_KEYWORDS.some((kw) => clean.includes(kw))) {
    return {
      blocked: true,
      kind: 'resume_prompt',
      message: '检测到平台要求完善/上传简历弹窗，本插件不自动操作简历，已暂停执行。',
      detail: clean.slice(0, 120)
    };
  }

  const riskPool = strictRiskOnly ? STRICT_TEXT_ANCHOR_RISK_KEYWORDS : RISK_CONTROL_KEYWORDS;
  const hitRisk = riskPool.find((kw) => clean.includes(kw));
  if (hitRisk) {
    return {
      blocked: true,
      kind: 'risk_control',
      message: `检测到风控/验证提示（「${hitRisk}」），已立即熔断暂停，请人工确认页面状态。`,
      detail: clean.slice(0, 120)
    };
  }

  if (allowUnknown) {
    return {
      blocked: true,
      kind: 'unknown_modal',
      message: '检测到未知阻断弹窗，为防止误操作已自动暂停执行，请人工查看页面后决定是否恢复。',
      detail: clean.slice(0, 120)
    };
  }

  return null;
}

/** 判断节点是否位于职位列表/职位详情正文区域内（避免把岗位描述文本误判为平台弹窗） */
function isInsideJobContentArea(el, win) {
  if (!el) return false;
  let selfPos = '';
  try {
    selfPos = el.style?.position || win?.getComputedStyle?.(el)?.position || '';
  } catch {
    selfPos = '';
  }
  if (selfPos === 'fixed') return false;

  let cursor = el;
  while (cursor) {
    const classStr = typeof cursor.className === 'string' ? cursor.className : '';
    if (classStr) {
      const parts = classStr.split(/\s+/);
      if (parts.some((cls) => JOB_CONTENT_CONTAINER_CLASSES.has(cls))) {
        return true;
      }
    }
    cursor = cursor.parentElement || null;
  }
  return false;
}

/** 零 class 依赖已知阻断弹窗文本锚点兜底（捕获 BOSS 自定义类名上限/额度提醒/风控弹窗） */
function findKnownBlockerByTextAnchor(doc, win) {
  const root = doc?.body || doc;
  if (!root || typeof root.querySelectorAll !== 'function') return null;

  let nodes = [];
  try {
    nodes = Array.from(root.querySelectorAll('div, section, article, aside, form, p'));
  } catch {
    return null;
  }

  const candidates = [];
  for (const el of nodes) {
    if (!el || el === doc.body || el === doc.documentElement) continue;
    if (!isElementVisible(el, win)) continue;
    if (isInsideJobContentArea(el, win)) continue;

    // 跳过包裹了整个职位列表或详情区的页面根布局容器
    if (
      typeof el.querySelector === 'function' &&
      el.querySelector('.job-card-box, .job-card-wrapper, .job-detail-box, .job-detail-container, .rec-job-list')
    ) {
      continue;
    }

    const txt = getElementText(el);
    if (!txt || txt.length < 4 || txt.length > 400) continue;
    if (isGreetSuccessModalElement(el)) continue;

    const classified = classifyBlockerText(txt, { allowUnknown: false, strictRiskOnly: true });
    if (classified) {
      candidates.push({ el, len: txt.length, classified });
    }
  }

  if (candidates.length === 0) return null;
  const innermost = candidates.filter(
    (item) =>
      !candidates.some(
        (other) =>
          other.el !== item.el &&
          typeof item.el.contains === 'function' &&
          item.el.contains(other.el)
      )
  );
  const pool = innermost.length > 0 ? innermost : candidates;
  pool.sort((a, b) => a.len - b.len);
  return pool[0].classified;
}

const LOGIN_BLOCK_KEYWORDS = Object.freeze([
  '请先登录',
  '登录已过期',
  '登录失效',
  '扫码登录',
  '手机号登录',
  '重新登录',
  '账号已退出'
]);

const RESUME_PROMPT_KEYWORDS = Object.freeze([
  '完善在线简历',
  '请先完善简历',
  '完善简历',
  '上传附件简历',
  '创建在线简历',
  '补充求职期望'
]);

const NON_CHAT_SECONDARY_TEXTS = new Set([
  '收藏',
  '已收藏',
  '感兴趣',
  '取消感兴趣',
  '不感兴趣',
  '举报',
  '分享',
  '微信扫码',
  '查看地图',
  '地图',
  '展开',
  '收起'
]);

const EXPERIENCE_TAG_RE =
  /(经验不限|不限经验|应届|在校|实习|\d+\s*[-~至]\s*\d+\s*年|\d+\s*年以上|\d+\s*年以内|1年以内|10年以上)/;
const EDUCATION_TAG_RE =
  /(学历不限|不限学历|博士|硕士|研究生|本科|大专|专科|中专|中技|高中|初中)/;

/** 识别 BOSS 直聘猎头/代招常见的企业匿名脱敏名称（如「北京某大型人力资源服务公司」「某知名互联网公司」） */
const ANONYMIZED_COMPANY_RE =
  /(?:^|[\u4e00-\u9fa5]{1,6})某(?:大型|知名|著名|上市|头部|领先|世界500强|500强|外资|国企|央企|跨国|独角兽|互联网|科技|软件|人工智能|信息|通信|电子|金融|银行|证券|基金|保险|医疗|医药|生物|教育|新能源|汽车|电商|制造|消费|物流|地产|文化|传媒|咨询|人力资源|集团|企业|公司|机构|研究院|实验室)/;
const ANONYMIZED_COMPANY_FALLBACK_RE =
  /^(?:[\u4e00-\u9fa5]{2,6})?某[\u4e00-\u9fa5A-Za-z0-9]{1,18}(?:公司|企业|集团|机构|厂|银行|科技|软件|网络|服务)$/;

function isAnonymizedCompanyName(raw) {
  const text = cleanText(raw);
  if (!text) return false;
  return ANONYMIZED_COMPANY_RE.test(text) || ANONYMIZED_COMPANY_FALLBACK_RE.test(text);
}

/** 提取职位描述纯文本，剔除 BOSS 反爬内嵌的 <style>/<script>/<noscript> 标签代码 */
function extractCleanDescriptionText(el) {
  if (!el) return '';
  if (typeof el.cloneNode === 'function') {
    try {
      const clone = el.cloneNode(true);
      if (typeof clone.querySelectorAll === 'function') {
        const noiseNodes = clone.querySelectorAll('style, script, noscript');
        for (const node of noiseNodes) {
          if (typeof node.remove === 'function') {
            node.remove();
          } else if (node.parentElement && Array.isArray(node.parentElement.children)) {
            node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
          }
        }
      }
      return cleanText(clone.textContent || '');
    } catch {
      // 回退至遍历收集
    }
  }
  if (Array.isArray(el.children) && el.children.length > 0) {
    const collect = (node) => {
      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') return '';
      if (Array.isArray(node.children) && node.children.length > 0) {
        return [node._text || '', ...node.children.map(collect)].join(' ');
      }
      return node.textContent || '';
    };
    return cleanText(collect(el));
  }
  return cleanText(el.textContent || '');
}

function getDefaultDoc(doc) {
  return doc || (typeof document !== 'undefined' ? document : null);
}

function getDefaultWin(win, doc) {
  return win || doc?.defaultView || (typeof window !== 'undefined' ? window : null);
}

function getElementText(el) {
  if (!el) return '';
  return cleanText(el.textContent || '');
}

/** 将中文/英文文本做归一化，用于防串岗交叉比对 */
function normalizeCompareText(str) {
  return cleanText(str)
    .toLowerCase()
    .replace(/[\s·•\-—_()（）[\]【】/\\,，.。:：;；!！?？'"“”‘’~～]/g, '');
}

/** 去除常见公司后缀用于防串岗比对 */
function normalizeCompanyForMatch(str) {
  return normalizeCompareText(str).replace(/(有限责任公司|股份有限公司|有限公司|集团)$/, '');
}

/** 从薪资文案中提取基础数值区间（如 "25-45K·15薪" -> [25, 45]） */
function extractSalaryNumericPair(raw) {
  const txt = cleanText(raw).toLowerCase();
  if (!txt) return null;
  const m = txt.match(/(\d+(?:\.\d+)?)\s*[-~至]\s*(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2])];
}

/** 判断两个元素集合中是否存在父子包含关系，保留顶层可点击节点避免重复计数 */
function dedupeNestedElements(elements) {
  const unique = Array.from(new Set(elements.filter(Boolean)));
  return unique.filter((el) => {
    return !unique.some((other) => other !== el && typeof other.contains === 'function' && other.contains(el));
  });
}

/** 从 URL 字符串提取 BOSS jobId */
export function extractJobIdFromUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const pathMatch =
    url.match(/\/job[_-]?detail\/([A-Za-z0-9_~.-]+?)(?:\.html|[?#]|$)/i) ||
    url.match(/\/position\/detail\/([A-Za-z0-9_~.-]+?)(?:\.html|[?#]|$)/i);
  if (pathMatch && pathMatch[1]) {
    return pathMatch[1];
  }
  try {
    const parsed = new URL(url, 'https://www.zhipin.com');
    return (
      parsed.searchParams.get('jobId') ||
      parsed.searchParams.get('encryptJobId') ||
      parsed.searchParams.get('lid') ||
      ''
    );
  } catch {
    return '';
  }
}

/** 判断指定弹窗元素是否为“已向BOSS发送消息”确认弹窗 */
function isGreetSuccessModalElement(el) {
  if (!el) return false;
  const text = getElementText(el).toLowerCase();
  return SELECTORS.modal.greetSuccessTexts.some((kw) => text.includes(kw.toLowerCase()));
}

/** 判断是否为本地离线 Mock 演示页（仅允许 file: / localhost / 127.0.0.1 且带显式标记） */
function isLocalMockPage(doc, parsedUrl) {
  const root = doc?.documentElement;
  const mockFlag =
    root?.getAttribute?.('data-bja-mock') === 'true' ||
    root?.dataset?.bjaMock === 'true';
  if (!mockFlag) return false;
  if (!parsedUrl) return true;
  const protocol = parsedUrl.protocol;
  const host = parsedUrl.hostname.toLowerCase();
  return protocol === 'file:' || host === 'localhost' || host === '127.0.0.1';
}

/**
 * 1. 检测当前页面类型与登录状态
 * @returns {{ pageType: string, loggedIn: boolean, supported: boolean, canAutoExec: boolean, url: string, host: string, reason: string }}
 */
export function detectPage(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  const url = String(w?.location?.href || d?.location?.href || '');

  let parsed = null;
  try {
    if (url) parsed = new URL(url);
  } catch {
    parsed = null;
  }

  const host = parsed?.hostname?.toLowerCase() || '';
  const mockMode = isLocalMockPage(d, parsed);

  if (!mockMode && !isAllowedBossHost(host)) {
    return {
      pageType: PAGE_TYPES.UNSUPPORTED,
      loggedIn: false,
      supported: false,
      canAutoExec: false,
      url,
      host,
      reason: '当前页面不在 BOSS 直聘支持域名（zhipin.com / boss.cn）范围内'
    };
  }

  // 允许本地 Mock 页面通过 data-bja-page-type 模拟页面切换（如切换聊天页）
  const mockPageType = mockMode
    ? d?.documentElement?.getAttribute?.('data-bja-page-type') || d?.documentElement?.dataset?.bjaPageType || ''
    : '';

  const pathname = (parsed?.pathname || '').toLowerCase();
  let pageType = PAGE_TYPES.UNSUPPORTED;

  if (mockPageType && Object.values(PAGE_TYPES).includes(mockPageType)) {
    pageType = mockPageType;
  } else if (/\/web\/user\/|\/user\/login|\/login\b/.test(pathname)) {
    pageType = PAGE_TYPES.LOGIN;
  } else if (/\/web\/geek\/chat|\/geek\/chat|\/chat\/|\/im\//.test(pathname)) {
    pageType = PAGE_TYPES.CHAT;
  } else if (/\/job[_-]?detail\//.test(pathname)) {
    pageType = PAGE_TYPES.JOB_DETAIL;
  } else if (
    /\/web\/geek\/job|\/web\/geek\/recommend|\/c\d+\/|\/job_list|\/web\/job/.test(pathname) ||
    Boolean(findOne(SELECTORS.list.cards, d, { visibleOnly: true, win: w }))
  ) {
    pageType = PAGE_TYPES.JOB_SEARCH;
  } else if (Boolean(findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w }))) {
    pageType = PAGE_TYPES.JOB_DETAIL;
  }

  // 判断登录状态
  let loggedIn = false;
  if (pageType === PAGE_TYPES.LOGIN) {
    loggedIn = false;
  } else if (d?.body?.getAttribute?.('data-logged-in') === 'false' || d?.body?.dataset?.loggedIn === 'false') {
    loggedIn = false;
  } else if (d?.body?.getAttribute?.('data-logged-in') === 'true' || d?.body?.dataset?.loggedIn === 'true') {
    loggedIn = true;
  } else {
    const hasLoggedInDom = Boolean(findOne(SELECTORS.auth.loggedIn, d, { visibleOnly: true, win: w }));
    const hasLoggedOutDom = Boolean(findOne(SELECTORS.auth.loggedOut, d, { visibleOnly: true, win: w }));

    if (hasLoggedInDom) {
      loggedIn = true;
    } else if (hasLoggedOutDom) {
      loggedIn = false;
    } else if (pageType === PAGE_TYPES.CHAT) {
      loggedIn = Boolean(findOne(SELECTORS.chat.conversationList, d, { visibleOnly: true, win: w }));
    } else if (pageType === PAGE_TYPES.JOB_SEARCH || pageType === PAGE_TYPES.JOB_DETAIL) {
      // 极简测试 DOM 无顶部导航栏时，以核心业务卡片/详情存在且无登录弹窗作为登录态推断
      const hasCoreDom = Boolean(
        findOne(SELECTORS.list.cards, d, { visibleOnly: true, win: w }) ||
        findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w })
      );
      loggedIn = hasCoreDom;
    }
  }

  // 若当前可见弹窗为登录弹窗，强制判定未登录
  if (loggedIn && d) {
    const visibleModals = findAll(SELECTORS.modal.containers, d, { visibleOnly: true, merge: true, win: w });
    for (const modal of visibleModals) {
      if (isGreetSuccessModalElement(modal)) continue;
      const txt = getElementText(modal);
      if (LOGIN_BLOCK_KEYWORDS.some((kw) => txt.includes(kw))) {
        loggedIn = false;
        break;
      }
    }
  }

  const supported =
    pageType === PAGE_TYPES.JOB_SEARCH ||
    pageType === PAGE_TYPES.JOB_DETAIL ||
    pageType === PAGE_TYPES.CHAT;
  const canAutoExec =
    loggedIn && (pageType === PAGE_TYPES.JOB_SEARCH || pageType === PAGE_TYPES.JOB_DETAIL);

  let reason = '';
  if (!supported) {
    reason = pageType === PAGE_TYPES.LOGIN ? '当前位于登录页，请先登录 BOSS 直聘' : '当前页面不是支持的 BOSS 职位页或聊天页';
  } else if (!loggedIn) {
    reason = '未检测到 BOSS 直聘登录状态，请先登录账号';
  }

  return {
    pageType,
    loggedIn,
    supported,
    canAutoExec,
    url,
    host,
    reason
  };
}

/**
 * 2. 检测验证码、安全验证、沟通上限、登录失效、完善简历弹窗或未知阻断遮罩
 * 仅只读检测并立即触发熔断，绝不做任何绕过或自动处理
 * @returns {{ blocked: boolean, kind: string|null, message: string, detail?: string }}
 */
export function detectRiskOrBlocker(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) return { blocked: false, kind: null, message: '' };

  // A. URL 级验证页拦截
  const url = String(w?.location?.href || d?.location?.href || '').toLowerCase();
  if (/verify-slider|\/safe\/verify|captcha|security-check/.test(url)) {
    return {
      blocked: true,
      kind: 'risk_control',
      message: '当前页面已跳转至平台安全验证/验证码页，已自动暂停执行，请人工完成验证。'
    };
  }

  // B. 显式验证码/安全验证组件检测
  const captchaSelectors = [
    '.verify-slider-wrap',
    '.geetest_panel',
    '.nc-container',
    '.security-check',
    'iframe[src*="captcha"]',
    'iframe[src*="verify"]',
    '[data-bja-blocker="captcha"]'
  ];
  const captchaEl = findOne(captchaSelectors, d, { visibleOnly: true, win: w });
  if (captchaEl) {
    return {
      blocked: true,
      kind: 'risk_control',
      message: '检测到验证码或人机安全验证组件，已立即暂停执行，请人工处理。',
      detail: getElementText(captchaEl).slice(0, 120)
    };
  }

  // C. 检查页面上所有可见弹窗/对话框
  const rawModals = findAll(SELECTORS.modal.containers, d, { visibleOnly: true, merge: true, win: w });
  const visibleModals = dedupeNestedElements(rawModals);
  let hasVisibleGreetSuccessModal = false;

  for (const modal of visibleModals) {
    if (isGreetSuccessModalElement(modal)) {
      hasVisibleGreetSuccessModal = true;
      continue;
    }

    const txt = getElementText(modal);
    const hasInteractiveChild = Boolean(
      typeof modal.querySelector === 'function' &&
      modal.querySelector('button, a, input, iframe, canvas')
    );
    if (txt.length < 2 && !hasInteractiveChild) {
      continue;
    }

    const classified = classifyBlockerText(txt, { allowUnknown: true, strictRiskOnly: false });
    if (classified) {
      return classified;
    }
  }

  // C2. 检查可见轻提示 Toast（仅对明确命中上限/额度提醒/风控/登录/简历关键词的提示触发熔断）
  const rawToasts = findAll(SELECTORS.modal.toasts, d, { visibleOnly: true, merge: true, win: w });
  for (const toast of dedupeNestedElements(rawToasts)) {
    if (isGreetSuccessModalElement(toast)) continue;
    const txt = getElementText(toast);
    if (!txt || txt.length > 400) continue;
    const classified = classifyBlockerText(txt, { allowUnknown: false, strictRiskOnly: false });
    if (classified) {
      return classified;
    }
  }

  // C3. 零 class 依赖已知弹窗文本锚点兜底（覆盖 BOSS 新版自定义类名上限/120份剩余提醒/风控弹窗）
  const anchorHit = findKnownBlockerByTextAnchor(d, w);
  if (anchorHit) {
    return anchorHit;
  }

  // D. 检查是否存在无伴随成功弹窗的未知遮罩层
  if (!hasVisibleGreetSuccessModal) {
    const visibleOverlay = findOne(SELECTORS.modal.overlays, d, { visibleOnly: true, win: w });
    if (visibleOverlay) {
      const overlayText = getElementText(visibleOverlay);
      return {
        blocked: true,
        kind: 'unknown_modal',
        message: '检测到未知页面遮罩层，已自动暂停执行，请人工检查页面状态。',
        detail: overlayText.slice(0, 120)
      };
    }
  }

  // E. 整页风控/异常插页检测（页面既无职位卡片也无聊天列表时扫描正文）
  const hasNormalContent = Boolean(
    findOne(SELECTORS.list.cards, d, { visibleOnly: true, win: w }) ||
    findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w }) ||
    findOne(SELECTORS.chat.conversationList, d, { visibleOnly: true, win: w })
  );
  if (!hasNormalContent && d.body) {
    const bodyText = getElementText(d.body);
    const bodyClassified = classifyBlockerText(bodyText, { allowUnknown: false, strictRiskOnly: false });
    if (bodyClassified) {
      return bodyClassified;
    }
  }

  return { blocked: false, kind: null, message: '' };
}

/** 从标签列表中提取经验/学历文本 */
function extractExpEduFromTags(tags) {
  let experienceRaw = '';
  let educationRaw = '';
  for (const tag of tags) {
    if (!experienceRaw && EXPERIENCE_TAG_RE.test(tag)) {
      experienceRaw = tag;
      continue;
    }
    if (!educationRaw && EDUCATION_TAG_RE.test(tag)) {
      educationRaw = tag;
    }
  }
  return { experienceRaw, educationRaw };
}

/**
 * 3. 只读扫描当前左侧列表所有可见职位卡片
 * 绝不点击、绝不修改 DOM
 */
export function scanJobCards(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) return [];

  const cards = findAll(SELECTORS.list.cards, d, { visibleOnly: true, win: w });
  const results = [];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const linkEl = findOne(SELECTORS.list.cardLink, card, { win: w });
    let url = '';
    if (linkEl) {
      const rawHref = linkEl.getAttribute?.('href') || linkEl.href || '';
      if (rawHref && !rawHref.startsWith('javascript:')) {
        try {
          url = new URL(rawHref, w?.location?.href || 'https://www.zhipin.com').href;
        } catch {
          url = rawHref;
        }
      }
    }

    const urlJobId = extractJobIdFromUrl(url);
    const domJobId =
      card.getAttribute?.('data-jobid') ||
      card.getAttribute?.('data-job-id') ||
      card.getAttribute?.('data-encrypt-id') ||
      card.dataset?.jobid ||
      card.dataset?.jobId ||
      linkEl?.getAttribute?.('data-jobid') ||
      '';

    const title = getElementText(findOne(SELECTORS.list.cardTitle, card, { win: w }));
    const salaryRaw = getElementText(findOne(SELECTORS.list.cardSalary, card, { win: w }));
    const company = getElementText(findOne(SELECTORS.list.cardCompany, card, { win: w }));
    const cityRaw = getElementText(findOne(SELECTORS.list.cardCity, card, { win: w }));

    const tagEls = findAll(SELECTORS.list.cardTags, card, { visibleOnly: false, win: w });
    const tags = Array.from(
      new Set(
        tagEls
          .filter((el) => !el.classList?.contains('bja-badge'))
          .map((el) => getElementText(el))
          .filter(Boolean)
      )
    );

    const { experienceRaw: tagExp, educationRaw: tagEdu } = extractExpEduFromTags(tags);
    const experienceRaw =
      getElementText(card.querySelector?.('.job-experience, .text-experiece, .text-experience')) || tagExp;
    const educationRaw =
      getElementText(card.querySelector?.('.job-education, .text-degree')) || tagEdu;

    // 检查卡片自身是否已标记“已沟通/继续沟通”（排除本插件注入的 .bja-badge）
    let alreadyCommunicated =
      card.getAttribute?.('data-communicated') === 'true' ||
      card.dataset?.communicated === 'true' ||
      Boolean(findOne(SELECTORS.list.cardCommunicated, card, { win: w }));

    if (!alreadyCommunicated && typeof card.querySelectorAll === 'function') {
      const cardBtns = Array.from(card.querySelectorAll('a, button, span'));
      for (const el of cardBtns) {
        if (el.classList?.contains('bja-badge')) continue;
        const t = getElementText(el);
        if (t === '继续沟通' || t === '已沟通') {
          alreadyCommunicated = true;
          break;
        }
      }
    }

    results.push({
      cardIndex: i,
      element: card,
      jobId: urlJobId || domJobId || '',
      urlJobId: urlJobId || '',
      domJobId: domJobId || '',
      title,
      company,
      salaryRaw,
      cityRaw,
      experienceRaw,
      educationRaw,
      tags,
      url,
      alreadyCommunicated
    });
  }

  return results;
}

/**
 * 4. 发送前按钮唯一性与危险语义强校验
 * - 命中 FORBIDDEN_ACTION_KEYWORDS（投递简历/申请/上传附件/修改简历）→ status: 'forbidden'
 * - 存在多个候选沟通按钮或语义不明确 → status: 'ambiguous'
 * - 按钮为「继续沟通/已沟通」 → status: 'already_communicated'
 * - 唯一且文案严格等于「立即沟通」 → status: 'ready'
 */
export function inspectActionButton(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) {
    return { status: 'missing', element: null, text: '', reason: '页面文档不可用' };
  }

  const panel = findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w });
  if (!panel) {
    return { status: 'missing', element: null, text: '', reason: '未找到可见的职位详情面板' };
  }

  // 收集详情操作栏与主按钮候选集合（严格限定在详情面板内部，避免全局导航误伤）
  const collected = [];
  const opContainers = findAll(SELECTORS.detail.opContainer, d, { visibleOnly: true, merge: true, win: w })
    .filter((node) => (typeof panel.contains === 'function' ? panel.contains(node) || node === panel : true));

  for (const opBar of opContainers) {
    if (typeof opBar.querySelectorAll === 'function') {
      const btns = Array.from(opBar.querySelectorAll('a, button, [role="button"], .btn'))
        .filter((el) => isElementVisible(el, w));
      collected.push(...btns);
    }
  }

  const matchedActionBtns = findAll(SELECTORS.detail.actionButtons, d, { visibleOnly: true, merge: true, win: w })
    .filter((el) => (typeof panel.contains === 'function' ? panel.contains(el) : true));
  collected.push(...matchedActionBtns);

  // 回退：若详情面板无标准 opContainer 类名，在 panel 内检索含“沟通”或禁区词的可见按钮
  if (collected.length === 0 && typeof panel.querySelectorAll === 'function') {
    const fallbackBtns = Array.from(panel.querySelectorAll('a, button, [role="button"]'))
      .filter((el) => isElementVisible(el, w))
      .filter((el) => {
        const t = getElementText(el);
        return (
          t.includes('沟通') ||
          FORBIDDEN_ACTION_KEYWORDS.some((kw) => t.includes(kw))
        );
      });
    collected.push(...fallbackBtns);
  }

  const candidates = dedupeNestedElements(collected);

  // 第一优先级：禁区语义检查（主按钮及同操作栏邻近操作均不得命中投递/申请/简历相关词）
  for (const el of candidates) {
    const text = getElementText(el);
    const aria = cleanText(el.getAttribute?.('aria-label') || '');
    const title = cleanText(el.getAttribute?.('title') || '');
    const combined = `${text} ${aria} ${title}`.trim();
    const hitForbidden = FORBIDDEN_ACTION_KEYWORDS.find((kw) => combined.includes(kw));
    if (hitForbidden) {
      return {
        status: 'forbidden',
        element: null,
        text: text || hitForbidden,
        reason: `详情操作区命中禁止触发的危险语义「${hitForbidden}」（按钮：「${text || aria || title}」），已绝对阻止点击`
      };
    }
  }

  // 过滤掉明确的次要非沟通按钮（如收藏、举报、分享）
  const chatCandidates = candidates.filter((el) => {
    const text = getElementText(el);
    if (!text) return false;
    if (NON_CHAT_SECONDARY_TEXTS.has(text)) return false;
    const cls = String(el.className || '');
    const ka = String(el.getAttribute?.('ka') || '');
    return (
      text.includes('沟通') ||
      text.includes('打招呼') ||
      text.includes('聊一聊') ||
      /start[-_]?chat|start[-_]?im|op-btn-chat/i.test(`${cls} ${ka}`)
    );
  });

  const exactReady = [];
  const alreadyComm = [];
  const otherChat = [];

  for (const el of chatCandidates) {
    const text = getElementText(el);
    if (text === '立即沟通') {
      exactReady.push(el);
    } else if (text.includes('继续沟通') || text.includes('已沟通')) {
      alreadyComm.push(el);
    } else {
      otherChat.push(el);
    }
  }

  // 存在多个「立即沟通」或并存其他不明沟通按钮 -> 歧义阻断
  if (exactReady.length > 1 || (exactReady.length === 1 && otherChat.length > 0)) {
    return {
      status: 'ambiguous',
      element: null,
      text: exactReady.map(getElementText).join(' / '),
      reason: `右侧详情面板存在 ${exactReady.length + otherChat.length} 个候选沟通按钮，无法唯一确认目标按钮`
    };
  }

  if (exactReady.length === 1) {
    let target = exactReady[0];
    // 若命中的是外层包装容器而非原生 <a>/<button>，优先下钻到唯一同名内层可点击元素
    const tagUpper = String(target.tagName || '').toUpperCase();
    if (tagUpper !== 'A' && tagUpper !== 'BUTTON' && typeof target.querySelectorAll === 'function') {
      const innerInteractive = Array.from(target.querySelectorAll('a, button')).filter(
        (child) => isElementVisible(child, w) && getElementText(child) === '立即沟通'
      );
      if (innerInteractive.length === 1) {
        target = innerInteractive[0];
      }
    }
    const isDisabled =
      Boolean(target.disabled) ||
      target.getAttribute?.('aria-disabled') === 'true' ||
      target.classList?.contains('disabled') ||
      target.classList?.contains('is-disabled');
    if (isDisabled) {
      return {
        status: 'disabled',
        element: null,
        text: '立即沟通',
        reason: '「立即沟通」按钮当前处于禁用状态'
      };
    }
    return {
      status: 'ready',
      element: target,
      text: '立即沟通',
      reason: ''
    };
  }

  if (alreadyComm.length >= 1) {
    return {
      status: 'already_communicated',
      element: alreadyComm[0],
      text: getElementText(alreadyComm[0]),
      reason: '该职位右侧按钮已显示为「继续沟通/已沟通」'
    };
  }

  if (otherChat.length >= 1) {
    return {
      status: 'ambiguous',
      element: null,
      text: getElementText(otherChat[0]),
      reason: `主操作按钮文案非标准「立即沟通」（当前为「${getElementText(otherChat[0])}」），阻止自动点击`
    };
  }

  return {
    status: 'missing',
    element: null,
    text: '',
    reason: '未在右侧详情面板定位到唯一的「立即沟通」按钮'
  };
}

/**
 * 5. 读取右侧职位详情面板完整信息与按钮状态
 */
export function readRightDetail(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) return null;

  const panel = findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w });
  if (!panel) return null;

  const title = getElementText(findOne(SELECTORS.detail.title, d, { visibleOnly: true, win: w }));
  const salaryRaw = getElementText(findOne(SELECTORS.detail.salary, d, { visibleOnly: true, win: w }));

  const companyEl = findOne(SELECTORS.detail.company, d, { visibleOnly: true, win: w });
  let company = getElementText(companyEl);
  // 若回退命中 .boss-info-attr（格式常为 "公司名 · 招聘者职位"），截取公司名段
  if (company && companyEl?.classList?.contains('boss-info-attr') && company.includes('·')) {
    company = cleanText(company.split('·')[0]);
  }

  const cityRaw = getElementText(findOne(SELECTORS.detail.city, d, { visibleOnly: true, win: w }));
  const tagEls = findAll(SELECTORS.detail.tags, d, { visibleOnly: false, win: w });
  const tags = Array.from(new Set(tagEls.map((el) => getElementText(el)).filter(Boolean)));
  const { experienceRaw: tagExp, educationRaw: tagEdu } = extractExpEduFromTags(tags);

  const experienceRaw =
    getElementText(findOne(SELECTORS.detail.experience, d, { visibleOnly: true, win: w })) || tagExp;
  const educationRaw =
    getElementText(findOne(SELECTORS.detail.education, d, { visibleOnly: true, win: w })) || tagEdu;

  const descEl = findOne(SELECTORS.detail.description, d, { visibleOnly: true, win: w });
  const description = extractCleanDescriptionText(descEl);

  const detailLink =
    typeof panel.querySelector === 'function'
      ? panel.querySelector('a[href*="job_detail"], a[href*="job-detail"]')
      : null;
  let url = '';
  if (detailLink) {
    const rawHref = detailLink.getAttribute?.('href') || detailLink.href || '';
    if (rawHref && !rawHref.startsWith('javascript:')) {
      try {
        url = new URL(rawHref, w?.location?.href || 'https://www.zhipin.com').href;
      } catch {
        url = rawHref;
      }
    }
  }
  if (!url) {
    url = String(w?.location?.href || d?.location?.href || '');
  }

  const panelJobId =
    panel.getAttribute?.('data-jobid') ||
    panel.getAttribute?.('data-job-id') ||
    panel.dataset?.jobid ||
    panel.dataset?.jobId ||
    extractJobIdFromUrl(url) ||
    '';

  const actionButton = inspectActionButton(d, w);

  return {
    jobId: panelJobId,
    title,
    company,
    salaryRaw,
    cityRaw,
    experienceRaw,
    educationRaw,
    tags,
    description,
    url,
    actionButton,
    alreadyCommunicated: actionButton.status === 'already_communicated'
  };
}

/**
 * 6. 防串岗强校验：校验当前右侧详情是否与刚刚点击的左侧卡片为同一岗位
 * 校验项：jobId（双侧皆有时必须严格一致）、职位名归一化匹配、公司名归一化匹配、薪资区间交叉校验
 * @returns {{ matched: boolean, reason: string }}
 */
export function verifyDetailMatchesCard(card, detail) {
  if (!card || !detail) {
    return { matched: false, reason: '卡片或右侧详情为空，无法完成防串岗校验' };
  }

  // 1) 若双侧均含显式 jobId，必须严格一致
  if (card.jobId && detail.jobId && card.jobId !== detail.jobId) {
    return {
      matched: false,
      reason: `岗位 ID 不一致（左侧 ${card.jobId} vs 右侧 ${detail.jobId}），疑似右侧未同步`
    };
  }

  // 2) 职位名强制校验
  const normCardTitle = normalizeCompareText(card.title);
  const normDetailTitle = normalizeCompareText(detail.title);
  if (!normCardTitle || !normDetailTitle) {
    return { matched: false, reason: '卡片或右侧详情缺少职位名称，防串岗校验失败' };
  }

  const shorterTitleLen = Math.min(normCardTitle.length, normDetailTitle.length);
  const titleMatched =
    normCardTitle === normDetailTitle ||
    (shorterTitleLen >= 3 &&
      (normCardTitle.includes(normDetailTitle) || normDetailTitle.includes(normCardTitle)));
  if (!titleMatched) {
    return {
      matched: false,
      reason: `职位名称不一致（卡片「${card.title}」vs 详情「${detail.title}」）`
    };
  }

  // 3) 公司名校验（双侧皆有值时强校验）
  const normCardCompany = normalizeCompanyForMatch(card.company);
  const normDetailCompany = normalizeCompanyForMatch(detail.company);
  if (normCardCompany && normDetailCompany) {
    const shorterCompLen = Math.min(normCardCompany.length, normDetailCompany.length);
    const compMatched =
      normCardCompany === normDetailCompany ||
      (shorterCompLen >= 2 &&
        (normCardCompany.includes(normDetailCompany) || normDetailCompany.includes(normCardCompany)));
    if (!compMatched) {
      // BOSS 猎头/外包代招岗位常见两种形态：
      // 1) 左侧卡片展示客户品牌名（如「滴滴」），右侧详情展示外包/猎头签约主体（如「九州瀚诺」），
      //    当双侧均具备显式 jobId 且严格一致（且步骤 2 职位名称已校验通过）时直接放行；
      // 2) 任一侧缺少 jobId 时仍保持严格防串岗红线：仅在存在匿名客户代称且职位名完全一致时放行。
      const sameExplicitJobId = Boolean(card.jobId && detail.jobId && card.jobId === detail.jobId);
      const hasAnonymizedSide =
        isAnonymizedCompanyName(card.company) || isAnonymizedCompanyName(detail.company);
      const allowMismatch =
        sameExplicitJobId || (hasAnonymizedSide && normCardTitle === normDetailTitle);
      if (!allowMismatch) {
        return {
          matched: false,
          reason: `公司名称不一致（卡片「${card.company}」vs 详情「${detail.company}」）`
        };
      }
    }
  }

  // 4) 薪资交叉校验（双侧皆有值时校验）
  const cardSalaryNorm = normalizeCompareText(card.salaryRaw);
  const detailSalaryNorm = normalizeCompareText(detail.salaryRaw);
  if (cardSalaryNorm && detailSalaryNorm && cardSalaryNorm !== detailSalaryNorm) {
    const cardPair = extractSalaryNumericPair(card.salaryRaw);
    const detailPair = extractSalaryNumericPair(detail.salaryRaw);
    if (cardPair && detailPair) {
      if (cardPair[0] !== detailPair[0] || cardPair[1] !== detailPair[1]) {
        return {
          matched: false,
          reason: `薪资区间不一致（卡片「${card.salaryRaw}」vs 详情「${detail.salaryRaw}」）`
        };
      }
    } else if (
      !cardSalaryNorm.includes(detailSalaryNorm) &&
      !detailSalaryNorm.includes(cardSalaryNorm)
    ) {
      return {
        matched: false,
        reason: `薪资信息不一致（卡片「${card.salaryRaw}」vs 详情「${detail.salaryRaw}」）`
      };
    }
  }

  return { matched: true, reason: '' };
}

/** 零 class 依赖文本锚点查找：在可见 DOM 中定位包含「已向BOSS发送消息」的最小独立弹窗容器 */
function findGreetSuccessModalByTextAnchor(doc, win) {
  const root = doc?.body || doc;
  if (!root || typeof root.querySelectorAll !== 'function') return null;

  let nodes = [];
  try {
    nodes = Array.from(root.querySelectorAll('div, section, article, aside, form'));
  } catch {
    return null;
  }

  const withStay = [];
  const onlyHeader = [];

  for (const el of nodes) {
    if (!el || el === doc.body || el === doc.documentElement) continue;
    if (!isElementVisible(el, win)) continue;
    const txt = getElementText(el);
    if (!txt || txt.length > 600) continue;
    if (!isGreetSuccessModalElement(el)) continue;

    if (txt.includes(SELECTORS.modal.stayHereText)) {
      withStay.push({ el, len: txt.length });
    } else {
      onlyHeader.push({ el, len: txt.length });
    }
  }

  const pickSmallest = (candidates) => {
    if (candidates.length === 0) return null;
    // 优先选不包含其他候选者的最内层最小容器
    const innermost = candidates.filter(
      (item) =>
        !candidates.some(
          (other) =>
            other.el !== item.el &&
            typeof item.el.contains === 'function' &&
            item.el.contains(other.el)
        )
    );
    const pool = innermost.length > 0 ? innermost : candidates;
    pool.sort((a, b) => a.len - b.len);
    return pool[0].el;
  };

  return pickSmallest(withStay) || pickSmallest(onlyHeader);
}

/** 在弹窗容器内唯一定位「留在此页」按钮（兼容 <button><span>留在此页</span></button> 嵌套结构） */
function locateStayHereButtons(modalEl, win) {
  const matched = dedupeNestedElements(
    findAll(SELECTORS.modal.clickable, modalEl, { visibleOnly: true, merge: true, win })
  ).filter((el) => {
    const txt = getElementText(el);
    return txt === SELECTORS.modal.stayHereText && !txt.includes(SELECTORS.modal.continueChatText);
  });

  if (matched.length > 0) {
    return matched;
  }

  // 兜底：当「留在此页」由自定义 class 的 span/div 实现时，在弹窗内精确按文案匹配
  if (typeof modalEl.querySelectorAll !== 'function') return [];
  const rawFallback = Array.from(modalEl.querySelectorAll('button, a, [role="button"], span, div')).filter(
    (el) => {
      if (!isElementVisible(el, win)) return false;
      const txt = getElementText(el);
      return txt === SELECTORS.modal.stayHereText && !txt.includes(SELECTORS.modal.continueChatText);
    }
  );
  return dedupeNestedElements(rawFallback);
}

/**
 * 7. 查找实测确认弹窗（含「已向BOSS发送消息」）并唯一定位「留在此页」按钮
 * 严格排除「继续沟通」按钮，绝不误点
 * 采用两级识别：优先预设弹窗选择器 → 零 class 依赖可见文本锚点兜底
 */
export function findGreetSuccessModal(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) {
    return { found: false, modalElement: null, stayButton: null, ambiguousStayButton: false };
  }

  const modals = dedupeNestedElements(
    findAll(SELECTORS.modal.containers, d, { visibleOnly: true, merge: true, win: w })
  );

  const successModal = modals.find((m) => isGreetSuccessModalElement(m)) || findGreetSuccessModalByTextAnchor(d, w);
  if (!successModal) {
    return { found: false, modalElement: null, stayButton: null, ambiguousStayButton: false };
  }

  const stayButtons = locateStayHereButtons(successModal, w);

  if (stayButtons.length === 1) {
    return {
      found: true,
      modalElement: successModal,
      stayButton: stayButtons[0],
      ambiguousStayButton: false
    };
  }

  return {
    found: true,
    modalElement: successModal,
    stayButton: null,
    ambiguousStayButton: stayButtons.length > 1
  };
}

/** 查找左侧职位列表最近的可滚动祖先容器 */
function findListScrollContainer(doc, win) {
  const firstCard = findOne(SELECTORS.list.cards, doc, { visibleOnly: true, win });
  let cursor = firstCard?.parentElement || null;

  while (cursor && cursor !== doc.body && cursor !== doc.documentElement) {
    const scrollHeight = Number(cursor.scrollHeight) || 0;
    const clientHeight = Number(cursor.clientHeight) || 0;
    let overflowY = '';
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        overflowY = win.getComputedStyle(cursor)?.overflowY || '';
      } catch {
        overflowY = '';
      }
    }
    const scrollableStyle =
      overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
    if (scrollHeight > clientHeight + 8 && (scrollableStyle || !win?.getComputedStyle)) {
      return { element: cursor, type: 'ancestor' };
    }
    cursor = cursor.parentElement;
  }

  const configured = findOne(SELECTORS.list.scrollContainers, doc, { visibleOnly: true, win });
  if (configured && (Number(configured.scrollHeight) || 0) > (Number(configured.clientHeight) || 0) + 4) {
    return { element: configured, type: 'selector' };
  }

  const scrollingEl = doc?.scrollingElement || doc?.documentElement || doc?.body || null;
  return { element: scrollingEl, type: 'window' };
}

/**
 * 8. 向下滚动左侧列表容器以一次触底触发懒加载新岗位
 * 当前已加载卡片全部处理完准备翻页时，优先直推至容器最大可滚底部并曝光末卡，避免分两次滚造成空等
 * @returns {{ scrolled: boolean, beforeTop: number, afterTop: number, containerType: string }}
 */
export function scrollJobListDown(doc = null, win = null, stepRatio = 0.85) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) {
    return { scrolled: false, beforeTop: 0, afterTop: 0, containerType: 'none' };
  }

  const { element, type } = findListScrollContainer(d, w);
  if (!element && !w) {
    return { scrolled: false, beforeTop: 0, afterTop: 0, containerType: 'none' };
  }

  // 辅助触发最后一张卡片的视口曝光（兼容 IntersectionObserver 哨兵懒加载）
  const visibleCards = findAll(SELECTORS.list.cards, d, { visibleOnly: true, win: w });
  const lastCard = visibleCards.length > 0 ? visibleCards[visibleCards.length - 1] : null;
  const revealLastCard = () => {
    if (lastCard && typeof lastCard.scrollIntoView === 'function') {
      try {
        lastCard.scrollIntoView({ behavior: 'auto', block: 'end' });
      } catch {
        // 忽略
      }
    }
  };

  if (type === 'window' && w && typeof w.scrollBy === 'function') {
    const beforeTop = Number(w.scrollY ?? element?.scrollTop ?? 0);
    const viewportH = Number(w.innerHeight || element?.clientHeight || 600);
    const docScrollH = Number(
      element?.scrollHeight || d.documentElement?.scrollHeight || d.body?.scrollHeight || 0
    );
    const maxTop = Math.max(0, docScrollH - viewportH);
    const minStep = Math.max(360, Math.round(viewportH * stepRatio));
    const delta = maxTop > beforeTop + minStep ? maxTop - beforeTop : minStep;
    w.scrollBy(0, delta);
    revealLastCard();
    const afterTop = Number(w.scrollY ?? element?.scrollTop ?? beforeTop);
    if (typeof Event === 'function' && typeof w.dispatchEvent === 'function') {
      try {
        w.dispatchEvent(new Event('scroll'));
      } catch {
        // 忽略
      }
    }
    return {
      scrolled: afterTop > beforeTop,
      beforeTop,
      afterTop,
      containerType: 'window'
    };
  }

  const beforeTop = Number(element.scrollTop) || 0;
  const clientHeight = Number(element.clientHeight) || 600;
  const scrollHeight = Number(element.scrollHeight) || beforeTop + clientHeight;
  const minStep = Math.max(360, Math.round(clientHeight * stepRatio));
  const maxTop = Math.max(0, scrollHeight - clientHeight);
  // 翻页时直接推至当前容器最底部（至少推进一个步长），减少差一屏未触底造成的 4.5s 空等
  const targetTop = Math.min(maxTop, Math.max(beforeTop + minStep, maxTop));

  if (typeof element.scrollTo === 'function') {
    try {
      element.scrollTo({ top: targetTop, behavior: 'auto' });
    } catch {
      element.scrollTop = targetTop;
    }
  } else {
    element.scrollTop = targetTop;
  }

  revealLastCard();

  if (typeof Event === 'function' && typeof element.dispatchEvent === 'function') {
    try {
      element.dispatchEvent(new Event('scroll', { bubbles: false }));
    } catch {
      // 忽略
    }
  }

  const afterTop = Number(element.scrollTop) || 0;
  return {
    scrolled: afterTop > beforeTop,
    beforeTop,
    afterTop,
    containerType: type
  };
}

/**
 * 9. 聊天页（/web/geek/chat）只读扫描 HR 回复状态
 * 严格约束：不点击、不改 DOM、不读取或保存任何聊天消息正文
 * @returns {Array<{ company: string, title: string, hasHrReply: boolean }>}
 */
export function scanChatRepliesReadOnly(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) return [];

  const dedup = new Map();
  const upsert = (company, title, hasHrReply) => {
    const cleanCompany = cleanText(company);
    const cleanTitle = cleanText(title);
    if (!cleanCompany && !cleanTitle) return;
    const key = `${normalizeCompareText(cleanCompany)}::${normalizeCompareText(cleanTitle)}`;
    const prev = dedup.get(key);
    if (!prev || (!prev.hasHrReply && hasHrReply)) {
      dedup.set(key, {
        company: cleanCompany,
        title: cleanTitle,
        hasHrReply: Boolean(hasHrReply)
      });
    }
  };

  // A. 检查当前打开对话框是否存在 HR 侧消息气泡（只判存在性，不读正文）
  const activeHeader = findOne(SELECTORS.chat.activeHeader, d, { visibleOnly: true, win: w });
  if (activeHeader) {
    const headerCompany = getElementText(findOne(SELECTORS.chat.activeHeaderCompany, activeHeader, { win: w }));
    const headerTitle = getElementText(findOne(SELECTORS.chat.activeHeaderTitle, activeHeader, { win: w }));
    const hrBubbles = findAll(SELECTORS.chat.hrMessageBubbles, d, { visibleOnly: true, merge: true, win: w });
    if (headerCompany || headerTitle) {
      upsert(headerCompany, headerTitle, hrBubbles.length > 0);
    }
  }

  // B. 只读扫描左侧可见会话列表（依据显式属性或未读红点，避免把己方招呼语误判为 HR 回复）
  const convItems = findAll(SELECTORS.chat.conversationItems, d, { visibleOnly: true, win: w });
  for (const item of convItems) {
    const company =
      cleanText(item.getAttribute?.('data-company') || item.dataset?.company || '') ||
      getElementText(findOne(SELECTORS.chat.convCompany, item, { win: w }));
    const title =
      cleanText(item.getAttribute?.('data-title') || item.getAttribute?.('data-job-title') || item.dataset?.title || '') ||
      getElementText(findOne(SELECTORS.chat.convTitle, item, { win: w }));
    if (!company && !title) continue;

    const explicitAttr =
      item.getAttribute?.('data-has-hr-reply') === 'true' ||
      item.getAttribute?.('data-hr-replied') === 'true' ||
      item.dataset?.hasHrReply === 'true' ||
      item.classList?.contains('hr-replied');

    const unreadEl = findOne(SELECTORS.chat.convUnread, item, { visibleOnly: true, win: w });
    const unreadNum = unreadEl ? parseInt(getElementText(unreadEl), 10) : 0;
    const hasUnread = Boolean(unreadEl && (Number.isFinite(unreadNum) ? unreadNum > 0 : getElementText(unreadEl).length > 0));

    const lastMsgEl = findOne(SELECTORS.chat.convLastMsg, item, { visibleOnly: true, win: w });
    const lastMsgFromHr =
      lastMsgEl?.getAttribute?.('data-sender') === 'hr' ||
      lastMsgEl?.dataset?.sender === 'hr';

    upsert(company, title, explicitAttr || hasUnread || lastMsgFromHr);
  }

  return Array.from(dedup.values());
}

/** 查找首个命中可见元素的选择器字符串（用于脱敏诊断） */
function findFirstMatchedSelector(selectors, root, win) {
  if (!Array.isArray(selectors) || !root) return null;
  for (const sel of selectors) {
    if (typeof sel !== 'string' || !sel.trim()) continue;
    try {
      const nodes = root.querySelectorAll(sel);
      for (const node of nodes) {
        if (isElementVisible(node, win)) return sel;
      }
    } catch {
      // 忽略无效选择器
    }
  }
  return null;
}

/**
 * 10. 采集脱敏的 DOM 结构诊断快照（仅用于错误/未命中排障）
 * 严格约束：不读取查询参数 token、不读取账号隐私、不读取任何聊天正文
 */
export function collectDomDiagnostics(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  if (!d) {
    return { available: false, reason: 'document 不可用' };
  }

  let pathname = '';
  try {
    const href = String(w?.location?.href || d?.location?.href || '');
    pathname = href ? new URL(href).pathname : '';
  } catch {
    pathname = String(w?.location?.pathname || d?.location?.pathname || '').slice(0, 120);
  }

  const page = detectPage(d, w);
  const listContainerSelector = findFirstMatchedSelector(SELECTORS.list.scrollContainers, d, w);
  const cardSelector = findFirstMatchedSelector(SELECTORS.list.cards, d, w);
  const cards = scanJobCards(d, w);
  const detailSelector = findFirstMatchedSelector(SELECTORS.detail.panel, d, w);
  const detailContainer = findOne(SELECTORS.detail.panel, d, { visibleOnly: true, win: w });
  const btnInspection = inspectActionButton(d, w);

  const actionButtonTexts = [];
  const actionButtonDetails = [];
  const rawBtns = findAll(SELECTORS.detail.actionButtons, d, {
    visibleOnly: true,
    merge: true,
    win: w
  });
  for (const btn of rawBtns.slice(0, 5)) {
    const txt = getElementText(btn).slice(0, 24);
    if (txt && !actionButtonTexts.includes(txt)) actionButtonTexts.push(txt);
    if (actionButtonDetails.length < 4) {
      actionButtonDetails.push({
        tag: String(btn.tagName || '').toLowerCase(),
        className: cleanText(typeof btn.className === 'string' ? btn.className : '').slice(0, 60),
        text: txt
      });
    }
  }

  const visibleDialogs = findAll(SELECTORS.modal.containers, d, {
    visibleOnly: true,
    merge: true,
    win: w
  });
  const visibleDialogSnippets = [];
  for (const dlg of visibleDialogs.slice(0, 3)) {
    const snippet = getElementText(dlg).slice(0, 40);
    if (snippet && !visibleDialogSnippets.includes(snippet)) {
      visibleDialogSnippets.push(snippet);
    }
  }

  const visibleToasts = findAll(SELECTORS.modal.toasts, d, {
    visibleOnly: true,
    merge: true,
    win: w
  });
  const visibleToastSnippets = [];
  for (const toast of visibleToasts.slice(0, 3)) {
    const snippet = getElementText(toast).slice(0, 60);
    if (snippet && !visibleToastSnippets.includes(snippet)) {
      visibleToastSnippets.push(snippet);
    }
  }

  const greetModal = findGreetSuccessModal(d, w);
  const bodyText = getElementText(d.body);
  const bodyHasGreetSuccessText = SELECTORS.modal.greetSuccessTexts.some((t) =>
    bodyText.toLowerCase().includes(t.toLowerCase())
  );
  const modalNode = greetModal.modalElement;
  const greetModalTagClass = modalNode
    ? `${String(modalNode.tagName || '').toLowerCase()}.${cleanText(typeof modalNode.className === 'string' ? modalNode.className : '').replace(/\s+/g, '.')}`.slice(
        0,
        80
      )
    : null;

  return {
    pathname,
    pageType: page.pageType,
    loggedIn: page.loggedIn,
    supported: page.supported,
    listContainerSelector,
    cardSelector,
    cardCount: cards.length,
    detailSelector,
    detailBoxVisible: Boolean(detailContainer),
    actionButtonStatus: btnInspection.status,
    actionButtonTexts,
    actionButtonDetails,
    visibleDialogCount: visibleDialogs.length,
    visibleDialogSnippets,
    visibleToastSnippets,
    bodyHasGreetSuccessText,
    greetModalFound: Boolean(greetModal.found),
    greetModalStayButtonFound: Boolean(greetModal.stayButton),
    greetModalTagClass
  };
}

/**
 * 创建绑定到指定 (doc, win) 的页面适配器实例，方便注入 AutoExecutor 与单元测试
 */
export function createDomPageAdapter(doc = null, win = null) {
  const d = getDefaultDoc(doc);
  const w = getDefaultWin(win, d);
  const wakeLock = createScreenWakeLockController({
    nav: w?.navigator || (typeof navigator !== 'undefined' ? navigator : null),
    doc: d
  });
  return {
    detectPage: () => detectPage(d, w),
    detectRiskOrBlocker: () => detectRiskOrBlocker(d, w),
    scanJobCards: () => scanJobCards(d, w),
    readRightDetail: () => readRightDetail(d, w),
    verifyDetailMatchesCard,
    inspectActionButton: () => inspectActionButton(d, w),
    findGreetSuccessModal: () => findGreetSuccessModal(d, w),
    scrollJobListDown: (stepRatio) => scrollJobListDown(d, w, stepRatio),
    scanChatRepliesReadOnly: () => scanChatRepliesReadOnly(d, w),
    collectDomDiagnostics: () => collectDomDiagnostics(d, w),
    isDocumentVisible: () => (d ? d.visibilityState !== 'hidden' : true),
    getCurrentUrl: () => String(w?.location?.href || d?.location?.href || ''),
    acquireScreenWakeLock: () => wakeLock.acquire(),
    releaseScreenWakeLock: () => wakeLock.release()
  };
}
