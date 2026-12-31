/**
 * 通用纯工具函数库（防 XSS、词边界匹配、1 位小数随机冷却、本地时间格式化、FNV-1a 等）
 * 零外部依赖，兼容扩展与 Node.js 环境
 */

import { ALLOWED_HOST_SUFFIXES } from './constants.js';

const HTML_ESCAPE_MAP = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;'
});

/** 严格 HTML 转义，防止文本与属性注入 XSS */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/** 转义正则特殊字符 */
export function escapeRegex(str) {
  return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ASCII_WORD_START_RE = /^[A-Za-z0-9_]/;
const ASCII_WORD_END_RE = /[A-Za-z0-9_]$/;
const ASCII_SYMBOL_END_RE = /[+#]$/;
const CJK_CHAR_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;
const ASCII_TERM_CHAR_RE = /[A-Za-z0-9_+#]/;

/**
 * 构造兼容中英文交界处可选水平空格的正则片段：
 * - 允许 `AI应用工程师` <-> `AI 应用工程师`、`Agent工程师` <-> `Agent 工程师`、`C++开发` <-> `C++ 开发` 双向兼容；
 * - 仅允许同行水平空格 `[ \t\u00A0]*`，绝不跨换行拼接描述中的无关两行；
 * - 英文词与英文词之间仍强制保留 `[ \t\u00A0]+`，不合并独立英文词，也不放松任意汉字间匹配。
 */
export function buildFlexibleBoundaryPattern(term) {
  const normalized = String(term ?? '').trim().replace(/\s+/g, ' ');
  if (!normalized) return '';

  let out = '';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === ' ') {
      const prev = i > 0 ? normalized[i - 1] : '';
      const next = i + 1 < normalized.length ? normalized[i + 1] : '';
      const isCjkAsciiGap =
        (CJK_CHAR_RE.test(prev) && ASCII_TERM_CHAR_RE.test(next)) ||
        (ASCII_TERM_CHAR_RE.test(prev) && CJK_CHAR_RE.test(next));
      out += isCjkAsciiGap ? '[ \\t\\u00A0]*' : '[ \\t\\u00A0]+';
      continue;
    }

    if (i > 0) {
      const prev = normalized[i - 1];
      if (prev !== ' ') {
        const isCjkAsciiEdge =
          (CJK_CHAR_RE.test(prev) && ASCII_TERM_CHAR_RE.test(ch)) ||
          (ASCII_TERM_CHAR_RE.test(prev) && CJK_CHAR_RE.test(ch));
        if (isCjkAsciiEdge) {
          out += '[ \\t\\u00A0]*';
        }
      }
    }
    out += escapeRegex(ch);
  }
  return out;
}

/**
 * 带词边界保护的关键词匹配（大小写不敏感）
 * - 防止 `Java` 误中 `JavaScript`、`C` 误中 `C++/C#/CSS/React`、`Go` 误中 `MongoDB`、`JS` 误中 `Vue.js`
 * - 对纯中文及中英混合词（如 `熟悉Java开发`、`C/C++`、`AI算法工程师` / `AI 算法工程师`）保持自然命中
 */
export function matchTermWithBoundary(text, term) {
  const haystack = String(text ?? '');
  const needle = String(term ?? '').trim();
  if (!haystack || !needle) return false;

  const escaped = buildFlexibleBoundaryPattern(needle);
  const leftBoundary = ASCII_WORD_START_RE.test(needle) ? '(?<![A-Za-z0-9_.])' : '';

  let rightBoundary = '';
  if (ASCII_WORD_END_RE.test(needle)) {
    rightBoundary = '(?![A-Za-z0-9_+#])';
  } else if (ASCII_SYMBOL_END_RE.test(needle)) {
    rightBoundary = '(?![+#])';
  }

  const regex = new RegExp(`${leftBoundary}${escaped}${rightBoundary}`, 'i');
  return regex.test(haystack);
}

/** 清理空白字符、不可见零宽字符并合并空格 */
export function cleanText(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 将逗号/顿号/分号/换行分隔的关键词或数组解析为去重字符串数组 */
export function parseKeywordList(input) {
  const rawList = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，、;；\r\n|]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const cleaned = cleanText(item);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * 容错解析自定义别名文本：
 * - 支持标准多行（每行 `标准词=别名1,别名2`）
 * - 支持同一行误粘多组（如 `大模型=LLM,GPT,Agent=智能体,Multi-Agent`）及分号/冒号分隔
 */
export function parseAliasText(text = '') {
  if (!text || typeof text !== 'string') return {};
  const map = {};
  const canonicalKeyByLower = new Map();

  const ensureCanonical = (rawCanonical) => {
    const cleanCanonical = cleanText(rawCanonical);
    if (!cleanCanonical) return '';
    const lower = cleanCanonical.toLowerCase();
    if (canonicalKeyByLower.has(lower)) {
      return canonicalKeyByLower.get(lower);
    }
    canonicalKeyByLower.set(lower, cleanCanonical);
    map[cleanCanonical] = [];
    return cleanCanonical;
  };

  const pushAlias = (canonical, rawAlias) => {
    if (!canonical) return;
    const alias = cleanText(rawAlias);
    if (!alias) return;
    if (alias.toLowerCase() === canonical.toLowerCase()) return;
    const list = map[canonical];
    if (!list.some((item) => item.toLowerCase() === alias.toLowerCase())) {
      list.push(alias);
    }
  };

  const segments = String(text).split(/(?:\r?\n|[;；])+/);
  for (const seg of segments) {
    const cleanedSeg = cleanText(seg);
    if (!cleanedSeg) continue;
    let currentCanonical = '';
    const tokens = cleanedSeg.split(/[,，、|]+/);
    for (const rawToken of tokens) {
      const token = cleanText(rawToken);
      if (!token) continue;
      const sepIdx = token.search(/[=:：]/);
      if (sepIdx !== -1) {
        const left = cleanText(token.slice(0, sepIdx));
        const right = cleanText(token.slice(sepIdx + 1));
        if (left) {
          currentCanonical = ensureCanonical(left);
          if (right) pushAlias(currentCanonical, right);
        } else if (right && currentCanonical) {
          pushAlias(currentCanonical, right);
        }
      } else if (currentCanonical) {
        pushAlias(currentCanonical, token);
      }
    }
  }

  const out = {};
  for (const [k, list] of Object.entries(map)) {
    if (list.length > 0) out[k] = list;
  }
  return out;
}

/**
 * 自愈修复历史存储中被错误拆分的别名映射（如某 key 数组内混有 `Agent=智能体` 且后跟 `Multi-Agent`）
 */
export function repairAliasMap(rawMap = {}) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const lines = [];
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    const key = cleanText(rawKey);
    if (!key) continue;
    let valPart = '';
    if (Array.isArray(rawVal)) {
      valPart = rawVal
        .map((item) => cleanText(item))
        .filter(Boolean)
        .join(',');
    } else if (typeof rawVal === 'string') {
      valPart = cleanText(rawVal);
    }
    if (!valPart) {
      if (/[=:：]/.test(key)) lines.push(key);
      continue;
    }
    if (/[=:：]/.test(key)) {
      lines.push(`${key},${valPart}`);
    } else {
      lines.push(`${key}=${valPart}`);
    }
  }
  return parseAliasText(lines.join('\n'));
}

