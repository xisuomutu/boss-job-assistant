/**
 * 职位唯一身份生成与跨页去重引擎（纯函数）
 * 优先级：链接职位 ID > DOM 属性 ID > 归一化 FNV-1a 组合指纹
 * 防重发策略：sending/sent/replied/interview/rejected/unknown_result/external_processed 均阻断重发；
 * 组合指纹发生不同岗位碰撞时标记 collision: true 交由人工确认
 */

import { BLOCKING_RECORD_STATUSES, JOB_STATUS_LABELS } from '../shared/constants.js';
import { normalizeCityName } from '../shared/dictionaries.js';
import { cleanText, fnv1aHash } from '../shared/utils.js';

function normalizeFingerprintPart(str) {
  return cleanText(str)
    .toLowerCase()
    .replace(/[\s·•\-_()（）【】[\]「」/\\|,，.。:：;；]+/g, '');
}

/** 从 BOSS 职位链接中提取唯一职位 ID */
function extractJobIdFromUrl(url) {
  const raw = cleanText(url);
  if (!raw) return null;

  // 形式 1：/job_detail/<encryptJobId>.html
  const detailMatch = raw.match(/\/job_detail\/([A-Za-z0-9_-]{4,})(?:\.html)?/i);
  if (detailMatch) return detailMatch[1];

  // 形式 2：查询参数 jobId / encryptJobId
  try {
    const parsed = raw.includes('://') ? new URL(raw) : new URL(raw, 'https://www.zhipin.com');
    const qId =
      parsed.searchParams.get('encryptJobId') ||
      parsed.searchParams.get('jobId') ||
      parsed.searchParams.get('jid');
    if (qId && cleanText(qId)) return cleanText(qId);
  } catch {
    const qMatch = raw.match(/[?&](?:encryptJobId|jobId|jid)=([A-Za-z0-9_-]{4,})/i);
    if (qMatch) return qMatch[1];
  }

  return null;
}

/**
 * 生成职位唯一标识与归一化组合指纹
 */
export function buildJobIdentity(rawJob = {}) {
  const urlJobId = extractJobIdFromUrl(rawJob.url);
  const domJobId = cleanText(rawJob.domJobId || rawJob.encryptJobId || rawJob.jobId || '') || null;

  const normCompany = normalizeFingerprintPart(rawJob.company);
  const normTitle = normalizeFingerprintPart(rawJob.title);
  const normCity = normalizeFingerprintPart(
    normalizeCityName(rawJob.cityRaw ?? rawJob.city ?? rawJob.location ?? '')
  );
  // 忽略 BOSS 页面私用区字体加密薪资字符，防止字体码点轮换导致组合指纹漂移
  const rawSalary = String(rawJob.salaryRaw ?? rawJob.salary ?? '');
  const normSalary = /[\uE000-\uF8FF]/.test(rawSalary) ? '' : normalizeFingerprintPart(rawSalary);

  const fingerprintInput = `${normCompany}|${normTitle}|${normCity}|${normSalary}`;
  const fingerprint = fnv1aHash(fingerprintInput);
  const fingerprintKey = `fp:${fingerprint}`;

  let source = 'fingerprint';
  let canonicalId = fingerprint;
  let jobKey = fingerprintKey;

  if (urlJobId) {
    source = 'url';
    canonicalId = urlJobId;
    jobKey = `job:${urlJobId}`;
  } else if (domJobId) {
    source = 'dom';
    canonicalId = domJobId;
    jobKey = `job:${domJobId}`;
  }

  return {
    jobKey,
    source,
    canonicalId,
    urlJobId,
    domJobId,
    fingerprint,
    fingerprintKey,
    signature: {
      company: normCompany,
      title: normTitle,
      city: normCity,
      salary: normSalary
    }
  };
}

function isSameJobTextSignature(sig, record) {
  if (!record) return true;
  const recCompany = normalizeFingerprintPart(record.company);
  const recTitle = normalizeFingerprintPart(record.title);
  if (!sig.company || !sig.title || !recCompany || !recTitle) return false;
  return sig.company === recCompany && sig.title === recTitle;
}

function extractRecordExplicitId(record, recKey = '') {
  if (!record) return null;
  if (record.urlJobId) return cleanText(record.urlJobId);
  if (record.domJobId) return cleanText(record.domJobId);
  if (record.jobId) return cleanText(record.jobId);
  const urlId = extractJobIdFromUrl(record.url);
  if (urlId) return urlId;
  if (typeof recKey === 'string' && recKey.startsWith('job:')) {
    return recKey.slice(4);
  }
  return null;
}

