/**
 * 职位信息规整与特征抽取引擎（纯函数，零 DOM / 零网络 / 零 AI）
 * 覆盖：薪资解析（月薪/年薪/多薪/面议）、经验解析、学历解析、工作方式识别、技能抽取与全字段归一化
 */

import {
  EDUCATION_ALIASES,
  SKILL_ALIASES,
  WORK_MODE_KEYWORDS,
  buildAliasLookup,
  normalizeCityName
} from '../shared/dictionaries.js';
import { EDUCATION_LABELS, EDUCATION_LEVELS } from '../shared/constants.js';
import { cleanText, matchTermWithBoundary, parseKeywordList } from '../shared/utils.js';

const PRIVATE_USE_CHAR_RE = /[\uE000-\uF8FF]/;

function round1(n) {
  return Math.round(n * 10) / 10;
}

/** 检测薪资文本是否包含 BOSS 页面自定义字体加密的 Unicode 私用区字符 */
export function isObfuscatedSalaryText(raw) {
  return PRIVATE_USE_CHAR_RE.test(String(raw || ''));
}

/** 供界面与台账安全展示的薪资文案：若含私用区乱码字符则置空，避免渲染方框乱码 */
export function sanitizeDisplaySalary(raw) {
  const cleaned = cleanText(raw);
  if (!cleaned || isObfuscatedSalaryText(cleaned)) return '';
  return cleaned;
}

/**
 * 解析薪资文本，统一折算为月薪 K（千元）
 * 支持：20-35K、20-35K·15薪、20-30K·13-16薪、24-36万/年、年薪30-50万、8000-12000元/月、1.5-2.5万/月、300-400元/天、面议
 */