/** 数值钳位，非有限数值回退到 fallback */
export function clamp(value, min, max, fallback = min) {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return Math.min(high, Math.max(low, num));
}

/**
 * 生成 [minSec, maxSec] 范围内的随机冷却秒数，严格保留 1 位小数（如 53.4）
 */
export function pickRandomIntervalSec(minSec = 40, maxSec = 80, rng = Math.random) {
  const a = Number.isFinite(Number(minSec)) ? Number(minSec) : 40;
  const b = Number.isFinite(Number(maxSec)) ? Number(maxSec) : 80;
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const lowTenths = Math.ceil(low * 10 - 1e-9);
  const highTenths = Math.floor(high * 10 + 1e-9);
  if (highTenths <= lowTenths) {
    return Math.round(low * 10) / 10;
  }
  const rawRand = typeof rng === 'function' ? Number(rng()) : Math.random();
  const safeRand = Number.isFinite(rawRand) ? Math.min(0.999999999999, Math.max(0, rawRand)) : 0;
  const pickedTenths = lowTenths + Math.floor(safeRand * (highTenths - lowTenths + 1));
  return pickedTenths / 10;
}

/** 将剩余毫秒格式化为 1 位小数倒计时文本（如 53.4s） */
export function formatCountdownSec(remainingMs) {
  const ms = Number(remainingMs);
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  return `${(ms / 1000).toFixed(1)}s`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

const LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,3}))?)?)?$/;

/**
 * 将毫秒时间戳、Date 或本地可读时间字符串（YYYY-MM-DD HH:mm:ss）统一解析为毫秒数
 * 解析失败返回 NaN
 */
