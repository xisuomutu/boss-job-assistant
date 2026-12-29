/**
 * 纯规则、可解释、100% 确定性的 5 维职位匹配与评分引擎（岗位/城市/技能/经验/学历）
 * 严格判定顺序：有效可解析 → 排除项最高优先 → 必需项与严格缺失策略 → 去重状态 → 5 维评分 → 完整度 → 双阈值
 * 注：薪资范围请直接在 BOSS 页面顶部「薪资待遇」筛选栏设置
 */

import {
  DEFAULT_RULES,
  EDUCATION_LEVELS,
  JOB_STATUS
} from '../shared/constants.js';
import {
  POSITION_ALIASES,
  SKILL_ALIASES,
  WORK_MODE_KEYWORDS,
  buildAliasLookup,
  expandExcludedCitiesMap,
  expandTermWithAliases,
  normalizeCityName,
  resolveWorkModeCanonical
} from '../shared/dictionaries.js';
import {
  buildFlexibleBoundaryPattern,
  clamp,
  matchTermWithBoundary,
  parseKeywordList
} from '../shared/utils.js';
import { checkDeduplication } from './deduplicator.js';
import { normalizeJob } from './job-normalizer.js';

const DIMENSION_KEYS = ['position', 'city', 'skills', 'experience', 'education'];

const MISSING_FIELD_LABELS = Object.freeze({
  title: '职位名',
  company: '公司名',
  city: '城市',
  experience: '经验要求',
  education: '学历要求',
  description: '职位描述'
});

const COMPLETENESS_WEIGHTS = Object.freeze({
  title: 15,
  company: 15,
  city: 10,
  experience: 12,
  education: 13,
  description: 35
});

/** 排除职责词中极易误杀正常目标岗位的高频通用词 */
const RISKY_GENERIC_DESC_EXCLUDE_WORDS = Object.freeze([
  '量化',
  'gpu',
  '模型',
  '数据',
  '算法',
  '开发',
  'ai',
  'python',
  '工程',
  '系统',
  '研发',
  '产品',
  '平台',
  '业务'
]);

/**
 * 校验求职条件与规则配置是否存在冲突或非法数值
 * 返回：{ valid: boolean, errors: string[], warnings: string[] }
 */