export function parseSalaryRangeK(raw) {
  const cleaned = cleanText(raw);
  const empty = {
    minK: null,
    maxK: null,
    months: 12,
    monthsMin: 12,
    monthsMax: 12,
    effectiveMinK: null,
    effectiveMaxK: null,
    annualMinK: null,
    annualMaxK: null,
    period: 'unknown',
    negotiable: false,
    known: false,
    raw: cleaned
  };

  if (!cleaned) return empty;
  if (/面议|面谈|薪资面议|保密/.test(cleaned)) {
    return { ...empty, negotiable: true };
  }

  // 解析多薪后缀（如 14薪、15薪、13-16薪、13~16薪）
  let monthsMin = 12;
  let monthsMax = 12;
  const multiRangeMatch = cleaned.match(/(\d{2})\s*[-~至—–]\s*(\d{2})\s*薪/);
  const multiSingleMatch = !multiRangeMatch ? cleaned.match(/[·•\s×x*](\d{2})\s*薪|(\d{2})\s*薪/) : null;
  if (multiRangeMatch) {
    const m1 = Number(multiRangeMatch[1]);
    const m2 = Number(multiRangeMatch[2]);
    if (m1 >= 12 && m1 <= 36 && m2 >= 12 && m2 <= 36) {
      monthsMin = Math.min(m1, m2);
      monthsMax = Math.max(m1, m2);
    }
  } else if (multiSingleMatch) {
    const m = Number(multiSingleMatch[1] || multiSingleMatch[2]);
    if (m >= 12 && m <= 36) {
      monthsMin = m;
      monthsMax = m;
    }
  }

  // 去掉多薪片段，避免干扰薪资数字提取
  const body = cleaned
    .replace(/[·•\s×x*]*\d{2}\s*[-~至—–]\s*\d{2}\s*薪/g, '')
    .replace(/[·•\s×x*]*\d{2}\s*薪/g, '')
    .trim();

  const isAnnual = /年薪|\/\s*年|每年|元\/年|万\/年|w\/年|k\/年/i.test(body);
  const isDaily = /\/\s*[天日]|元\s*\/\s*[天日]|[天日]结|每天|每日/.test(body);
  const isHourly = /\/\s*(?:小时|时)|每小时|元\s*\/\s*时/.test(body);

  // 匹配数字区间或单个数字（可选带单位 K/千/万/W/元）
  const rangeMatch = body.match(
    /(\d+(?:\.\d+)?)\s*(k|千|万|w|元)?\s*[-~至—–]\s*(\d+(?:\.\d+)?)\s*(k|千|万|w|元)?/i
  );
  const singleMatch = !rangeMatch ? body.match(/(\d+(?:\.\d+)?)\s*(k|千|万|w|元)?/i) : null;

  if (!rangeMatch && !singleMatch) {
    return empty;
  }

  let v1;
  let v2;
  let u1 = '';
  let u2 = '';

  if (rangeMatch) {
    v1 = Number(rangeMatch[1]);
    u1 = (rangeMatch[2] || '').toLowerCase();
    v2 = Number(rangeMatch[3]);
    u2 = (rangeMatch[4] || '').toLowerCase();
    if (!u1 && u2) u1 = u2;
    if (!u2 && u1) u2 = u1;
  } else {
    v1 = Number(singleMatch[1]);
    v2 = v1;
    u1 = (singleMatch[2] || '').toLowerCase();
    u2 = u1;
  }

  if (!Number.isFinite(v1) || !Number.isFinite(v2) || (v1 <= 0 && v2 <= 0)) {
    return empty;
  }

  const toK = (val, unit) => {
    if (unit === 'k' || unit === '千') return val;
    if (unit === '万' || unit === 'w') return val * 10;
    if (unit === '元') return val / 1000;
    // 无显式单位时的启发式推断
    if (isDaily || isHourly) return val / 1000;
    if (isAnnual) return val >= 1000 ? val / 1000 : val * 10;
    if (val >= 1000) return val / 1000;
    return val;
  };

  let rawMinK = toK(v1, u1);
  let rawMaxK = toK(v2, u2);
  if (rawMinK > rawMaxK) {
    [rawMinK, rawMaxK] = [rawMaxK, rawMinK];
  }

  let minK;
  let maxK;
  let period = 'month';

  if (isAnnual) {
    period = 'year';
    minK = round1(rawMinK / 12);
    maxK = round1(rawMaxK / 12);
    monthsMin = 12;
    monthsMax = 12;
  } else if (isDaily) {
    period = 'day';
    minK = round1(rawMinK * 21.75);
    maxK = round1(rawMaxK * 21.75);
    monthsMin = 12;
    monthsMax = 12;
  } else if (isHourly) {
    period = 'hour';
    minK = round1(rawMinK * 174);
    maxK = round1(rawMaxK * 174);
    monthsMin = 12;
    monthsMax = 12;
  } else {
    period = 'month';
    minK = round1(rawMinK);
    maxK = round1(rawMaxK);
  }

  const months = monthsMin;
  const effectiveMinK = isAnnual ? minK : round1((minK * monthsMin) / 12);
  const effectiveMaxK = isAnnual ? maxK : round1((maxK * monthsMax) / 12);
  const annualMinK = isAnnual ? round1(rawMinK) : round1(minK * monthsMin);
  const annualMaxK = isAnnual ? round1(rawMaxK) : round1(maxK * monthsMax);

  return {
    minK,
    maxK,
    months,
    monthsMin,
    monthsMax,
    effectiveMinK,
    effectiveMaxK,
    annualMinK,
    annualMaxK,
    period,
    negotiable: false,
    known: true,
    raw: cleaned
  };
}

/**
 * 解析经验要求文本
 * 支持：1-3年、3年以上、5年+、在校/应届、1年以内、经验不限
 */