export function parseTimestampMs(value) {
  if (value === null || value === undefined || value === '') return Number.NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  const str = String(value).trim();
  if (!str) return Number.NaN;
  if (/^-?\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) ? num : Number.NaN;
  }
  const m = str.match(LOCAL_DATETIME_RE);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    const hour = m[4] !== undefined ? Number(m[4]) : 0;
    const minute = m[5] !== undefined ? Number(m[5]) : 0;
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    const ms = m[7] !== undefined ? Number(m[7].padEnd(3, '0')) : 0;
    return new Date(year, month, day, hour, minute, second, ms).getTime();
  }
  return Date.parse(str);
}

/** 按本地时区格式化日期：YYYY-MM-DD */
export function formatLocalDate(ts = Date.now()) {
  const ms = parseTimestampMs(ts);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 按本地时区格式化日期时间：YYYY-MM-DD HH:mm:ss */
export function formatLocalDateTime(ts = Date.now()) {
  const ms = parseTimestampMs(ts);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 按本地时区格式化文件名安全时间戳：YYYY-MM-DD_HH-mm-ss（无冒号，兼容 Windows/macOS/Linux） */
export function formatFilenameTimestamp(ts = Date.now()) {
  const ms = parseTimestampMs(ts);
  if (!Number.isFinite(ms)) return 'unknown';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
}

/** 将单条运行日志格式化为可读导出结构（timestamp 转为 YYYY-MM-DD HH:mm:ss 并置顶） */
export function formatLogEntryForExport(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const readableTime = formatLocalDateTime(entry.timestamp ?? entry.time) || String(entry.timestamp ?? '');
  const ordered = {
    timestamp: readableTime,
    level: entry.level ?? 'info',
    event: entry.event ?? '',
    title: entry.title ?? '',
    company: entry.company ?? '',
    score: entry.score ?? null,
    status: entry.status ?? null,
    reason: entry.reason ?? '',
    sessionId: entry.sessionId ?? null,
    jobKey: entry.jobKey ?? null,
    id: entry.id ?? '',
    detail: entry.detail ?? null
  };
  for (const [k, v] of Object.entries(entry)) {
    if (k === 'time' || Object.prototype.hasOwnProperty.call(ordered, k)) continue;
    ordered[k] = v;
  }
  return ordered;
}

const MAX_DATA_URL_JSON_LENGTH = 1_500_000;

/**
 * 统一导出 JSON 文件到浏览器下载目录下的固定子文件夹（默认 Downloads/boss-job-assistant-logs/）
 * 优先使用 chrome.downloads.download 实现子目录归档与自动防重名：
 * - 体积 <= 1.5MB 时优先使用 data: URL，避免部分 Chromium / 下载扩展将 blob: 文件名改写为 UUID
 * - 超大文件或降级 <a download> 时使用 blob: URL
 */
export async function downloadJsonFile({
  data,
  subfolder = 'boss-job-assistant-logs',
  filenamePrefix = 'boss-job-assistant-logs',
  now = Date.now(),
  downloadsApi = null
} = {}) {
  const safeFolder = String(subfolder || 'boss-job-assistant-logs')
    .replace(/[\\:*?"<>|]/g, '')
    .replace(/^\/+|\/+$/g, '');
  const safePrefix = String(filenamePrefix || 'boss-job-assistant-export').replace(
    /[\\/:*?"<>|]/g,
    ''
  );
  const baseName = `${safePrefix}-${formatFilenameTimestamp(now)}.json`;
  const relativePath = safeFolder ? `${safeFolder}/${baseName}` : baseName;

  const jsonText = JSON.stringify(data, null, 2);

  const api =
    downloadsApi ||
    (typeof chrome !== 'undefined' && chrome.downloads?.download ? chrome.downloads : null);

  if (api && typeof api.download === 'function') {
    const useDataUrl = jsonText.length <= MAX_DATA_URL_JSON_LENGTH;
    let downloadUrl = '';
    let blobUrl = '';
    if (useDataUrl) {
      downloadUrl = `data:application/json;charset=utf-8,${encodeURIComponent(jsonText)}`;
    } else {
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      blobUrl = URL.createObjectURL(blob);
      downloadUrl = blobUrl;
    }

    try {
      await api.download({
        url: downloadUrl,
        filename: relativePath,
        saveAs: false,
        conflictAction: 'uniquify'
      });
      if (blobUrl) {
        const revokeTimer = setTimeout(() => {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // 忽略释放错误
          }
        }, 10000);
        revokeTimer?.unref?.();
      }
      return { usedDownloadsApi: true, filename: relativePath, baseName };
    } catch {
      if (blobUrl) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          // 忽略释放错误
        }
      }
      // downloads API 失败时安全降级为 <a download>
    }
  }

  const fallbackBlob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const fallbackUrl = URL.createObjectURL(fallbackBlob);
  const a = document.createElement('a');
  a.href = fallbackUrl;
  a.download = baseName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(fallbackUrl), 1000);
  return { usedDownloadsApi: false, filename: baseName, baseName };
}

/** 格式化相对时间（简体中文） */
export function formatRelativeTime(ts, now = Date.now()) {
  const time = ts instanceof Date ? ts.getTime() : Number(ts);
  const ref = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(time) || !Number.isFinite(ref)) return '';
  const diffSec = Math.floor((ref - time) / 1000);
  if (diffSec < 0) return formatLocalDateTime(time);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}天前`;
  return formatLocalDate(time);
}

/** 校验主机名或完整 URL 是否属于允许的 BOSS 直聘域名 */
export function isAllowedBossHost(hostOrUrl) {
  if (!hostOrUrl || typeof hostOrUrl !== 'string') return false;
  let hostname = hostOrUrl.trim().toLowerCase();
  if (!hostname) return false;
  if (hostname.includes('://')) {
    try {
      const parsed = new URL(hostname);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      hostname = parsed.hostname.toLowerCase();
    } catch {
      return false;
    }
  } else {
    hostname = hostname.split('/')[0].split(':')[0];
  }
  return ALLOWED_HOST_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`)
  );
}

