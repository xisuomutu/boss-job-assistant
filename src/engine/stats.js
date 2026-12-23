/**
 * 今日 / 累计 / 近 7 天沟通与回复率统计引擎（纯函数）
 * 统计口径：
 * - 有效已沟通分母：sent / replied / interview / rejected（不含 sending / failed / unknown_result / external_processed）
 * - 回复数分子：replied / interview（约面试计入回复）
 * - 回复率与面试率严格限制在 0 ~ 100%（保留 1 位小数），跨天回复绝不超 100%
 */

import {
  DEFAULT_EXEC_CONFIG,
  GREETED_BASE_STATUSES,
  HARD_LIMITS,
  JOB_STATUS,
  REPLIED_STATUSES
} from '../shared/constants.js';
import { clamp, formatLocalDate } from '../shared/utils.js';

function roundRate(numerator, denominator) {
  if (!denominator || denominator <= 0) return 0;
  const pct = (numerator / denominator) * 100;
  return clamp(Math.round(pct * 10) / 10, 0, 100, 0);
}

/**
 * 计算今日统计、历史累计统计（含回复率/面试率）与近 7 天本地日期趋势
 */
export function computeStats(recordsMap = {}, execConfig = {}, now = Date.now()) {
  const nowDate = now instanceof Date ? now : new Date(Number(now) || Date.now());
  const todayKey = formatLocalDate(nowDate);
  const dailyLimit = clamp(
    Math.round(Number(execConfig?.dailyLimit ?? DEFAULT_EXEC_CONFIG.dailyLimit)),
    HARD_LIMITS.MIN_DAILY_LIMIT,
    HARD_LIMITS.MAX_DAILY_LIMIT,
    DEFAULT_EXEC_CONFIG.dailyLimit
  );

  // 构造近 7 天本地日期桶（由远及近，规避夏令时偏移）
  const trend7Days = [];
  const trendIndex = new Map();
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - offset);
    const dateKey = formatLocalDate(d);
    const bucket = {
      date: dateKey,
      label: dateKey.slice(5), // MM-DD
      greeted: 0,
      replied: 0
    };
    trend7Days.push(bucket);
    trendIndex.set(dateKey, bucket);
  }

  const records = Array.isArray(recordsMap)
    ? recordsMap
    : recordsMap && typeof recordsMap === 'object'
      ? Object.values(recordsMap)
      : [];

  let todayGreeted = 0;
  let todayReplied = 0;
  let todayInterview = 0;

  let totalGreeted = 0;
  let allReplied = 0;
  let allInterview = 0;
  let allRejected = 0;
  let unknownCount = 0;
  let failedCount = 0;
  let externalCount = 0;

  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue;
    const status = rec.status;

    if (status === JOB_STATUS.UNKNOWN_RESULT) {
      unknownCount += 1;
      continue;
    }
    if (status === JOB_STATUS.FAILED) {
      failedCount += 1;
      continue;
    }
    if (status === JOB_STATUS.EXTERNAL_PROCESSED) {
      externalCount += 1;
      continue;
    }

    const isGreeted = GREETED_BASE_STATUSES.includes(status);
    const isReplied = REPLIED_STATUSES.includes(status);
    const isInterview = status === JOB_STATUS.INTERVIEW;
    const isRejected = status === JOB_STATUS.REJECTED;

    if (isGreeted) {
      totalGreeted += 1;
      const sentTs = rec.sentAt ?? rec.createdAt ?? rec.updatedAt;
      const sentDate = sentTs ? formatLocalDate(sentTs) : '';
      if (sentDate === todayKey) {
        todayGreeted += 1;
      }
      const bucket = trendIndex.get(sentDate);
      if (bucket) bucket.greeted += 1;
    }

    if (isReplied) {
      allReplied += 1;
      const repliedTs = rec.repliedAt ?? rec.interviewAt ?? rec.updatedAt ?? rec.sentAt;
      const repliedDate = repliedTs ? formatLocalDate(repliedTs) : '';
      if (repliedDate === todayKey) {
        todayReplied += 1;
      }
      const bucket = trendIndex.get(repliedDate);
      if (bucket) bucket.replied += 1;
    }

    if (isInterview) {
      allInterview += 1;
      const interviewTs = rec.interviewAt ?? rec.repliedAt ?? rec.updatedAt ?? rec.sentAt;
      const interviewDate = interviewTs ? formatLocalDate(interviewTs) : '';
      if (interviewDate === todayKey) {
        todayInterview += 1;
      }
    }

    if (isRejected) {
      allRejected += 1;
    }
  }

  return {
    today: {
      date: todayKey,
      greetedCount: todayGreeted,
      repliedCount: todayReplied,
      interviewCount: todayInterview,
      dailyLimit,
      remainingQuota: Math.max(0, dailyLimit - todayGreeted)
    },
    allTime: {
      totalGreeted,
      repliedCount: allReplied,
      interviewCount: allInterview,
      rejectedCount: allRejected,
      responseRate: roundRate(allReplied, totalGreeted),
      interviewRate: roundRate(allInterview, totalGreeted),
      unknownCount,
      failedCount,
      externalCount
    },
    trend7Days
  };
}