export function parseExperienceMinYears(raw) {
  const cleaned = cleanText(raw);
  const empty = {
    minYears: null,
    maxYears: null,
    unlimited: false,
    freshGraduate: false,
    known: false,
    raw: cleaned
  };
  if (!cleaned) return empty;

  if (/经验不限|不限经验|^不限$|无需经验|无经验要求/.test(cleaned)) {
    return {
      minYears: 0,
      maxYears: null,
      unlimited: true,
      freshGraduate: false,
      known: true,
      raw: cleaned
    };
  }

  if (/应届|在校生|在校\/应届|毕业生/.test(cleaned)) {
    return {
      minYears: 0,
      maxYears: 1,
      unlimited: false,
      freshGraduate: true,
      known: true,
      raw: cleaned
    };
  }

  const underMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*年\s*(?:以内|以下)/);
  if (underMatch) {
    const maxY = Number(underMatch[1]);
    return {
      minYears: 0,
      maxYears: Number.isFinite(maxY) ? maxY : 1,
      unlimited: false,
      freshGraduate: false,
      known: true,
      raw: cleaned
    };
  }

  const rangeMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*[-~至—–]\s*(\d+(?:\.\d+)?)\s*年/);
  if (rangeMatch) {
    const y1 = Number(rangeMatch[1]);
    const y2 = Number(rangeMatch[2]);
    return {
      minYears: Math.min(y1, y2),
      maxYears: Math.max(y1, y2),
      unlimited: false,
      freshGraduate: false,
      known: true,
      raw: cleaned
    };
  }

  const aboveMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*(?:年\s*(?:以上|及以上|\+)|\+\s*年|年)/);
  if (aboveMatch) {
    const minY = Number(aboveMatch[1]);
    return {
      minYears: Number.isFinite(minY) ? minY : null,
      maxYears: null,
      unlimited: false,
      freshGraduate: false,
      known: Number.isFinite(minY),
      raw: cleaned
    };
  }

  return empty;
}

/**
 * 解析学历要求文本，返回标准层级对象
 * 针对「博士研究生」「本科及以上，硕士优先」等常见 JD 表述做非重叠最长匹配与最低准入提取
 */
export function parseEducationLevel(raw) {
  const cleaned = cleanText(raw);
  const empty = {
    key: null,
    level: null,
    label: '',
    unlimited: false,
    known: false,
    raw: cleaned
  };
  if (!cleaned) return empty;

  if (/学历不限|不限学历|^不限$/.test(cleaned)) {
    return {
      key: 'unlimited',
      level: EDUCATION_LEVELS.unlimited,
      label: EDUCATION_LABELS.unlimited,
      unlimited: true,
      known: true,
      raw: cleaned
    };
  }

  // 先按所有候选词长度降序查找非重叠命中，避免「博士研究生」中的「研究生」误命中硕士
  const candidates = [];
  for (const item of EDUCATION_ALIASES) {
    for (const pattern of item.patterns) {
      candidates.push({ key: item.key, pattern, len: pattern.length });
    }
  }
  candidates.sort((a, b) => b.len - a.len);

  const lower = cleaned.toLowerCase();
  const occupied = new Array(cleaned.length).fill(false);
  const matchedKeys = new Set();

  for (const cand of candidates) {
    const needle = cand.pattern.toLowerCase();
    // 对纯英文/数字学历词（如 PhD、Master、985、211）使用词边界校验
    if (/^[a-z0-9.]+$/i.test(cand.pattern) && !matchTermWithBoundary(cleaned, cand.pattern)) {
      continue;
    }
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      let overlaps = false;
      for (let i = idx; i < idx + needle.length; i++) {
        if (occupied[i]) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        for (let i = idx; i < idx + needle.length; i++) occupied[i] = true;
        matchedKeys.add(cand.key);
      }
      idx = lower.indexOf(needle, idx + needle.length);
    }
  }

  if (matchedKeys.size === 0) return empty;

  // 若出现多个学历（如「本科及以上，硕士优先」「大专/本科」），以最低准入门槛为准
  let minKey = null;
  let minLevel = Infinity;
  for (const k of matchedKeys) {
    const lvl = EDUCATION_LEVELS[k];
    if (typeof lvl === 'number' && lvl < minLevel) {
      minLevel = lvl;
      minKey = k;
    }
  }

  if (!minKey) return empty;
  return {
    key: minKey,
    level: minLevel,
    label: EDUCATION_LABELS[minKey] || minKey,
    unlimited: minKey === 'unlimited',
    known: true,
    raw: cleaned
  };
}