/** 生成局部唯一标识符 */
export function generateId(prefix = 'bja') {
  const tsPart = Date.now().toString(36);
  const randPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${tsPart}_${randPart}`;
}

/** 确定性 32 位 FNV-1a 哈希，返回 8 位十六进制小写字符串 */
export function fnv1aHash(input) {
  const str = String(input ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    hash ^= code & 0xff;
    hash = Math.imul(hash, 0x01000193);
    if (code > 0xff) {
      hash ^= (code >>> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** 深拷贝普通数据对象（兼容不可 structuredClone 边缘情况） */
export function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = deepClone(value[key]);
  }
  return out;
}

/** 支持 AbortSignal 取消的异步等待（无定时器/监听器泄漏） */
export function sleep(ms, signal) {
  const duration = Math.max(0, Number(ms) || 0);
  return new Promise((resolve, reject) => {
    const makeAbortError = () => {
      const err = new Error('Operation aborted');
      err.name = 'AbortError';
      return err;
    };
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, duration);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** 防抖函数（带 .cancel() 清理能力） */
export function debounce(fn, delayMs = 200) {
  let timer = null;
  function debounced(...args) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, Math.max(0, Number(delayMs) || 0));
  }
  debounced.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
}

/**
 * 轻量 Screen Wake Lock API 控制器（自动执行期间防止系统无操作息屏，结束后自动释放）
 * - 零额外扩展权限，浏览器不支持或策略拒绝时静默降级，绝不中断主流程
 * - 严格防竞态：若 request('screen') 尚未返回时就调用 release()，返回后立刻释放，绝不泄漏幽灵锁
 */
export function createScreenWakeLockController({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  doc = typeof document !== 'undefined' ? document : null
} = {}) {
  let sentinel = null;
  let wantActive = false;
  let pendingPromise = null;

  function isSupported() {
    return Boolean(nav?.wakeLock && typeof nav.wakeLock.request === 'function');
  }

  function isHeld() {
    return Boolean(sentinel && !sentinel.released);
  }

  async function acquire() {
    wantActive = true;
    if (!isSupported()) return false;
    if (doc && doc.visibilityState === 'hidden') return false;
    if (isHeld()) return true;
    if (pendingPromise) {
      return await pendingPromise;
    }

    pendingPromise = (async () => {
      try {
        const nextSentinel = await nav.wakeLock.request('screen');
        if (!wantActive || (doc && doc.visibilityState === 'hidden')) {
          try {
            await nextSentinel?.release?.();
          } catch {
            // 忽略竞态释放异常
          }
          return false;
        }
        sentinel = nextSentinel;
        sentinel?.addEventListener?.(
          'release',
          () => {
            if (sentinel === nextSentinel) {
              sentinel = null;
            }
          },
          { once: true }
        );
        return true;
      } catch {
        return false;
      } finally {
        pendingPromise = null;
      }
    })();

    return await pendingPromise;
  }

  async function release() {
    wantActive = false;
    const current = sentinel;
    sentinel = null;
    if (current && !current.released && typeof current.release === 'function') {
      try {
        await current.release();
      } catch {
        // 忽略释放异常
      }
    }
    return true;
  }

  return {
    acquire,
    release,
    isSupported,
    isHeld
  };
}