function makeBlockingReason(record) {
  const label = JOB_STATUS_LABELS[record.status] || record.status || '已记录';
  if (record.status === 'unknown_result') {
    return '历史沟通结果未知，禁止自动重发（需人工核实）';
  }
  if (record.status === 'sending') {
    return '该职位存在未确认的发送中记录，禁止重复发送';
  }
  return `本地台账已存在「${label}」记录，已去重跳过`;
}

/**
 * 执行去重与指纹碰撞校验
 * 返回：{ blocked, collision, reason, existingRecord, jobKey, identity, externalProcessed }
 */
export function checkDeduplication(rawJob = {}, recordsMap = {}) {
  const identity = buildJobIdentity(rawJob);
  const { jobKey, source, urlJobId, domJobId, fingerprint, fingerprintKey, signature } = identity;
  const map = recordsMap && typeof recordsMap === 'object' ? recordsMap : {};

  // 1. 直接主键命中
  const direct = map[jobKey];
  if (direct) {
    // 组合指纹键命中时必须校验公司和职位名是否一致，防哈希碰撞误拦或串岗
    if (source === 'fingerprint' && !isSameJobTextSignature(signature, direct)) {
      return {
        blocked: true,
        collision: true,
        reason: '组合指纹与已有不同岗位碰撞，需人工确认',
        existingRecord: direct,
        jobKey,
        identity,
        externalProcessed: false
      };
    }

    if (BLOCKING_RECORD_STATUSES.includes(direct.status)) {
      return {
        blocked: true,
        collision: false,
        reason: makeBlockingReason(direct),
        existingRecord: direct,
        jobKey,
        identity,
        externalProcessed: direct.status === 'external_processed'
      };
    }

    return {
      blocked: false,
      collision: false,
      reason: '',
      existingRecord: direct,
      jobKey,
      identity,
      externalProcessed: false
    };
  }

  // 2. 跨键遍历检查（跨页 URL ID 与 DOM ID 互认、跨来源组合指纹去重与碰撞检测）
  const currentExplicitIds = new Set([urlJobId, domJobId].filter(Boolean));
  let matchedByFingerprint = null;
  let fingerprintCollision = null;

  for (const [recKey, rec] of Object.entries(map)) {
    if (!rec || typeof rec !== 'object') continue;

    // 2a. 平台显式 ID 互认
    const recExplicitId = extractRecordExplicitId(rec, recKey);
    if (recExplicitId && currentExplicitIds.has(recExplicitId)) {
      if (BLOCKING_RECORD_STATUSES.includes(rec.status)) {
        return {
          blocked: true,
          collision: false,
          reason: makeBlockingReason(rec),
          existingRecord: rec,
          jobKey,
          identity,
          externalProcessed: rec.status === 'external_processed'
        };
      }
      return {
        blocked: false,
        collision: false,
        reason: '',
        existingRecord: rec,
        jobKey,
        identity,
        externalProcessed: false
      };
    }

    // 2b. 组合指纹比对
    const recFp =
      rec.fingerprint ||
      (typeof rec.fingerprintKey === 'string' && rec.fingerprintKey.startsWith('fp:')
        ? rec.fingerprintKey.slice(3)
        : null) ||
      (recKey.startsWith('fp:') ? recKey.slice(3) : null) ||
      buildJobIdentity(rec).fingerprint;

    if (recFp && recFp === fingerprint) {
      const sameText = isSameJobTextSignature(signature, rec);
      const hasDistinctExplicitIds = Boolean(
        recExplicitId && currentExplicitIds.size > 0 && !currentExplicitIds.has(recExplicitId)
      );

      if (!sameText || hasDistinctExplicitIds) {
        if (!fingerprintCollision) fingerprintCollision = rec;
      } else if (BLOCKING_RECORD_STATUSES.includes(rec.status)) {
        matchedByFingerprint = rec;
        break;
      }
    }
  }

  if (matchedByFingerprint) {
    return {
      blocked: true,
      collision: false,
      reason: makeBlockingReason(matchedByFingerprint),
      existingRecord: matchedByFingerprint,
      jobKey,
      identity,
      externalProcessed: matchedByFingerprint.status === 'external_processed'
    };
  }

  if (fingerprintCollision) {
    return {
      blocked: true,
      collision: true,
      reason: '组合指纹与已有不同岗位碰撞，需人工确认',
      existingRecord: fingerprintCollision,
      jobKey,
      identity,
      externalProcessed: false
    };
  }

  // 3. 页面已显示「继续沟通/已沟通」
  if (rawJob.alreadyCommunicated === true) {
    return {
      blocked: true,
      collision: false,
      reason: '页面已显示沟通过（继续沟通），自动跳过',
      existingRecord: null,
      jobKey,
      identity,
      externalProcessed: true
    };
  }

  return {
    blocked: false,
    collision: false,
    reason: '',
    existingRecord: null,
    jobKey,
    identity,
    externalProcessed: false
  };
}