/**
 * 识别文本中的工作方式/雇佣类型标签（实习 / 兼职 / 外包 / 远程）
 */
export function detectWorkModes(text) {
  const cleaned = cleanText(text);
  if (!cleaned) return [];
  const modes = [];
  for (const [mode, keywords] of Object.entries(WORK_MODE_KEYWORDS)) {
    if (keywords.some((kw) => matchTermWithBoundary(cleaned, kw))) {
      modes.push(mode);
    }
  }
  return modes;
}

/**
 * 从职位标题、标签、描述中抽取规范化技能列表（严格词边界保护）
 */
export function extractJobSkills(job, customSkillAliases = {}) {
  const corpus =
    typeof job === 'string'
      ? cleanText(job)
      : cleanText(
          [
            job?.title,
            Array.isArray(job?.tags) ? job.tags.join(' ') : job?.tags,
            job?.skillsRaw,
            job?.description
          ]
            .filter(Boolean)
            .join('\n')
        );

  if (!corpus) return [];

  const lookup = buildAliasLookup(SKILL_ALIASES, customSkillAliases);
  const found = [];
  for (const [canonical, variants] of Object.entries(lookup)) {
    if (variants.some((v) => matchTermWithBoundary(corpus, v))) {
      found.push(canonical);
    }
  }
  return found;
}

/**
 * 将原始采集职位对象规整为标准职位结构
 */
export function normalizeJob(rawJob = {}, customAliases = {}) {
  const title = cleanText(rawJob.title);
  const company = cleanText(rawJob.company);
  const salaryRaw = cleanText(rawJob.salaryRaw ?? rawJob.salary ?? '');
  const cityRaw = cleanText(rawJob.cityRaw ?? rawJob.city ?? rawJob.location ?? '');
  const experienceRaw = cleanText(rawJob.experienceRaw ?? rawJob.experience ?? '');
  const educationRaw = cleanText(rawJob.educationRaw ?? rawJob.education ?? '');
  const description = cleanText(rawJob.description ?? rawJob.jd ?? '');
  const tags = Array.isArray(rawJob.tags)
    ? [...new Set(rawJob.tags.map((t) => cleanText(t)).filter(Boolean))]
    : parseKeywordList(rawJob.tags);

  const city = normalizeCityName(cityRaw, customAliases?.cities || {});
  const salary = parseSalaryRangeK(salaryRaw);
  const experience = parseExperienceMinYears(experienceRaw);
  const education = parseEducationLevel(educationRaw);

  const searchableText = [title, company, cityRaw, tags.join(' '), description]
    .filter(Boolean)
    .join('\n');

  const workModes = detectWorkModes(searchableText);
  const skills = extractJobSkills({ title, tags, description }, customAliases?.skills || {});
  const isRemote = city === '远程' || workModes.includes('远程');

  const parseValid = Boolean(title && company);
  const missingFields = [];
  if (!title) missingFields.push('title');
  if (!company) missingFields.push('company');
  if (!city) missingFields.push('city');
  if (!experience.known) missingFields.push('experience');
  if (!education.known) missingFields.push('education');
  if (!description || description.length < 15) missingFields.push('description');

  return {
    jobId: cleanText(rawJob.jobId || ''),
    domJobId: cleanText(rawJob.domJobId || ''),
    url: cleanText(rawJob.url || ''),
    cardIndex: Number.isInteger(rawJob.cardIndex) ? rawJob.cardIndex : null,
    title,
    company,
    cityRaw,
    city,
    salaryRaw,
    salary,
    experienceRaw,
    experience,
    educationRaw,
    education,
    tags,
    description,
    workModes,
    skills,
    isRemote,
    searchableText,
    parseValid,
    missingFields,
    alreadyCommunicated: Boolean(rawJob.alreadyCommunicated),
    buttonText: cleanText(rawJob.buttonText || ''),
    detailLoaded: Boolean(rawJob.detailLoaded || description.length >= 15),
    hrName: cleanText(rawJob.hrName || ''),
    hrTitle: cleanText(rawJob.hrTitle || ''),
    raw: rawJob
  };
}