export function validateRulesConflict(profile = {}, rules = {}) {
  const errors = [];
  const warnings = [];

  const weights = rules?.weights || DEFAULT_RULES.weights;
  let weightSum = 0;
  for (const key of DIMENSION_KEYS) {
    const val = Number(weights[key] ?? 0);
    if (!Number.isFinite(val) || val < 0) {
      errors.push(`评分权重「${key}」必须为非负数字`);
    } else {
      weightSum += val;
    }
  }
  if (weightSum <= 0) {
    errors.push('5 维评分权重之和不能为 0，请至少为一个维度设置正权重');
  }

  const thresholds = rules?.thresholds || DEFAULT_RULES.thresholds;
  const candMin = Number(thresholds.candidateMinScore);
  const autoMin = Number(thresholds.autoSendMinScore);
  const compMin = Number(thresholds.minCompleteness);

  if (!Number.isFinite(candMin) || candMin < 0 || candMin > 100) {
    errors.push('候选最低分必须在 0 ~ 100 之间');
  }
  if (!Number.isFinite(autoMin) || autoMin < 0 || autoMin > 100) {
    errors.push('自动沟通最低分必须在 0 ~ 100 之间');
  }
  if (!Number.isFinite(compMin) || compMin < 0 || compMin > 100) {
    errors.push('最低信息完整度必须在 0 ~ 100 之间');
  }
  if (Number.isFinite(candMin) && Number.isFinite(autoMin) && autoMin < candMin) {
    errors.push(`阈值倒挂：自动沟通最低分(${autoMin})不能低于候选最低分(${candMin})`);
  }

  const customAliases = rules?.customAliases || {};
  const requiredSkills = parseKeywordList(rules?.required?.skills || []);
  const excludeTitle = parseKeywordList(rules?.exclude?.titleKeywords || []);
  const excludeDesc = parseKeywordList(rules?.exclude?.descriptionKeywords || []);
  const excludeTextSet = new Set([...excludeTitle, ...excludeDesc].map((s) => s.toLowerCase()));
  const excludeTitleSet = new Set(excludeTitle.map((s) => s.toLowerCase()));

  for (const sk of requiredSkills) {
    if (excludeTextSet.has(sk.toLowerCase())) {
      errors.push(`规则冲突：关键词「${sk}」同时存在于必备技能与排除词中`);
    }
  }

  const enableBuiltinPosAliases = rules?.enableBuiltinPositionAliases !== false;
  const posAliasLookup = buildAliasLookup(
    enableBuiltinPosAliases ? POSITION_ALIASES : {},
    customAliases.positions || {}
  );

  const targetPositions = parseKeywordList(profile?.targetPositions || []);
  for (const pos of targetPositions) {
    if (excludeTitleSet.has(pos.toLowerCase())) {
      errors.push(`规则冲突：目标岗位「${pos}」同时存在于排除标题词中`);
      continue;
    }
    const expanded = expandTermWithAliases(pos, posAliasLookup);
    for (const variant of expanded) {
      if (variant.toLowerCase() !== pos.toLowerCase() && excludeTitleSet.has(variant.toLowerCase())) {
        warnings.push(
          `规则提示：目标岗位「${pos}」的展开别名「${variant}」出现在排除标题词中（排除项优先）`
        );
      }
    }
  }

  const targetCities = parseKeywordList(profile?.targetCities || []).map((c) =>
    normalizeCityName(c, customAliases.cities)
  );
  const excludedCitiesMap = expandExcludedCitiesMap(
    parseKeywordList(rules?.exclude?.cities || []),
    customAliases.cities
  );
  for (const city of targetCities) {
    if (city && excludedCitiesMap.has(city)) {
      const source = excludedCitiesMap.get(city);
      errors.push(
        source && source !== city
          ? `规则冲突：期望城市「${city}」已被排除区域「${source}」覆盖`
          : `规则冲突：期望城市「${city}」同时存在于排除城市中`
      );
    }
  }

  const excludeModes = parseKeywordList(rules?.exclude?.workModes || []);
  const canonicalExcludeModes = new Set(excludeModes.map((m) => resolveWorkModeCanonical(m)));
  if (profile?.allowRemote && canonicalExcludeModes.has('远程')) {
    warnings.push('已勾选接受远程办公，但排除工作方式中包含「远程」（排除项优先）');
  }
  if (targetPositions.length === 0) {
    warnings.push('尚未设置目标岗位关键词，岗位维度将默认按不限计分');
  }

  const profileSkills = parseKeywordList(profile?.skills || []);
  if (profileSkills.length >= 6 && Number.isFinite(autoMin) && autoMin >= 75) {
    warnings.push(
      `核心技能较多（${profileSkills.length} 项）且自动沟通最低分较高（${autoMin} 分）：技能维度按命中比例计分，可能导致对口岗位难以达标，建议精简核心技能或适当下调自动沟通阈值`
    );
  }

  const riskyDescHits = excludeDesc.filter((kw) =>
    RISKY_GENERIC_DESC_EXCLUDE_WORDS.includes(kw.toLowerCase())
  );
  if (riskyDescHits.length > 0) {
    warnings.push(
      `排除职责词包含高频通用词「${riskyDescHits.join('、')}」：排除项为一票否决，请确认是否会误杀目标岗位`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

function getNormalizedWeights(rawWeights = {}) {
  const base = {};
  let sum = 0;
  for (const k of DIMENSION_KEYS) {
    const v = Math.max(0, Number(rawWeights?.[k] ?? DEFAULT_RULES.weights[k]) || 0);
    base[k] = v;
    sum += v;
  }
  if (sum <= 0) {
    for (const k of DIMENSION_KEYS) {
      base[k] = DEFAULT_RULES.weights[k];
      sum += DEFAULT_RULES.weights[k];
    }
  }
  const normalized = {};
  for (const k of DIMENSION_KEYS) {
    normalized[k] = base[k] / sum;
  }
  return { raw: base, normalized };
}

function computeCompleteness(job) {
  let score = 0;
  if (job.title) score += COMPLETENESS_WEIGHTS.title;
  if (job.company) score += COMPLETENESS_WEIGHTS.company;
  if (job.city) score += COMPLETENESS_WEIGHTS.city;
  if (job.experience?.known) score += COMPLETENESS_WEIGHTS.experience;
  if (job.education?.known) score += COMPLETENESS_WEIGHTS.education;
  if (job.description && job.description.length >= 15) score += COMPLETENESS_WEIGHTS.description;
  return clamp(score, 0, 100, 0);
}

const POSITION_INSERT_TOKENS = '(?:开发|研发|部署|高级|资深|主任|首席|专家|架构|集成|工程)';

/**
 * 受控岗位插词变体匹配（仅在启用内置岗位同义词展开时生效）：
 * 目标词以 `工程师` 结尾且前缀 stem 长度 >= 2 时，允许中间插入 1~2 个常见技术/职级词
 * （支持可选空格/短横线，并对英文前缀保持词边界保护），防止遗漏同时绝不放行泛词。
 */
function matchControlledPositionVariant(title, target) {
  const cleanTitle = String(title || '').trim();
  const cleanTarget = String(target || '').trim();
  if (!cleanTitle || !cleanTarget || !cleanTarget.endsWith('工程师')) return false;

  const stem = cleanTarget.slice(0, -'工程师'.length).trim();
  if (stem.length < 2) return false;

  const leftBoundary = /^[A-Za-z0-9_]/.test(stem) ? '(?<![A-Za-z0-9_.])' : '';
  const escapedStem = buildFlexibleBoundaryPattern(stem);
  const sep = '[\\s\\-_/·]*';
  const regex = new RegExp(
    `${leftBoundary}${escapedStem}(?:${sep}${POSITION_INSERT_TOKENS}){1,2}${sep}工程师`,
    'i'
  );
  return regex.test(cleanTitle);
}

function evaluatePositionDim(job, profile, customAliases, enableBuiltinPositionAliases = true) {
  const targets = parseKeywordList(profile?.targetPositions || []);
  if (targets.length === 0) {
    return { configured: false, rawScore: null, satisfied: true, missing: false, matched: [], reason: '未限制目标岗位（不参与计分）' };
  }

  const lookup = buildAliasLookup(
    enableBuiltinPositionAliases ? POSITION_ALIASES : {},
    customAliases?.positions || {}
  );
  let bestScore = 0;
  const matched = [];
  const bodyText = [job.tags.join(' '), job.description].filter(Boolean).join('\n');

  for (const target of targets) {
    const variants = expandTermWithAliases(target, lookup);
    if (matchTermWithBoundary(job.title, target)) {
      bestScore = Math.max(bestScore, 100);
      matched.push(target);
      continue;
    }
    const aliasHitInTitle = variants.find((v) => matchTermWithBoundary(job.title, v));
    if (aliasHitInTitle) {
      bestScore = Math.max(bestScore, 90);
      matched.push(`${target}(${aliasHitInTitle})`);
      continue;
    }
    if (
      enableBuiltinPositionAliases &&
      variants.some((v) => matchControlledPositionVariant(job.title, v))
    ) {
      bestScore = Math.max(bestScore, 90);
      matched.push(`${target}(标题变体)`);
      continue;
    }
    const bodyHit = variants.find((v) => matchTermWithBoundary(bodyText, v));
    if (bodyHit) {
      bestScore = Math.max(bestScore, 55);
      matched.push(`${target}[描述]`);
    }
  }

  const dedupMatched = [...new Set(matched)];
  if (bestScore >= 100) {
    return { configured: true, rawScore: 100, satisfied: true, missing: false, matched: dedupMatched, reason: `标题精准命中：${dedupMatched.join('、')}` };
  }
  if (bestScore >= 90) {
    return { configured: true, rawScore: 90, satisfied: true, missing: false, matched: dedupMatched, reason: `标题别名命中：${dedupMatched.join('、')}` };
  }
  if (bestScore >= 55) {
    return { configured: true, rawScore: 55, satisfied: false, missing: false, matched: dedupMatched, reason: `仅描述命中相关岗位词：${dedupMatched.join('、')}` };
  }
  return { configured: true, rawScore: 0, satisfied: false, missing: false, matched: [], reason: '未命中目标岗位关键词' };
}

function evaluateCityDim(job, profile, customAliases) {
  const targets = [
    ...new Set(
      parseKeywordList(profile?.targetCities || [])
        .map((c) => normalizeCityName(c, customAliases?.cities || {}))
        .filter(Boolean)
    )
  ];
  if (targets.length === 0) {
    return { configured: false, rawScore: null, satisfied: true, missing: false, matched: [], reason: '未限制期望城市（不参与计分）' };
  }
  if (!job.city) {
    return { configured: true, rawScore: 0, satisfied: false, missing: true, matched: [], reason: '岗位城市缺失' };
  }
  if (targets.includes(job.city)) {
    return { configured: true, rawScore: 100, satisfied: true, missing: false, matched: [job.city], reason: `命中期望城市：${job.city}` };
  }
  if (profile?.allowRemote && job.isRemote) {
    return { configured: true, rawScore: 90, satisfied: true, missing: false, matched: ['远程'], reason: '岗位支持远程办公' };
  }
  return { configured: true, rawScore: 0, satisfied: false, missing: false, matched: [], reason: `城市不匹配（岗位：${job.city}）` };
}

function evaluateSkillsDim(job, profile, rules) {
  const customSkillAliases = rules?.customAliases?.skills || {};
  const requiredSkills = parseKeywordList(rules?.required?.skills || []);
  const targetSkills = parseKeywordList([...(profile?.skills || []), ...requiredSkills]);
  const corpus = [job.title, job.tags.join(' '), job.description].filter(Boolean).join('\n');
  const lookup = buildAliasLookup(SKILL_ALIASES, customSkillAliases);

  const hitSkills = [];
  const missingRequiredSkills = [];

  for (const sk of targetSkills) {
    const variants = expandTermWithAliases(sk, lookup);
    if (variants.some((v) => matchTermWithBoundary(corpus, v))) {
      hitSkills.push(sk);
    }
  }

  for (const rsk of requiredSkills) {
    const variants = expandTermWithAliases(rsk, lookup);
    if (!variants.some((v) => matchTermWithBoundary(corpus, v))) {
      missingRequiredSkills.push(rsk);
    }
  }

  if (targetSkills.length === 0) {
    return {
      configured: false,
      rawScore: null,
      satisfied: true,
      missing: false,
      matched: [],
      missingRequiredSkills,
      reason: '未限制核心技能（不参与计分）'
    };
  }

  const rawScore = Math.round((hitSkills.length / targetSkills.length) * 100);
  const descMissing = !job.description || job.description.length < 15;
  const satisfied = missingRequiredSkills.length === 0 && hitSkills.length > 0;
  const reason =
    hitSkills.length > 0
      ? `命中 ${hitSkills.length}/${targetSkills.length} 项技能：${hitSkills.join('、')}`
      : descMissing
        ? '职位描述缺失，未能确认技能匹配'
        : '未命中期望核心技能';

  return {
    configured: true,
    rawScore,
    satisfied,
    missing: hitSkills.length === 0 && descMissing,
    matched: hitSkills,
    missingRequiredSkills,
    reason
  };
}

function evaluateExperienceDim(job, profile) {
  const rawYears = profile?.experienceYears;
  if (rawYears === null || rawYears === undefined || rawYears === '' || !Number.isFinite(Number(rawYears))) {
    return { configured: false, rawScore: null, satisfied: true, missing: false, matched: [], reason: '未限制工作年限（不参与计分）' };
  }
  const userYears = Math.max(0, Number(rawYears));
  const exp = job.experience;

  if (!exp?.known) {
    return { configured: true, rawScore: 0, satisfied: false, missing: true, matched: [], reason: '经验要求缺失' };
  }
  if (exp.unlimited) {
    return { configured: true, rawScore: 100, satisfied: true, missing: false, matched: ['经验不限'], reason: '岗位经验不限' };
  }
  if (exp.freshGraduate) {
    if (userYears <= 1) {
      return { configured: true, rawScore: 100, satisfied: true, missing: false, matched: [job.experienceRaw], reason: '匹配在校/应届要求' };
    }
    if (userYears <= 3) {
      return { configured: true, rawScore: 60, satisfied: true, missing: false, matched: [], reason: '岗位偏向应届生' };
    }
    return { configured: true, rawScore: 25, satisfied: false, missing: false, matched: [], reason: '岗位仅限在校/应届生' };
  }

  const minY = exp.minYears ?? 0;
  if (userYears >= minY) {
    if (exp.maxYears !== null && userYears > exp.maxYears + 3) {
      return {
        configured: true,
        rawScore: 85,
        satisfied: true,
        missing: false,
        matched: [job.experienceRaw],
        reason: `年限略高于岗位区间（${job.experienceRaw}）`
      };
    }
    return {
      configured: true,
      rawScore: 100,
      satisfied: true,
      missing: false,
      matched: [job.experienceRaw],
      reason: `满足经验要求（${job.experienceRaw}）`
    };
  }

  const gap = minY - userYears;
  if (gap <= 1) {
    return { configured: true, rawScore: 65, satisfied: false, missing: false, matched: [], reason: `经验略低于要求（要求 ${job.experienceRaw}）` };
  }
  if (gap <= 2) {
    return { configured: true, rawScore: 35, satisfied: false, missing: false, matched: [], reason: `经验不足（要求 ${job.experienceRaw}）` };
  }
  return { configured: true, rawScore: 0, satisfied: false, missing: false, matched: [], reason: `经验差距较大（要求 ${job.experienceRaw}）` };
}

function evaluateEducationDim(job, profile) {
  const userEduKey = profile?.education || 'unlimited';
  const userLevel = EDUCATION_LEVELS[userEduKey] ?? 0;
  if (userLevel === 0) {
    return { configured: false, rawScore: null, satisfied: true, missing: false, matched: [], reason: '未限制个人学历（不参与计分）' };
  }
  const edu = job.education;

  if (!edu?.known) {
    return { configured: true, rawScore: 0, satisfied: false, missing: true, matched: [], reason: '学历要求缺失' };
  }
  if (edu.unlimited || edu.level === 0) {
    return { configured: true, rawScore: 100, satisfied: true, missing: false, matched: ['学历不限'], reason: '岗位学历不限' };
  }
  if (userLevel >= edu.level) {
    return {
      configured: true,
      rawScore: 100,
      satisfied: true,
      missing: false,
      matched: [edu.label],
      reason: `满足学历要求（${edu.label}）`
    };
  }
  const gap = edu.level - userLevel;
  return {
    configured: true,
    rawScore: gap === 1 ? 30 : 0,
    satisfied: false,
    missing: false,
    matched: [],
    reason: `学历低于岗位要求（要求 ${edu.label}）`
  };
}

/**
 * 评估单个职位，输出全维度可解释结果
 */
export function evaluateJob(rawJob, profile = {}, rules = {}, recordLookup = {}) {
  const effectiveRules = {
    enableBuiltinPositionAliases:
      rules?.enableBuiltinPositionAliases !== undefined
        ? Boolean(rules.enableBuiltinPositionAliases)
        : DEFAULT_RULES.enableBuiltinPositionAliases,
    weights: { ...DEFAULT_RULES.weights, ...(rules?.weights || {}) },
    required: { ...DEFAULT_RULES.required, ...(rules?.required || {}) },
    exclude: { ...DEFAULT_RULES.exclude, ...(rules?.exclude || {}) },
    thresholds: { ...DEFAULT_RULES.thresholds, ...(rules?.thresholds || {}) },
    customAliases: {
      positions: { ...(rules?.customAliases?.positions || {}) },
      skills: { ...(rules?.customAliases?.skills || {}) },
      cities: { ...(rules?.customAliases?.cities || {}) }
    }
  };

  const job =
    rawJob && typeof rawJob.parseValid === 'boolean' && rawJob.salary && rawJob.experience && rawJob.education
      ? rawJob
      : normalizeJob(rawJob, effectiveRules.customAliases);

  const dedup = checkDeduplication(rawJob?.raw || rawJob || {}, recordLookup);
  const { raw: rawWeights, normalized: normWeights } = getNormalizedWeights(effectiveRules.weights);

  // 1. 有效可解析校验
  if (!job.parseValid) {
    return {
      jobKey: dedup.jobKey,
      identity: dedup.identity,
      cardIndex: job.cardIndex,
      title: job.title,
      company: job.company,
      city: job.city,
      salaryRaw: job.salaryRaw,
      experienceRaw: job.experienceRaw,
      educationRaw: job.educationRaw,
      url: job.url,
      status: JOB_STATUS.PARSE_FAILED,
      eligibleForAuto: false,
      totalScore: 0,
      completeness: 0,
      dimensions: {},
      matchedKeywords: [],
      missingFields: job.missingFields,
      skipReasons: ['职位名称或公司名称缺失，解析失败'],
      excludeReasons: [],
      dedup,
      job
    };
  }

  // 2. 排除项检测（最高优先级）
  const excludeReasons = [];
  const ex = effectiveRules.exclude;
  const manualIds = parseKeywordList(ex.manualJobIds || []);
  if (
    manualIds.includes(dedup.jobKey) ||
    (dedup.identity.urlJobId && manualIds.includes(dedup.identity.urlJobId)) ||
    (dedup.identity.domJobId && manualIds.includes(dedup.identity.domJobId))
  ) {
    excludeReasons.push('已手工排除该职位');
  }

  for (const kw of parseKeywordList(ex.titleKeywords || [])) {
    if (matchTermWithBoundary(job.title, kw)) {
      excludeReasons.push(`命中排除标题词：${kw}`);
    }
  }
  for (const kw of parseKeywordList(ex.companyKeywords || [])) {
    if (matchTermWithBoundary(job.company, kw)) {
      excludeReasons.push(`命中排除公司词：${kw}`);
    }
  }
  const descAndTags = [job.tags.join(' '), job.description].filter(Boolean).join('\n');
  for (const kw of parseKeywordList(ex.descriptionKeywords || [])) {
    if (matchTermWithBoundary(descAndTags, kw)) {
      excludeReasons.push(`命中排除职责词：${kw}`);
    }
  }

  const excludedCitiesMap = expandExcludedCitiesMap(
    parseKeywordList(ex.cities || []),
    effectiveRules.customAliases.cities
  );
  if (job.city && excludedCitiesMap.has(job.city)) {
    const source = excludedCitiesMap.get(job.city);
    excludeReasons.push(
      source && source !== job.city
        ? `命中排除城市：${job.city}（来自排除区域：${source}）`
        : `命中排除城市：${job.city}`
    );
  }

  const excludedModes = parseKeywordList(ex.workModes || []);
  const matchedModeCanonicals = new Set();
  for (const mode of excludedModes) {
    const canonical = resolveWorkModeCanonical(mode);
    const isKnownCanonical = Object.prototype.hasOwnProperty.call(WORK_MODE_KEYWORDS, canonical);
    if (isKnownCanonical) {
      if (job.workModes.includes(canonical) && !matchedModeCanonicals.has(canonical)) {
        matchedModeCanonicals.add(canonical);
        excludeReasons.push(
          mode === canonical
            ? `命中排除工作方式：${canonical}`
            : `命中排除工作方式：${mode}（归属${canonical}）`
        );
      }
    } else if (matchTermWithBoundary(job.searchableText, mode)) {
      excludeReasons.push(`命中排除工作方式：${mode}`);
    }
  }

  // 3. 5 维评分（始终计算以提供完整可解释明细）
  const dimRawResults = {
    position: evaluatePositionDim(
      job,
      profile,
      effectiveRules.customAliases,
      effectiveRules.enableBuiltinPositionAliases
    ),
    city: evaluateCityDim(job, profile, effectiveRules.customAliases),
    skills: evaluateSkillsDim(job, profile, effectiveRules),
    experience: evaluateExperienceDim(job, profile),
    education: evaluateEducationDim(job, profile)
  };

  const dimensions = {};
  const matchedKeywordsSet = new Set();
  let activeWeightSum = 0;

  for (const key of DIMENSION_KEYS) {
    if (dimRawResults[key].configured) {
      activeWeightSum += normWeights[key];
    }
  }

  let weightedSum = 0;
  for (const key of DIMENSION_KEYS) {
    const d = dimRawResults[key];
    const effectiveWeight = d.configured && activeWeightSum > 0 ? normWeights[key] / activeWeightSum : 0;
    const numericScore = d.configured && typeof d.rawScore === 'number' ? d.rawScore : 0;
    const ws = d.configured ? Math.round(numericScore * effectiveWeight * 10) / 10 : 0;
    if (d.configured) {
      weightedSum += numericScore * effectiveWeight;
    }
    dimensions[key] = {
      configured: Boolean(d.configured),
      rawScore: d.configured ? d.rawScore : null,
      weight: rawWeights[key],
      normalizedWeight: Math.round(effectiveWeight * 1000) / 10,
      weightedScore: ws,
      satisfied: d.satisfied,
      missing: d.missing,
      matched: d.matched || [],
      reason: d.reason
    };
    for (const kw of d.matched || []) matchedKeywordsSet.add(kw);
  }

  const hasAnyConfiguredDim = activeWeightSum > 0;
  const totalScore = hasAnyConfiguredDim ? clamp(Math.round(weightedSum), 0, 100, 0) : 0;
  const completeness = computeCompleteness(job);
  const matchedKeywords = [...matchedKeywordsSet];
  const skipReasons = [];

  if (!hasAnyConfiguredDim) {
    skipReasons.push('未配置任何有效的求职筛选条件，禁止盲目发送');
  }

  // 4. 必需项与严格缺失策略校验
  const req = effectiveRules.required;
  const strictMissing = req.strictMissing !== false;
  const requiredFailReasons = [];
  const requiredMissingReasons = [];

  const requiredDimChecks = [
    { flag: req.position, key: 'position', label: '目标岗位' },
    { flag: req.city, key: 'city', label: '期望城市' },
    { flag: req.experience, key: 'experience', label: '经验要求' },
    { flag: req.education, key: 'education', label: '学历要求' }
  ];

  for (const check of requiredDimChecks) {
    if (!check.flag) continue;
    const d = dimRawResults[check.key];
    if (d.missing) {
      if (strictMissing) {
        requiredMissingReasons.push(`必需项「${check.label}」信息缺失：${d.reason}`);
      } else {
        requiredFailReasons.push(`不满足必需项「${check.label}」：${d.reason}`);
      }
    } else if (!d.satisfied) {
      requiredFailReasons.push(`不满足必需项「${check.label}」：${d.reason}`);
    }
  }

  const missingReqSkills = dimRawResults.skills.missingRequiredSkills || [];
  if (missingReqSkills.length > 0) {
    const descMissing = !job.description || job.description.length < 15;
    if (descMissing && strictMissing) {
      requiredMissingReasons.push(
        `职位描述缺失，无法确认必备技能：${missingReqSkills.join('、')}`
      );
    } else {
      requiredFailReasons.push(`缺少必备技能：${missingReqSkills.join('、')}`);
    }
  }

  // 5. 按严格优先级输出最终状态与 eligibleForAuto
  let status = JOB_STATUS.SKIPPED;
  let eligibleForAuto = false;

  const candidateMin = Number(effectiveRules.thresholds.candidateMinScore ?? 55);
  const autoSendMin = Number(effectiveRules.thresholds.autoSendMinScore ?? 70);
  const minCompleteness = Number(effectiveRules.thresholds.minCompleteness ?? 70);

  if (!hasAnyConfiguredDim) {
    status = JOB_STATUS.SKIPPED;
    eligibleForAuto = false;
  } else if (excludeReasons.length > 0) {
    skipReasons.push(...excludeReasons);
    status = JOB_STATUS.EXCLUDED;
    eligibleForAuto = false;
  } else if (requiredFailReasons.length > 0) {
    skipReasons.push(...requiredFailReasons);
    status = JOB_STATUS.SKIPPED;
    eligibleForAuto = false;
  } else if (requiredMissingReasons.length > 0) {
    skipReasons.push(...requiredMissingReasons);
    status = JOB_STATUS.NEEDS_CONFIRM;
    eligibleForAuto = false;
  } else if (dedup.blocked) {
    skipReasons.push(dedup.reason);
    if (dedup.collision) {
      status = JOB_STATUS.NEEDS_CONFIRM;
    } else if (dedup.externalProcessed) {
      status = JOB_STATUS.EXTERNAL_PROCESSED;
    } else {
      status = dedup.existingRecord?.status || JOB_STATUS.SENT;
    }
    eligibleForAuto = false;
  } else if (totalScore < candidateMin) {
    skipReasons.push(`综合得分 ${totalScore} 分低于候选阈值 ${candidateMin} 分`);
    status = JOB_STATUS.SKIPPED;
    eligibleForAuto = false;
  } else if (completeness < minCompleteness) {
    const missText = job.missingFields.map((f) => MISSING_FIELD_LABELS[f] || f).join('、');
    skipReasons.push(
      `信息完整度 ${completeness}% 低于阈值 ${minCompleteness}%${missText ? `（缺失：${missText}）` : ''}`
    );
    status = JOB_STATUS.NEEDS_CONFIRM;
    eligibleForAuto = false;
  } else if (totalScore >= autoSendMin) {
    status = JOB_STATUS.READY;
    eligibleForAuto = true;
  } else {
    skipReasons.push(`综合得分 ${totalScore} 分处于候选区间(${candidateMin}~${autoSendMin - 1})，需人工决定`);
    status = JOB_STATUS.CANDIDATE;
    eligibleForAuto = false;
  }

  return {
    jobKey: dedup.jobKey,
    identity: dedup.identity,
    cardIndex: job.cardIndex,
    title: job.title,
    company: job.company,
    city: job.city,
    salaryRaw: job.salaryRaw,
    experienceRaw: job.experienceRaw,
    educationRaw: job.educationRaw,
    url: job.url,
    status,
    eligibleForAuto,
    totalScore,
    completeness,
    dimensions,
    matchedKeywords,
    missingFields: job.missingFields,
    skipReasons,
    excludeReasons,
    dedup,
    job
  };
}

/**
 * 对评估结果列表进行排序（不修改原数组）
 * 优先级：可自动发送优先 → 总分降序 → 完整度降序 → 原页面卡片顺序升序
 */
export function sortMatchedJobs(results = []) {
  if (!Array.isArray(results)) return [];
  return results
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const autoDiff = (b.item?.eligibleForAuto ? 1 : 0) - (a.item?.eligibleForAuto ? 1 : 0);
      if (autoDiff !== 0) return autoDiff;

      const scoreDiff = (b.item?.totalScore ?? 0) - (a.item?.totalScore ?? 0);
      if (scoreDiff !== 0) return scoreDiff;

      const compDiff = (b.item?.completeness ?? 0) - (a.item?.completeness ?? 0);
      if (compDiff !== 0) return compDiff;

      const cardA = Number.isInteger(a.item?.cardIndex) ? a.item.cardIndex : Number.MAX_SAFE_INTEGER;
      const cardB = Number.isInteger(b.item?.cardIndex) ? b.item.cardIndex : Number.MAX_SAFE_INTEGER;
      if (cardA !== cardB) return cardA - cardB;

      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}
