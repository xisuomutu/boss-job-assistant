/**
 * BOSS直聘智能筛选助手 v1.1 全量原生单元测试套件（零第三方依赖）
 * 运行方式：
 *   node --test tests/engine.test.mjs
 *   或 node tests/engine.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  APP_VERSION,
  BLOCKING_RECORD_STATUSES,
  DEFAULT_EXEC_CONFIG,
  DEFAULT_PROFILE,
  DEFAULT_RULES,
  EDUCATION_LEVELS,
  EXEC_STATUS,
  HARD_LIMITS,
  JOB_STATUS,
  PAGE_TYPES,
  UI_THEMES
} from '../src/shared/constants.js';
import { normalizeCityName } from '../src/shared/dictionaries.js';
import { MSG, createMessage } from '../src/shared/protocol.js';
import { createMemoryStorageArea, createStorageAdapter } from '../src/shared/storage.js';
import {
  DISCLAIMER_ITEMS,
  GUIDE_ENTRY_TIPS,
  THEME_STORAGE_KEY,
  applyTheme,
  applyThemeWithTransition,
  createFirstRunGate,
  getNextTheme,
  isFirstRunGatePassed,
  renderEmbeddedDisclaimer,
  resolveEffectiveTheme
} from '../src/shared/ui-kit.js';
import {
  createScreenWakeLockController,
  downloadJsonFile,
  escapeHtml,
  formatCountdownSec,
  formatFilenameTimestamp,
  formatLocalDate,
  formatLocalDateTime,
  formatLogEntryForExport,
  isAllowedBossHost,
  matchTermWithBoundary,
  parseAliasText,
  parseTimestampMs,
  pickRandomIntervalSec,
  repairAliasMap
} from '../src/shared/utils.js';

import {
  detectWorkModes,
  extractJobSkills,
  isObfuscatedSalaryText,
  normalizeJob,
  parseEducationLevel,
  parseExperienceMinYears,
  parseSalaryRangeK,
  sanitizeDisplaySalary
} from '../src/engine/job-normalizer.js';
import { evaluateJob, sortMatchedJobs, validateRulesConflict } from '../src/engine/matcher.js';
import { buildJobIdentity, checkDeduplication } from '../src/engine/deduplicator.js';
import { computeStats } from '../src/engine/stats.js';
import { createBackgroundController } from '../src/background/service-worker.js';
import {
  collectDomDiagnostics,
  detectPage,
  detectRiskOrBlocker,
  findGreetSuccessModal,
  inspectActionButton,
  readRightDetail,
  scanChatRepliesReadOnly,
  scrollJobListDown,
  verifyDetailMatchesCard
} from '../src/content/page-adapter.js';
import { SELECTORS } from '../src/content/selectors.js';
import { createBadgeOverlay } from '../src/content/badge-overlay.js';
import { createAutoExecutor } from '../src/content/executor.js';

// ================== 公共测试夹具 ==================

function makeBaseProfile(overrides = {}) {
  return {
    ...DEFAULT_PROFILE,
    targetPositions: ['AI算法工程师', '大模型工程师'],
    targetCities: ['成都', '杭州'],
    allowRemote: true,
    skills: ['Python', 'PyTorch', '大模型', 'RAG'],
    experienceYears: 3,
    education: 'master',
    confirmed: true,
    version: 1,
    ...overrides
  };
}

function makeBaseRules(overrides = {}) {
  return {
    enableBuiltinPositionAliases:
      overrides.enableBuiltinPositionAliases !== undefined
        ? Boolean(overrides.enableBuiltinPositionAliases)
        : DEFAULT_RULES.enableBuiltinPositionAliases,
    weights: { ...DEFAULT_RULES.weights, ...(overrides.weights || {}) },
    required: {
      ...DEFAULT_RULES.required,
      skills: [...DEFAULT_RULES.required.skills],
      ...(overrides.required || {})
    },
    exclude: {
      ...DEFAULT_RULES.exclude,
      workModes: [...DEFAULT_RULES.exclude.workModes],
      titleKeywords: [...DEFAULT_RULES.exclude.titleKeywords],
      companyKeywords: [...DEFAULT_RULES.exclude.companyKeywords],
      descriptionKeywords: [...DEFAULT_RULES.exclude.descriptionKeywords],
      cities: [...DEFAULT_RULES.exclude.cities],
      manualJobIds: [...DEFAULT_RULES.exclude.manualJobIds],
      ...(overrides.exclude || {})
    },
    thresholds: { ...DEFAULT_RULES.thresholds, ...(overrides.thresholds || {}) },
    customAliases: {
      positions: { ...(overrides.customAliases?.positions || {}) },
      skills: { ...(overrides.customAliases?.skills || {}) },
      cities: { ...(overrides.customAliases?.cities || {}) }
    }
  };
}

function makeGoodJob(overrides = {}) {
  return {
    cardIndex: 0,
    url: 'https://www.zhipin.com/job_detail/abc123456.html',
    domJobId: 'abc123456',
    title: 'AI算法工程师（大模型方向）',
    company: '星辰智算科技',
    salaryRaw: '25-40K·15薪',
    cityRaw: '成都·武侯区·桂溪',
    experienceRaw: '3-5年',
    educationRaw: '硕士',
    tags: ['Python', 'PyTorch', 'LLM', 'RAG'],
    description:
      '负责企业级大语言模型微调与 RAG 知识库问答系统研发，熟练使用 Python、PyTorch、Transformers 等框架，具备扎实算法功底。',
    alreadyCommunicated: false,
    ...overrides
  };
}

// ================== 1. utils.js 核心工具测试 ==================

test('1. pickRandomIntervalSec(40, 80) 连续 500 次采样均在 [40.0, 80.0] 且严格保留 1 位小数', () => {
  const uniqueValues = new Set();
  let hasDecimalPart = false;

  for (let i = 0; i < 500; i++) {
    const val = pickRandomIntervalSec(40, 80);
    assert.ok(val >= 40.0 && val <= 80.0, `采样越界: ${val}`);
    const scaled = val * 10;
    assert.ok(
      Math.abs(scaled - Math.round(scaled)) < 1e-9,
      `精度超出 1 位小数: ${val}`
    );
    uniqueValues.add(val);
    if (Math.round(scaled) % 10 !== 0) {
      hasDecimalPart = true;
    }
  }

  assert.ok(uniqueValues.size > 30, `随机分布样本过少: ${uniqueValues.size}`);
  assert.ok(hasDecimalPart, '500 次采样应包含非整数的 1 位小数样本');

  // 边界与反序参数容错
  assert.equal(pickRandomIntervalSec(80, 40, () => 0), 40.0);
  assert.equal(pickRandomIntervalSec(40, 80, () => 0.999999), 80.0);
  assert.equal(pickRandomIntervalSec(53.4, 53.4, () => 0.5), 53.4);
});

test('2. formatCountdownSec 严格格式化为 1 位小数 XX.Xs', () => {
  assert.equal(formatCountdownSec(53400), '53.4s');
  assert.equal(formatCountdownSec(40000), '40.0s');
  assert.equal(formatCountdownSec(80000), '80.0s');
  assert.equal(formatCountdownSec(500), '0.5s');
  assert.equal(formatCountdownSec(0), '0.0s');
  assert.equal(formatCountdownSec(-1200), '0.0s');
  assert.equal(formatCountdownSec(NaN), '0.0s');
});

test('3. escapeHtml 完整转义 & < > " \' ` 杜绝文本与属性注入 XSS', () => {
  const payload = `<img src=x onerror="alert('xss')" data-a=\`1\`>&`;
  const escaped = escapeHtml(payload);
  assert.equal(
    escaped,
    '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot; data-a=&#96;1&#96;&gt;&amp;'
  );
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
  assert.equal(escaped.includes('"'), false);
  assert.equal(escaped.includes("'"), false);
  assert.equal(escaped.includes('`'), false);
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

test('4. matchTermWithBoundary 词边界防护（Java/C/Go/JS 不误中，独立词与中文词精确命中）', () => {
  // 防止短英文词子串误中
  assert.equal(matchTermWithBoundary('精通 JavaScript 和 TypeScript 开发', 'Java'), false);
  assert.equal(matchTermWithBoundary('熟悉 C++、C#、CSS、React 前端框架', 'C'), false);
  assert.equal(matchTermWithBoundary('使用 MongoDB 和 Django 构建服务', 'Go'), false);
  assert.equal(matchTermWithBoundary('熟悉 Vue.js 和 React.js 框架', 'JS'), false);

  // 独立英文词、中英混排、特殊符号词与中文词精准命中
  assert.equal(matchTermWithBoundary('熟悉Java后端开发与JVM调优', 'Java'), true);
  assert.equal(matchTermWithBoundary('熟练掌握 C/C++ 系统编程', 'C'), true);
  assert.equal(matchTermWithBoundary('熟练掌握 C/C++ 系统编程', 'C++'), true);
  assert.equal(matchTermWithBoundary('精通 Go 语言与高并发微服务', 'Go'), true);
  assert.equal(matchTermWithBoundary('熟悉 JS / ES6 前端工程化', 'JS'), true);
  assert.equal(matchTermWithBoundary('负责大语言模型与AI算法研发', 'AI算法'), true);
  assert.equal(matchTermWithBoundary('负责大语言模型与RAG系统搭建', '大语言模型'), true);
});

test('5. isAllowedBossHost 仅允许 zhipin.com 与 boss.cn 域名', () => {
  assert.equal(isAllowedBossHost('https://www.zhipin.com/web/geek/job'), true);
  assert.equal(isAllowedBossHost('https://zhipin.com/'), true);
  assert.equal(isAllowedBossHost('https://www.boss.cn/web/geek/chat'), true);
  assert.equal(isAllowedBossHost('https://evil-zhipin.com/job'), false);
  assert.equal(isAllowedBossHost('https://zhipin.com.attacker.tld/job'), false);
  assert.equal(isAllowedBossHost('javascript:alert(1)'), false);
});

// ================== 2. job-normalizer.js 规整测试 ==================

test('6. parseSalaryRangeK 支持月薪/年薪/13-16薪/面议与元/万换算', () => {
  const monthly = parseSalaryRangeK('20-35K');
  assert.equal(monthly.known, true);
  assert.equal(monthly.minK, 20);
  assert.equal(monthly.maxK, 35);
  assert.equal(monthly.months, 12);
  assert.equal(monthly.effectiveMinK, 20);
  assert.equal(monthly.effectiveMaxK, 35);

  const multiSingle = parseSalaryRangeK('24-36K·15薪');
  assert.equal(multiSingle.known, true);
  assert.equal(multiSingle.monthsMin, 15);
  assert.equal(multiSingle.monthsMax, 15);
  assert.equal(multiSingle.effectiveMinK, 30);
  assert.equal(multiSingle.effectiveMaxK, 45);

  const multiRange = parseSalaryRangeK('24-30K·13-16薪');
  assert.equal(multiRange.known, true);
  assert.equal(multiRange.monthsMin, 13);
  assert.equal(multiRange.monthsMax, 16);
  assert.equal(multiRange.effectiveMinK, 26);
  assert.equal(multiRange.effectiveMaxK, 40);

  const annual = parseSalaryRangeK('24-36万/年');
  assert.equal(annual.known, true);
  assert.equal(annual.period, 'year');
  assert.equal(annual.minK, 20);
  assert.equal(annual.maxK, 30);
  assert.equal(annual.annualMinK, 240);
  assert.equal(annual.annualMaxK, 360);

  const yuanMonthly = parseSalaryRangeK('8000-12000元/月');
  assert.equal(yuanMonthly.known, true);
  assert.equal(yuanMonthly.minK, 8);
  assert.equal(yuanMonthly.maxK, 12);

  const negotiable = parseSalaryRangeK('薪资面议');
  assert.equal(negotiable.known, false);
  assert.equal(negotiable.negotiable, true);
});

test('7. parseExperienceMinYears 支持区间/以上/应届/以内/不限', () => {
  const range = parseExperienceMinYears('3-5年');
  assert.equal(range.known, true);
  assert.equal(range.minYears, 3);
  assert.equal(range.maxYears, 5);

  const above = parseExperienceMinYears('5年以上');
  assert.equal(above.known, true);
  assert.equal(above.minYears, 5);
  assert.equal(above.maxYears, null);

  const unlimited = parseExperienceMinYears('经验不限');
  assert.equal(unlimited.known, true);
  assert.equal(unlimited.unlimited, true);
  assert.equal(unlimited.minYears, 0);

  const fresh = parseExperienceMinYears('在校/应届');
  assert.equal(fresh.known, true);
  assert.equal(fresh.freshGraduate, true);
  assert.equal(fresh.minYears, 0);

  const under = parseExperienceMinYears('1年以内');
  assert.equal(under.known, true);
  assert.equal(under.minYears, 0);
  assert.equal(under.maxYears, 1);
});

test('8. parseEducationLevel 严格遵循学历层级与最低准入解析', () => {
  assert.equal(parseEducationLevel('学历不限').level, EDUCATION_LEVELS.unlimited);
  assert.equal(parseEducationLevel('大专').level, EDUCATION_LEVELS.associate);
  assert.equal(parseEducationLevel('统招本科').level, EDUCATION_LEVELS.bachelor);
  assert.equal(parseEducationLevel('硕士研究生').level, EDUCATION_LEVELS.master);
  // 「博士研究生」不可被「研究生」误降级为硕士
  assert.equal(parseEducationLevel('博士研究生').key, 'doctor');
  assert.equal(parseEducationLevel('博士研究生').level, EDUCATION_LEVELS.doctor);
  // 「本科及以上，硕士优先」最低准入门槛为本科
  assert.equal(parseEducationLevel('本科及以上，硕士优先').key, 'bachelor');
  assert.ok(EDUCATION_LEVELS.associate < EDUCATION_LEVELS.bachelor);
  assert.ok(EDUCATION_LEVELS.bachelor < EDUCATION_LEVELS.master);
  assert.ok(EDUCATION_LEVELS.master < EDUCATION_LEVELS.doctor);
});

test('9. 城市规整（成都·武侯区·桂溪 -> 成都）与工作方式/技能识别', () => {
  assert.equal(normalizeCityName('成都·武侯区·桂溪'), '成都');
  assert.equal(normalizeCityName('北京市·朝阳区'), '北京');
  assert.equal(normalizeCityName('上海-浦东新区'), '上海');
  assert.equal(normalizeCityName('成都市'), '成都');

  const modes = detectWorkModes('长期驻场外包岗位，可接受暑期实习生，支持远程办公');
  assert.ok(modes.includes('外包'));
  assert.ok(modes.includes('实习'));
  assert.ok(modes.includes('远程'));

  const skills = extractJobSkills({
    title: '前端工程师',
    tags: ['JavaScript', 'Vue3', 'MongoDB'],
    description: '熟练掌握 React、TypeScript 与 NodeJS，无需 Java 和 Go'
  });
  assert.ok(skills.includes('JavaScript'));
  assert.ok(skills.includes('Vue'));
  assert.ok(skills.includes('React'));
  assert.ok(skills.includes('TypeScript'));
  assert.ok(skills.includes('Node.js'));
  assert.equal(skills.includes('Go'), true); // 文本含 "Go" 独立词

  // 确认纯 JavaScript/MongoDB 文本绝不会误抽 Java / Go
  const noFalseSkills = extractJobSkills({
    title: 'Web开发',
    tags: ['JavaScript', 'MongoDB', 'CSS'],
    description: '精通 JavaScript、CSS 与 MongoDB 数据库调优'
  });
  assert.equal(noFalseSkills.includes('Java'), false);
  assert.equal(noFalseSkills.includes('Go'), false);

  const normalized = normalizeJob(makeGoodJob());
  assert.equal(normalized.city, '成都');
  assert.equal(normalized.parseValid, true);
  assert.deepEqual(normalized.missingFields, []);
});

// ================== 3. matcher.js 评分与规则测试 ==================

test('10. validateRulesConflict 拦截全 0 权重、阈值倒挂与必需/排除冲突', () => {
  const profile = makeBaseProfile();

  // 全 0 权重报错
  const zeroWeightRes = validateRulesConflict(
    profile,
    makeBaseRules({
      weights: { position: 0, city: 0, skills: 0, experience: 0, education: 0 }
    })
  );
  assert.equal(zeroWeightRes.valid, false);
  assert.ok(zeroWeightRes.errors.some((e) => e.includes('权重之和不能为 0')));

  // 必需技能与排除词冲突
  const skillConflict = validateRulesConflict(
    profile,
    makeBaseRules({
      required: { skills: ['Python'] },
      exclude: { descriptionKeywords: ['python'] }
    })
  );
  assert.equal(skillConflict.valid, false);
  assert.ok(skillConflict.errors.some((e) => e.includes('Python')));

  // 期望城市与排除城市冲突
  const cityConflict = validateRulesConflict(
    profile,
    makeBaseRules({
      exclude: { cities: ['成都市'] }
    })
  );
  assert.equal(cityConflict.valid, false);
  assert.ok(cityConflict.errors.some((e) => e.includes('成都')));

  // 阈值倒挂
  const thresholdInv = validateRulesConflict(
    profile,
    makeBaseRules({
      thresholds: { candidateMinScore: 80, autoSendMinScore: 70, minCompleteness: 70 }
    })
  );
  assert.equal(thresholdInv.valid, false);
  assert.ok(thresholdInv.errors.some((e) => e.includes('阈值倒挂')));
});

test('11. evaluateJob 权重自动归一化与排除项最高优先级（高于高分）', () => {
  const profile = makeBaseProfile();

  // 非 100 总和的 5 维权重自动归一化，满分仍为 100
  const customWeightRules = makeBaseRules({
    weights: { position: 2, city: 1, skills: 5, experience: 1, education: 1 }
  });
  const goodRes = evaluateJob(makeGoodJob(), profile, customWeightRules, {});
  assert.equal(goodRes.status, JOB_STATUS.READY);
  assert.equal(goodRes.eligibleForAuto, true);
  assert.equal(goodRes.totalScore, 100);
  assert.equal(Object.keys(goodRes.dimensions).length, 5);
  const sumNormW = Object.values(goodRes.dimensions).reduce((s, d) => s + d.normalizedWeight, 0);
  assert.ok(Math.abs(sumNormW - 100) < 0.5, `归一化权重之和应为 100，实际 ${sumNormW}`);

  // 排除项高于高分：即使 5 维满分 100，命中外包/排除公司仍标 EXCLUDED 且绝不自动发送
  const outsourceJob = makeGoodJob({
    title: 'AI算法工程师（驻场外包）',
    description: '高薪外包驻场项目，负责大语言模型微调与 RAG 知识库问答研发，使用 Python、PyTorch。'
  });
  const excludedRes = evaluateJob(outsourceJob, profile, makeBaseRules(), {});
  assert.equal(excludedRes.totalScore, 100);
  assert.equal(excludedRes.status, JOB_STATUS.EXCLUDED);
  assert.equal(excludedRes.eligibleForAuto, false);
  assert.ok(excludedRes.excludeReasons.some((r) => r.includes('外包')));
});

test('12. evaluateJob 必需项缺失标 needs_confirm 不发送 & 严格缺失降完整度与双阈值', () => {
  const profile = makeBaseProfile();

  // 必需学历但岗位学历要求缺失 -> needs_confirm，不可自动发送
  const reqEduRules = makeBaseRules({ required: { education: true, strictMissing: true } });
  const missingEduRes = evaluateJob(makeGoodJob({ educationRaw: '' }), profile, reqEduRules, {});
  assert.equal(missingEduRes.status, JOB_STATUS.NEEDS_CONFIRM);
  assert.equal(missingEduRes.eligibleForAuto, false);
  assert.ok(missingEduRes.skipReasons.some((r) => r.includes('学历要求')));

  // 缺少职位描述 -> 完整度降至 65% (< 70%) -> 即使总分 >= 70 也标 needs_confirm 不发送
  const missingDescJob = makeGoodJob({ description: '' });
  const missingDescRes = evaluateJob(missingDescJob, profile, makeBaseRules(), {});
  assert.equal(missingDescRes.completeness, 65);
  assert.ok(missingDescRes.totalScore >= 70, `总分应 >= 70，实际 ${missingDescRes.totalScore}`);
  assert.equal(missingDescRes.status, JOB_STATUS.NEEDS_CONFIRM);
  assert.equal(missingDescRes.eligibleForAuto, false);
  assert.ok(missingDescRes.missingFields.includes('description'));

  // 候选区间（55 <= score < 70）-> candidate，不自动发送
  const candidateJob = makeGoodJob({
    title: 'AI算法工程师',
    cityRaw: '深圳·南山区', // 城市不匹配 (-15)
    tags: ['Python', 'PyTorch'], // 技能命中 2/4 (-17.5)
    description: '负责公司内部机器学习算法模型搭建与Python工程化落地，日常参与特征工程与模型评估。'
  });
  const candRes = evaluateJob(candidateJob, profile, makeBaseRules(), {});
  assert.ok(candRes.totalScore >= 55 && candRes.totalScore < 70, `实际得分 ${candRes.totalScore}`);
  assert.equal(candRes.status, JOB_STATUS.CANDIDATE);
  assert.equal(candRes.eligibleForAuto, false);

  // 低分 (< 55) -> skipped
  const lowJob = makeGoodJob({
    title: '前台行政专员',
    cityRaw: '哈尔滨',
    salaryRaw: '4-6K',
    experienceRaw: '10年以上',
    educationRaw: '博士',
    tags: ['办公软件'],
    description: '负责公司日常访客接待、行政采购、会议室管理与办公资产台账维护工作。'
  });
  const lowRes = evaluateJob(lowJob, profile, makeBaseRules(), {});
  assert.ok(lowRes.totalScore < 55);
  assert.equal(lowRes.status, JOB_STATUS.SKIPPED);
  assert.equal(lowRes.eligibleForAuto, false);
});

test('13. evaluateJob 100% 确定性复现 & sortMatchedJobs 严格排序优先级且不修改原数组', () => {
  const profile = makeBaseProfile();
  const rules = makeBaseRules();
  const job = makeGoodJob();

  const run1 = evaluateJob(job, profile, rules, {});
  const run2 = evaluateJob(job, profile, rules, {});
  assert.deepEqual(run1, run2);

  const mockItems = [
    { jobKey: 'a', eligibleForAuto: false, totalScore: 95, completeness: 100, cardIndex: 0 },
    { jobKey: 'b', eligibleForAuto: true, totalScore: 80, completeness: 100, cardIndex: 2 },
    { jobKey: 'c', eligibleForAuto: true, totalScore: 90, completeness: 80, cardIndex: 3 },
    { jobKey: 'd', eligibleForAuto: true, totalScore: 90, completeness: 100, cardIndex: 5 },
    { jobKey: 'e', eligibleForAuto: true, totalScore: 90, completeness: 100, cardIndex: 1 }
  ];
  const snapshot = mockItems.map((x) => x.jobKey);
  const sorted = sortMatchedJobs(mockItems);

  // 原数组不被修改
  assert.deepEqual(mockItems.map((x) => x.jobKey), snapshot);
  // 排序优先级：eligibleForAuto -> totalScore -> completeness -> cardIndex
  assert.deepEqual(
    sorted.map((x) => x.jobKey),
    ['e', 'd', 'c', 'b', 'a']
  );
});

// ================== 4. deduplicator.js 去重与碰撞测试 ==================

test('14. buildJobIdentity 严格按 URL ID > DOM ID > 归一化指纹 生成主键', () => {
  const byUrl = buildJobIdentity({
    url: 'https://www.zhipin.com/job_detail/URL_999.html?lid=xxx',
    domJobId: 'DOM_888',
    title: 'AI算法工程师',
    company: '星辰科技'
  });
  assert.equal(byUrl.source, 'url');
  assert.equal(byUrl.jobKey, 'job:URL_999');

  const byDom = buildJobIdentity({
    url: '',
    domJobId: 'DOM_888',
    title: 'AI算法工程师',
    company: '星辰科技'
  });
  assert.equal(byDom.source, 'dom');
  assert.equal(byDom.jobKey, 'job:DOM_888');

  const byFp = buildJobIdentity({
    title: 'AI算法工程师',
    company: '星辰科技',
    cityRaw: '成都·武侯区',
    salaryRaw: '25-40K'
  });
  assert.equal(byFp.source, 'fingerprint');
  assert.ok(byFp.jobKey.startsWith('fp:'));
  assert.equal(byFp.fingerprint.length, 8);
});

test('15. checkDeduplication 跨页去重、不同职位指纹碰撞标 collision 与全部阻断态校验', () => {
  const jobPage1 = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/JOB_A01.html',
    domJobId: 'JOB_A01'
  });
  const id1 = buildJobIdentity(jobPage1);

  // A. 所有阻断态均阻断重发（sending/sent/replied/interview/rejected/unknown_result/external_processed）
  for (const status of BLOCKING_RECORD_STATUSES) {
    const recordsMap = {
      [id1.jobKey]: {
        jobKey: id1.jobKey,
        urlJobId: 'JOB_A01',
        fingerprint: id1.fingerprint,
        title: jobPage1.title,
        company: jobPage1.company,
        status
      }
    };
    const res = checkDeduplication(jobPage1, recordsMap);
    assert.equal(res.blocked, true, `状态 ${status} 必须阻断重发`);
    assert.equal(res.collision, false);
  }

  // failed 状态不阻断重发
  const failedMap = {
    [id1.jobKey]: {
      jobKey: id1.jobKey,
      urlJobId: 'JOB_A01',
      fingerprint: id1.fingerprint,
      title: jobPage1.title,
      company: jobPage1.company,
      status: JOB_STATUS.FAILED
    }
  };
  assert.equal(checkDeduplication(jobPage1, failedMap).blocked, false);

  // B. 跨页去重：页面2仅带 DOM ID 或无 ID 但同指纹，命中页面1已发台账
  const sentMap = {
    [id1.jobKey]: {
      jobKey: id1.jobKey,
      urlJobId: 'JOB_A01',
      fingerprint: id1.fingerprint,
      title: jobPage1.title,
      company: jobPage1.company,
      status: JOB_STATUS.SENT
    }
  };
  const sameJobNoUrl = { ...jobPage1, url: '', domJobId: '' };
  const crossPageRes = checkDeduplication(sameJobNoUrl, sentMap);
  assert.equal(crossPageRes.blocked, true);
  assert.equal(crossPageRes.collision, false);

  // C. 不同职位指纹碰撞标 collision: true（显式 ID 不同但组合指纹一致）
  const distinctIdSameFpJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/JOB_B99.html',
    domJobId: 'JOB_B99'
  });
  const collisionRes1 = checkDeduplication(distinctIdSameFpJob, sentMap);
  assert.equal(collisionRes1.blocked, true);
  assert.equal(collisionRes1.collision, true);

  // D. 哈希碰撞测试：无显式 ID 的新职位与台账同 fp key 但公司/职位名不同 -> collision: true
  const noIdJob = {
    title: '后端开发工程师',
    company: '银河互动',
    cityRaw: '北京',
    salaryRaw: '20-30K'
  };
  const noIdIdentity = buildJobIdentity(noIdJob);
  const hashCollisionMap = {
    [noIdIdentity.jobKey]: {
      jobKey: noIdIdentity.jobKey,
      fingerprint: noIdIdentity.fingerprint,
      title: '完全不同的岗位名称',
      company: '完全不同的公司名称',
      status: JOB_STATUS.SENT
    }
  };
  const collisionRes2 = checkDeduplication(noIdJob, hashCollisionMap);
  assert.equal(collisionRes2.blocked, true);
  assert.equal(collisionRes2.collision, true);

  // E. 在 evaluateJob 中碰撞应标为 needs_confirm 且不自动发送
  const evalCollision = evaluateJob(distinctIdSameFpJob, makeBaseProfile(), makeBaseRules(), sentMap);
  assert.equal(evalCollision.status, JOB_STATUS.NEEDS_CONFIRM);
  assert.equal(evalCollision.eligibleForAuto, false);
});

// ================== 5. stats.js 统计与回复率测试 ==================

test('16. computeStats 回复率严格 0~100%、面试计入回复、异常态不计分母、7天趋势日期严格对齐', () => {
  const now = new Date(2026, 4, 15, 14, 30, 0).getTime(); // 2026-05-15 14:30:00 本地时间
  const dayMs = 86400000;
  const twoDaysAgo = now - 2 * dayMs;
  const fiveDaysAgo = now - 5 * dayMs;
  const tenDaysAgo = now - 10 * dayMs;

  const recordsMap = {
    // 1. 2天前发送，今天 HR 回复（跨天回复）
    r1: { status: JOB_STATUS.REPLIED, sentAt: twoDaysAgo, repliedAt: now },
    // 2. 5天前发送，今天约面试（面试应计入回复率与面试率）
    r2: { status: JOB_STATUS.INTERVIEW, sentAt: fiveDaysAgo, repliedAt: now, interviewAt: now },
    // 3. 今天发送，尚未回复
    r3: { status: JOB_STATUS.SENT, sentAt: now },
    // 4. 10天前发送，已拒绝（计入有效已沟通分母，不进入近7天趋势）
    r4: { status: JOB_STATUS.REJECTED, sentAt: tenDaysAgo },
    // 以下 4 条均不得计入有效已沟通分母：
    r5: { status: JOB_STATUS.SENDING, createdAt: now },
    r6: { status: JOB_STATUS.FAILED, createdAt: now },
    r7: { status: JOB_STATUS.UNKNOWN_RESULT, createdAt: now },
    r8: { status: JOB_STATUS.EXTERNAL_PROCESSED, createdAt: now }
  };

  const stats = computeStats(recordsMap, { dailyLimit: 300 }, now);

  // 今日：沟通 1，回复 2（跨天），面试 1；剩余额度 299
  assert.equal(stats.today.date, '2026-05-15');
  assert.equal(stats.today.greetedCount, 1);
  assert.equal(stats.today.repliedCount, 2);
  assert.equal(stats.today.interviewCount, 1);
  assert.equal(stats.today.remainingQuota, 299);

  // 累计：分母 = 4 (r1,r2,r3,r4)，分子回复 = 2 (r1,r2)，面试 = 1 (r2)
  assert.equal(stats.allTime.totalGreeted, 4);
  assert.equal(stats.allTime.repliedCount, 2);
  assert.equal(stats.allTime.interviewCount, 1);
  assert.equal(stats.allTime.rejectedCount, 1);
  assert.equal(stats.allTime.responseRate, 50.0);
  assert.equal(stats.allTime.interviewRate, 25.0);
  assert.equal(stats.allTime.unknownCount, 1);
  assert.equal(stats.allTime.failedCount, 1);
  assert.equal(stats.allTime.externalCount, 1);
  assert.ok(stats.allTime.responseRate >= 0 && stats.allTime.responseRate <= 100);

  // 近 7 天趋势桶严格对齐 2026-05-09 ~ 2026-05-15
  assert.equal(stats.trend7Days.length, 7);
  assert.equal(stats.trend7Days[0].date, '2026-05-09');
  assert.equal(stats.trend7Days[6].date, '2026-05-15');
  assert.equal(stats.trend7Days[6].label, '05-15');

  const bucketByDate = Object.fromEntries(stats.trend7Days.map((b) => [b.date, b]));
  assert.equal(bucketByDate[formatLocalDate(fiveDaysAgo)].greeted, 1);
  assert.equal(bucketByDate[formatLocalDate(twoDaysAgo)].greeted, 1);
  assert.equal(bucketByDate['2026-05-15'].greeted, 1);
  assert.equal(bucketByDate['2026-05-15'].replied, 2);
});

// ================== 6. storage.js 硬限制、备份对称与日志清理测试 ==================

test('17. storage.js 强制钳位硬限制（每日上限<=300、随机间隔>=20s、未确认禁开总开关）', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());

  // 尝试突破每日上限和最小间隔，且未完成两项确认试图开启总开关
  const clamped = await storage.saveExecConfig({
    dailyLimit: 9999,
    minIntervalSec: 5,
    maxIntervalSec: 12.34,
    masterEnabled: true,
    riskAcknowledged: true,
    bossGreetingConfirmed: false
  });
  assert.equal(clamped.dailyLimit, HARD_LIMITS.MAX_DAILY_LIMIT); // 300
  assert.equal(clamped.minIntervalSec, HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC); // 20
  assert.equal(clamped.maxIntervalSec, HARD_LIMITS.MIN_COOLDOWN_FLOOR_SEC); // 20
  assert.equal(clamped.masterEnabled, false);

  // 反向间隔自动校正 + 下限钳位为 1
  const ordered = await storage.saveExecConfig({
    dailyLimit: 0,
    minIntervalSec: 80.56,
    maxIntervalSec: 40.12,
    masterEnabled: true,
    riskAcknowledged: true,
    bossGreetingConfirmed: true
  });
  assert.equal(ordered.dailyLimit, 1);
  assert.equal(ordered.minIntervalSec, 40.1);
  assert.equal(ordered.maxIntervalSec, 80.6);
  assert.equal(ordered.masterEnabled, true);
});

test('18. storage.js 导出导入全对称（导入后强制关闭总开关）& 清理过期日志绝不动去重台账', async () => {
  const storage1 = createStorageAdapter(createMemoryStorageArea());
  await storage1.saveProfile(makeBaseProfile({ notes: '期望技术氛围好' }));
  await storage1.saveRules(makeBaseRules({ exclude: { companyKeywords: ['某外包公司'] } }));
  await storage1.saveExecConfig({
    dailyLimit: 120,
    minIntervalSec: 45.5,
    maxIntervalSec: 75.5,
    riskAcknowledged: true,
    bossGreetingConfirmed: true,
    masterEnabled: true
  });
  await storage1.saveRecordsMap({
    'job:keep_me': {
      jobKey: 'job:keep_me',
      title: 'AI算法工程师',
      company: '星辰科技',
      status: JOB_STATUS.SENT,
      sentAt: Date.now() - 60 * 86400000 // 60 天前的历史沟通记录
    }
  });
  const now = Date.now();
  await storage1.saveLogs([
    { id: 'old_log', timestamp: now - 30 * 86400000, event: 'old' },
    { id: 'fresh_log', timestamp: now - 1000, event: 'fresh' }
  ]);
  await storage1.saveOnboarding({ completed: true, completedAt: now });

  // 清理 14 天过期日志：仅删 old_log，60 天前的台账 job:keep_me 必须完好无损
  const keptLogs = await storage1.pruneExpiredLogs(14);
  assert.equal(keptLogs.length, 1);
  assert.equal(keptLogs[0].id, 'fresh_log');
  const recordsAfterPrune = await storage1.getRecordsMap();
  assert.ok(recordsAfterPrune['job:keep_me'], '清理日志绝对不能删除去重台账');

  // 导出再导入到全新存储实例
  const bundle = await storage1.exportAll();
  assert.equal(bundle.schema, 'boss-job-assistant-backup');
  assert.equal(bundle.version, APP_VERSION);

  const storage2 = createStorageAdapter(createMemoryStorageArea());
  const importRes = await storage2.importAll(bundle);
  assert.equal(importRes.recordsCount, 1);
  assert.equal(importRes.logsCount, 1);

  const restoredProfile = await storage2.getProfile();
  const restoredRules = await storage2.getRules();
  const restoredCfg = await storage2.getExecConfig();
  const restoredRecords = await storage2.getRecordsMap();

  assert.deepEqual(restoredProfile.targetPositions, ['AI算法工程师', '大模型工程师']);
  assert.deepEqual(restoredRules.exclude.companyKeywords, ['某外包公司']);
  assert.equal(restoredCfg.dailyLimit, 120);
  assert.equal(restoredCfg.minIntervalSec, 45.5);
  assert.equal(restoredCfg.masterEnabled, false, '导入备份后必须强制关闭总开关');
  assert.equal(restoredRecords['job:keep_me'].status, JOB_STATUS.SENT);

  // 非法导入必须抛错，绝不假报成功
  await assert.rejects(() => storage2.importAll({ invalid: true }), /备份文件格式无效/);
  await assert.rejects(() => storage2.importAll({ data: { records: [] } }), /records 必须为对象映射/);
});

// ================== 7. service-worker.js 后台协调器测试 ==================

test('19. service-worker 启动恢复将遗留 sending 转为 unknown_result & 侧边栏断开秒停会话', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const broadcasts = [];
  let now = 1_700_000_000_000;

  await storage.saveRecordsMap({
    'job:stale_1': {
      jobKey: 'job:stale_1',
      title: '大模型工程师',
      company: '未来智能',
      status: JOB_STATUS.SENDING,
      createdAt: now - 30_000,
      updatedAt: now - 30_000
    }
  });

  const controller = createBackgroundController({
    storage,
    broadcastToBossTabs: async (type, payload) => broadcasts.push({ type, payload }),
    nowFn: () => now
  });

  // 1. 启动恢复将遗留 sending -> unknown_result
  const recovery = await controller.recoverOnStartup(true);
  assert.equal(recovery.recoveredCount, 1);
  const recs = await storage.getRecordsMap();
  assert.equal(recs['job:stale_1'].status, JOB_STATUS.UNKNOWN_RESULT);

  // 2. 启用前提条件并模拟侧边栏连接
  await controller.handleMessage(createMessage(MSG.SAVE_PROFILE, makeBaseProfile()));
  await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { riskAcknowledged: true, bossGreetingConfirmed: true })
  );
  await controller.handleMessage(createMessage(MSG.SAVE_EXEC_CONFIG, { masterEnabled: true }));

  let disconnectCb = null;
  const fakePort = {
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: (cb) => (disconnectCb = cb) },
    postMessage: () => {}
  };
  controller.registerSidePanelPort(fakePort);

  // 3. 申请全局单会话锁成功，第二会话被拒
  const lock1 = await controller.handleMessage(
    createMessage(MSG.ACQUIRE_SESSION_LOCK, { sessionId: 'sess_A', tabId: 101 })
  );
  assert.equal(lock1.ok, true);

  const lock2 = await controller.handleMessage(
    createMessage(MSG.ACQUIRE_SESSION_LOCK, { sessionId: 'sess_B', tabId: 102 })
  );
  assert.equal(lock2.ok, false);
  assert.ok(lock2.error.includes('单会话'));

  // 4. 侧边栏断开 -> 广播 EVT_SIDEPANEL_STATE { open: false } 并自动清理会话锁
  await disconnectCb();
  assert.ok(
    broadcasts.some((b) => b.type === MSG.EVT_SIDEPANEL_STATE && b.payload.open === false),
    '侧边栏关闭必须立即广播 open: false'
  );
  assert.equal(await storage.getSession(), null);
});

test('20. service-worker SYNC_CHAT_REPLIES 只读同步升级 sent->replied 并更新回复率', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const now = Date.now();
  const controller = createBackgroundController({ storage, nowFn: () => now });

  await controller.handleMessage(
    createMessage(MSG.UPSERT_RECORD, {
      jobKey: 'job:chat_1',
      urlJobId: 'chat_1',
      title: 'AI算法工程师',
      company: '星辰智算科技',
      status: JOB_STATUS.SENT
    })
  );
  await controller.handleMessage(
    createMessage(MSG.UPSERT_RECORD, {
      jobKey: 'job:chat_2',
      urlJobId: 'chat_2',
      title: '大模型应用开发',
      company: '云海数科',
      status: JOB_STATUS.SENT
    })
  );

  // 同步聊天页只读扫描结果：仅星辰智算有 HR 回复
  const syncRes = await controller.handleMessage(
    createMessage(MSG.SYNC_CHAT_REPLIES, {
      items: [
        { company: '星辰智算科技', title: 'AI算法工程师', hasHrReply: true },
        { company: '云海数科', title: '大模型应用开发', hasHrReply: false }
      ]
    })
  );
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.data.updatedCount, 1);
  assert.equal(syncRes.data.stats.allTime.totalGreeted, 2);
  assert.equal(syncRes.data.stats.allTime.repliedCount, 1);
  assert.equal(syncRes.data.stats.allTime.responseRate, 50.0);

  // CLEAR_RECORDS 未传 confirmed: true 必须被拒；CLEAR_LOGS 不影响 RECORDS
  const denyClear = await controller.handleMessage(createMessage(MSG.CLEAR_RECORDS, {}));
  assert.equal(denyClear.ok, false);
  await controller.handleMessage(createMessage(MSG.CLEAR_LOGS, {}));
  const afterClearLogs = await storage.getRecordsMap();
  assert.equal(Object.keys(afterClearLogs).length, 2);
});

// ================== 8. page-adapter.js 关键校验测试 ==================

test('21. verifyDetailMatchesCard 防串岗校验（通过与多维不一致阻断）', () => {
  const card = {
    jobId: 'J100',
    title: 'AI算法工程师',
    company: '星辰智算科技有限公司',
    salaryRaw: '25-40K·15薪'
  };

  assert.equal(
    verifyDetailMatchesCard(card, {
      jobId: 'J100',
      title: 'AI算法工程师',
      company: '星辰智算科技',
      salaryRaw: '25-40K'
    }).matched,
    true
  );

  // 职位名不一致 -> 串岗阻断
  const titleMismatch = verifyDetailMatchesCard(card, {
    jobId: '',
    title: '前端开发工程师',
    company: '星辰智算科技',
    salaryRaw: '25-40K'
  });
  assert.equal(titleMismatch.matched, false);

  // jobId 不一致 -> 串岗阻断
  const idMismatch = verifyDetailMatchesCard(card, {
    jobId: 'J999',
    title: 'AI算法工程师',
    company: '星辰智算科技',
    salaryRaw: '25-40K'
  });
  assert.equal(idMismatch.matched, false);

  // 薪资区间不一致 -> 串岗阻断
  const salaryMismatch = verifyDetailMatchesCard(card, {
    jobId: 'J100',
    title: 'AI算法工程师',
    company: '星辰智算科技',
    salaryRaw: '10-15K'
  });
  assert.equal(salaryMismatch.matched, false);
});

// ================== 9. 轻量级 Mock DOM 工厂（零第三方依赖） ==================

class MiniElement {
  constructor(tagName, { classes = [], attrs = {}, text = '', children = [], onClick = null } = {}) {
    this.tagName = tagName.toUpperCase();
    this._classes = new Set(classes);
    this._attrs = { ...attrs };
    this._text = text;
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.hidden = false;
    this.isConnected = true;
    this.disabled = false;
    this._onClick = onClick;
    this.classList = {
      contains: (c) => this._classes.has(c),
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c))
    };
    for (const child of children) this.appendChild(child);
  }

  get className() {
    return Array.from(this._classes).join(' ');
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
  }

  get href() {
    return this._attrs.href || '';
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
  }

  setAttribute(name, val) {
    this._attrs[name] = String(val);
  }

  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  getBoundingClientRect() {
    return this.hidden || this.style.display === 'none'
      ? { width: 0, height: 0 }
      : { width: 120, height: 40 };
  }

  click() {
    if (this._onClick) this._onClick(this);
  }

  matchesSimple(part) {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (trimmed === '*') return true;

    // 属性选择器 [attr="val"] / [attr*="val"] / [attr]
    let rest = trimmed;
    const attrRegex = /\[([^\]=*]+)(?:(\*)?="([^"]*)")?\]/g;
    let m;
    while ((m = attrRegex.exec(trimmed)) !== null) {
      const [, attrName, isContains, expected] = m;
      const actual = attrName === 'class' ? this.className : this.getAttribute(attrName);
      if (actual === null || actual === undefined) return false;
      if (expected !== undefined) {
        if (isContains) {
          if (!String(actual).includes(expected)) return false;
        } else if (String(actual) !== expected) {
          return false;
        }
      }
      rest = rest.replace(m[0], '');
    }

    // 标签 + 类名（如 a.btn-startchat、.message-item.item-friend）
    const classParts = rest.split('.');
    const tagPart = classParts[0].trim();
    const requiredClasses = classParts.slice(1).filter(Boolean);

    if (tagPart && tagPart !== '*' && this.tagName !== tagPart.toUpperCase()) {
      return false;
    }
    for (const cls of requiredClasses) {
      if (!this._classes.has(cls)) return false;
    }
    return true;
  }

  _walkAll(out = []) {
    for (const child of this.children) {
      out.push(child);
      child._walkAll(out);
    }
    return out;
  }

  _matchesSelector(selector) {
    // 支持逗号分隔多选择器与空格后代 / > 直接子元素
    return selector.split(',').some((single) => {
      const tokens = single.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return false;
      return this._matchTokensBackwards(tokens, tokens.length - 1);
    });
  }

  _matchTokensBackwards(tokens, idx) {
    if (!this.matchesSimple(tokens[idx])) return false;
    if (idx === 0) return true;
    if (tokens[idx - 1] === '>') {
      return Boolean(this.parentElement && this.parentElement._matchTokensBackwards(tokens, idx - 2));
    }
    let cur = this.parentElement;
    while (cur) {
      if (cur._matchTokensBackwards(tokens, idx - 1)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  querySelectorAll(selector) {
    return this._walkAll().filter((el) => el._matchesSelector(selector));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function createMiniDocument({ url = 'https://www.zhipin.com/web/geek/job', bodyChildren = [], loggedIn = true } = {}) {
  const htmlEl = new MiniElement('html');
  const body = new MiniElement('body', {
    attrs: { 'data-logged-in': loggedIn ? 'true' : 'false' },
    children: bodyChildren
  });
  htmlEl.appendChild(body);
  const win = {
    location: { href: url },
    getComputedStyle: (el) => ({
      display: el.style?.display || 'block',
      visibility: el.style?.visibility || 'visible',
      opacity: el.style?.opacity ?? '1',
      overflowY: el.style?.overflowY || 'visible'
    })
  };
  const doc = {
    documentElement: htmlEl,
    body,
    defaultView: win,
    location: { href: url },
    visibilityState: 'visible',
    querySelectorAll: (sel) => htmlEl.querySelectorAll(sel),
    querySelector: (sel) => htmlEl.querySelector(sel)
  };
  return { doc, win };
}

test('22. page-adapter.js 轻量假 DOM：页面识别、危险按钮拦截、确认弹窗唯一「留在此页」、聊天页只读扫描', () => {
  // A. 详情操作区含「投递简历」危险按钮 -> forbidden
  const forbiddenDetail = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('div', {
        classes: ['job-detail-op'],
        children: [
          new MiniElement('button', { classes: ['btn-collect'], text: '收藏' }),
          new MiniElement('a', { classes: ['btn-startchat'], text: '投递简历' })
        ]
      })
    ]
  });
  const env1 = createMiniDocument({
    url: 'https://www.zhipin.com/job_detail/abc123.html',
    bodyChildren: [forbiddenDetail]
  });
  assert.equal(detectPage(env1.doc, env1.win).pageType, PAGE_TYPES.JOB_DETAIL);
  assert.equal(inspectActionButton(env1.doc, env1.win).status, 'forbidden');

  const envSearch = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/job',
    bodyChildren: [new MiniElement('div', { classes: ['job-card-box'], text: 'AI算法工程师' })]
  });
  assert.equal(detectPage(envSearch.doc, envSearch.win).pageType, PAGE_TYPES.JOB_SEARCH);

  // B. 存在两个「立即沟通」按钮 -> ambiguous
  const dupBtnDetail = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('div', {
        classes: ['job-detail-op'],
        children: [
          new MiniElement('a', { classes: ['op-btn-chat'], text: '立即沟通' }),
          new MiniElement('a', { classes: ['btn-startchat'], text: '立即沟通' })
        ]
      })
    ]
  });
  const env2 = createMiniDocument({ bodyChildren: [dupBtnDetail] });
  assert.equal(inspectActionButton(env2.doc, env2.win).status, 'ambiguous');

  // C. 实测确认弹窗「已向BOSS发送消息」唯一定位「留在此页」，不误认「继续沟通」
  const stayBtn = new MiniElement('button', { classes: ['cancel-btn'], text: '留在此页' });
  const continueBtn = new MiniElement('button', { classes: ['btn-sure'], text: '继续沟通' });
  const successModal = new MiniElement('div', {
    classes: ['greet-boss-dialog'],
    children: [
      new MiniElement('div', { text: '已向BOSS发送消息' }),
      stayBtn,
      continueBtn
    ]
  });
  const env3 = createMiniDocument({ bodyChildren: [successModal] });
  const foundModal = findGreetSuccessModal(env3.doc, env3.win);
  assert.equal(foundModal.found, true);
  assert.equal(foundModal.stayButton, stayBtn);
  // 确认弹窗不被误判为未知风控弹窗
  assert.equal(detectRiskOrBlocker(env3.doc, env3.win).blocked, false);

  // D. 滑块验证码组件立即被 detectRiskOrBlocker 检出
  const captchaModal = new MiniElement('div', {
    classes: ['verify-slider-wrap'],
    text: '请拖动滑块完成安全验证'
  });
  const env4 = createMiniDocument({ bodyChildren: [captchaModal] });
  const risk = detectRiskOrBlocker(env4.doc, env4.win);
  assert.equal(risk.blocked, true);
  assert.equal(risk.kind, 'risk_control');

  // E. 聊天页只读扫描 HR 回复（不读正文，仅提取公司/岗位/是否回复）
  const chatDom = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/chat',
    bodyChildren: [
      new MiniElement('div', {
        classes: ['user-list'],
        children: [
          new MiniElement('div', {
            classes: ['geek-item'],
            attrs: {
              'data-company': '星辰智算科技',
              'data-title': 'AI算法工程师',
              'data-has-hr-reply': 'true'
            },
            children: [new MiniElement('span', { classes: ['notice-badge'], text: '1' })]
          }),
          new MiniElement('div', {
            classes: ['geek-item'],
            attrs: {
              'data-company': '云海数科',
              'data-title': '大模型应用开发'
            }
          })
        ]
      }),
      new MiniElement('div', {
        classes: ['chat-header'],
        children: [
          new MiniElement('span', { classes: ['company-name'], text: '星辰智算科技' }),
          new MiniElement('span', { classes: ['position-name'], text: 'AI算法工程师' })
        ]
      }),
      new MiniElement('div', { classes: ['message-item', 'item-friend'], text: '你好，方便发份简历吗' })
    ]
  });
  assert.equal(detectPage(chatDom.doc, chatDom.win).pageType, PAGE_TYPES.CHAT);
  const replies = scanChatRepliesReadOnly(chatDom.doc, chatDom.win);
  const starItem = replies.find((r) => r.company === '星辰智算科技');
  const cloudItem = replies.find((r) => r.company === '云海数科');
  assert.equal(starItem?.hasHrReply, true);
  assert.equal(cloudItem?.hasHrReply, false);
  // 确认不泄露聊天正文属性
  assert.equal('message' in starItem, false);
  assert.equal('text' in starItem, false);
});

// ================== 10. executor.js 端到端闭环与全场景熔断测试 ==================

/**
 * 构建带真实 BackgroundController + 内存存储 + 可控模拟页面的完整测试夹具
 */
async function createExecutorTestHarness({
  batches = [],
  profileOverrides = {},
  rulesOverrides = {},
  execConfigOverrides = {},
  behavior = {}
} = {}) {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const controller = createBackgroundController({ storage });

  // 预置已确认求职条件、匹配规则、已完成确认与总开关开启
  await controller.handleMessage(createMessage(MSG.SAVE_PROFILE, makeBaseProfile(profileOverrides)));
  if (Object.keys(rulesOverrides).length > 0) {
    await controller.handleMessage(createMessage(MSG.SAVE_RULES, makeBaseRules(rulesOverrides)));
  }
  await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { riskAcknowledged: true, bossGreetingConfirmed: true })
  );
  await controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, {
      masterEnabled: true,
      dailyLimit: 300,
      minIntervalSec: 40,
      maxIntervalSec: 80,
      ...execConfigOverrides
    })
  );

  // 模拟侧边栏生命周期连接
  let disconnectPortCb = null;
  const fakePort = {
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: (cb) => (disconnectPortCb = cb) },
    postMessage: () => {}
  };
  controller.registerSidePanelPort(fakePort);

  // 模拟页面状态机
  const eventTimeline = [];
  const snapshots = [];
  let loadedBatchIndex = 0;
  let visibleJobs = batches[0] ? [...batches[0]] : [];
  let selectedJob = visibleJobs[0] || null;
  let greetModalVisible = false;
  let docVisible = true;
  let currentUrl = 'https://www.zhipin.com/web/geek/job';
  let activeRisk = null;
  let greetClickCount = 0;
  let stayClickCount = 0;
  let continueClickCount = 0;
  let forbiddenClickCount = 0;

  const stayButton = {
    click() {
      stayClickCount += 1;
      eventTimeline.push('click:stay');
      if (!behavior.keepModalOpenAfterStay) {
        greetModalVisible = false;
      }
    }
  };

  const buildCardRecord = (job, idx) => ({
    cardIndex: idx,
    jobId: job.domJobId || job.jobId || '',
    urlJobId: job.domJobId || '',
    domJobId: job.domJobId || job.jobId || '',
    title: job.title,
    company: job.company,
    salaryRaw: job.salaryRaw,
    cityRaw: job.cityRaw,
    experienceRaw: job.experienceRaw,
    educationRaw: job.educationRaw,
    tags: job.tags || [],
    url: job.url || '',
    alreadyCommunicated: Boolean(job.alreadyCommunicated),
    element: {
      click() {
        eventTimeline.push(`click:card:${job.domJobId || job.title}`);
        if (behavior.mismatchDetail) {
          selectedJob = behavior.mismatchDetail;
        } else {
          selectedJob = job;
        }
      }
    }
  });

  const adapter = {
    detectPage: () => ({
      pageType: PAGE_TYPES.JOB_SEARCH,
      loggedIn: true,
      supported: true,
      canAutoExec: true,
      url: currentUrl,
      host: 'www.zhipin.com',
      reason: ''
    }),
    detectRiskOrBlocker: () => {
      if (activeRisk) return activeRisk;
      return { blocked: false, kind: null, message: '' };
    },
    scanJobCards: () => visibleJobs.map((j, idx) => buildCardRecord(j, idx)),
    readRightDetail: () => {
      if (!selectedJob) return null;
      return {
        jobId: selectedJob.domJobId || selectedJob.jobId || '',
        title: selectedJob.title,
        company: selectedJob.company,
        salaryRaw: selectedJob.salaryRaw,
        cityRaw: selectedJob.cityRaw,
        experienceRaw: selectedJob.experienceRaw,
        educationRaw: selectedJob.educationRaw,
        tags: selectedJob.tags || [],
        description: selectedJob.description || '',
        url: selectedJob.url || '',
        alreadyCommunicated: Boolean(selectedJob.alreadyCommunicated)
      };
    },
    verifyDetailMatchesCard,
    inspectActionButton: () => {
      if (!selectedJob) {
        return { status: 'missing', element: null, text: '', reason: '无详情' };
      }
      if (selectedJob.alreadyCommunicated) {
        return { status: 'already_communicated', element: null, text: '继续沟通', reason: '已沟通' };
      }
      if (selectedJob.actionType === 'forbidden') {
        return {
          status: 'forbidden',
          element: {
            click() {
              forbiddenClickCount += 1;
            }
          },
          text: '投递简历',
          reason: '详情操作区命中禁止触发的危险语义「投递简历」'
        };
      }
      if (selectedJob.actionType === 'ambiguous') {
        return {
          status: 'ambiguous',
          element: null,
          text: '立即沟通 / 立即沟通',
          reason: '存在多个候选沟通按钮'
        };
      }
      return {
        status: 'ready',
        text: '立即沟通',
        reason: '',
        element: {
          click() {
            greetClickCount += 1;
            eventTimeline.push(`click:greet:${selectedJob.domJobId}`);
            if (behavior.triggerRiskOnGreet) {
              activeRisk = behavior.triggerRiskOnGreet;
              return;
            }
            if (!behavior.suppressConfirmModal) {
              greetModalVisible = true;
              eventTimeline.push(`modal:已向BOSS发送消息:${selectedJob.domJobId}`);
            }
          }
        }
      };
    },
    findGreetSuccessModal: () => {
      if (!greetModalVisible) {
        return { found: false, modalElement: null, stayButton: null, ambiguousStayButton: false };
      }
      return {
        found: true,
        modalElement: { textContent: '已向BOSS发送消息' },
        stayButton,
        ambiguousStayButton: false
      };
    },
    scrollJobListDown: () => {
      eventTimeline.push('scroll');
      if (loadedBatchIndex + 1 < batches.length) {
        loadedBatchIndex += 1;
        visibleJobs = [...visibleJobs, ...batches[loadedBatchIndex]];
        eventTimeline.push(`batch_loaded:${loadedBatchIndex}`);
        return { scrolled: true, beforeTop: 0, afterTop: 600, containerType: 'ancestor' };
      }
      return { scrolled: false, beforeTop: 600, afterTop: 600, containerType: 'ancestor' };
    },
    scanChatRepliesReadOnly: () => [],
    isDocumentVisible: () => docVisible,
    getCurrentUrl: () => currentUrl
  };

  const bridge = {
    getStateSnapshot: () => controller.handleMessage(createMessage(MSG.GET_STATE_SNAPSHOT)),
    getRecords: () => controller.handleMessage(createMessage(MSG.GET_RECORDS)),
    upsertRecord: async (payload) => {
      const rec = payload?.record || payload;
      eventTimeline.push(`record:${rec.status}:${rec.jobKey}`);
      return controller.handleMessage(createMessage(MSG.UPSERT_RECORD, payload));
    },
    appendLog: (entry) => controller.handleMessage(createMessage(MSG.APPEND_LOG, entry)),
    acquireSessionLock: (payload) => controller.handleMessage(createMessage(MSG.ACQUIRE_SESSION_LOCK, payload)),
    heartbeatSession: (payload) => controller.handleMessage(createMessage(MSG.HEARTBEAT_SESSION, payload)),
    releaseSessionLock: (payload) => controller.handleMessage(createMessage(MSG.RELEASE_SESSION_LOCK, payload)),
    onUpdate: (snap) => {
      snapshots.push(snap);
      if (behavior.onSnapshot) behavior.onSnapshot(snap, controls);
    }
  };

  const executor = createAutoExecutor({
    adapter,
    bridge,
    sidePanelOpen: true,
    timings: {
      cardSwitchDelayMs: 1,
      detailSyncTimeoutMs: 40,
      modalConfirmTimeoutMs: 40,
      modalCloseTimeoutMs: 40,
      scrollWaitTimeoutMs: 25,
      pollIntervalMs: 5,
      countdownTickMs: 5,
      cooldownScale: 0.0005, // 将 40~80s 缩放为 20~40ms 以便单测高速稳定运行，仍完整检验 1 位小数逻辑
      sessionHeartbeatMs: 5000,
      maxEmptyScrolls: 5,
      ...(behavior.timings || {})
    }
  });

  const controls = {
    executor,
    controller,
    storage,
    eventTimeline,
    snapshots,
    setDocVisible: (v) => {
      docVisible = v;
    },
    setRisk: (r) => {
      activeRisk = r;
    },
    setUrl: (u) => {
      currentUrl = u;
    },
    closeSidePanel: async () => {
      if (disconnectPortCb) await disconnectPortCb();
      await executor.handleSidePanelState({ open: false });
    },
    getCounts: () => ({
      greetClickCount,
      stayClickCount,
      continueClickCount,
      forbiddenClickCount
    })
  };

  return controls;
}

test('23. executor.js 完整端到端闭环：扫描→点卡→防串岗→打分→先写sending→立即沟通→确认弹窗→写sent→留在此页→随机冷却→滚动加载→5次空滚结束', async () => {
  const batch1 = [
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/GOOD_01.html',
      domJobId: 'GOOD_01',
      title: 'AI算法工程师（大模型）',
      company: '星辰智算科技'
    }),
    // 排除项：外包岗（应直接跳过不点击发送）
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/EXCL_02.html',
      domJobId: 'EXCL_02',
      title: 'AI算法工程师（外包驻场）',
      company: '人力外包公司'
    }),
    // 缺职责岗：完整度 65% < 70%（应标 needs_confirm 不发送）
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/NODESC_03.html',
      domJobId: 'NODESC_03',
      title: '大模型工程师',
      company: '极光智能',
      description: ''
    }),
    // 已沟通岗（应跳过并记 external_processed）
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/DONE_04.html',
      domJobId: 'DONE_04',
      title: 'AI算法工程师',
      company: '天穹数据',
      alreadyCommunicated: true
    })
  ];
  const batch2 = [
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/GOOD_05.html',
      domJobId: 'GOOD_05',
      title: '大模型算法工程师',
      company: '云帆人工智能',
      cityRaw: '杭州·余杭区'
    })
  ];

  const harness = await createExecutorTestHarness({ batches: [batch1, batch2] });
  const startRes = await harness.executor.start();
  assert.equal(startRes.ok, true);
  await harness.executor.waitForIdle();

  const finalSnap = harness.executor.getSnapshot();
  assert.equal(finalSnap.status, EXEC_STATUS.COMPLETED);
  assert.equal(finalSnap.scroll.emptyScrollCount, 5, '必须连续 5 次空滚动后才自动结束');
  assert.equal(finalSnap.counts.sessionSent, 2);

  const counts = harness.getCounts();
  assert.equal(counts.greetClickCount, 2);
  assert.equal(counts.stayClickCount, 2);
  assert.equal(counts.continueClickCount, 0);

  // 验证严格顺序：先写 sending -> 点立即沟通 -> 弹窗确认 -> 写 sent -> 点留在此页
  const idxSending1 = harness.eventTimeline.indexOf('record:sending:job:GOOD_01');
  const idxGreet1 = harness.eventTimeline.indexOf('click:greet:GOOD_01');
  const idxModal1 = harness.eventTimeline.indexOf('modal:已向BOSS发送消息:GOOD_01');
  const idxSent1 = harness.eventTimeline.indexOf('record:sent:job:GOOD_01');
  const idxStay1 = harness.eventTimeline.indexOf('click:stay');
  assert.ok(idxSending1 >= 0 && idxSending1 < idxGreet1, '必须先写 sending 再点击立即沟通');
  assert.ok(idxGreet1 < idxModal1 && idxModal1 < idxSent1, '必须确认弹窗出现后再写 sent');
  assert.ok(idxSent1 < idxStay1, '必须在落盘 sent 后点击留在此页');

  // 验证滚动加载了第二批职位
  assert.ok(harness.eventTimeline.includes('batch_loaded:1'));
  assert.ok(harness.eventTimeline.includes('record:sent:job:GOOD_05'));

  // 验证冷却倒计时严格在 [40.0, 80.0] 且 1 位小数，且输出 XX.Xs
  const cooldownSnap = harness.snapshots.find((s) => s.status === EXEC_STATUS.COOLDOWN && s.cooldown.active);
  assert.ok(cooldownSnap, '应产生冷却倒计时推送快照');
  assert.ok(cooldownSnap.cooldown.totalSec >= 40.0 && cooldownSnap.cooldown.totalSec <= 80.0);
  assert.match(cooldownSnap.cooldown.remainingText, /^\d+\.\ds$/);

  // 验证最终存储状态与会话锁已释放
  const records = await harness.storage.getRecordsMap();
  assert.equal(records['job:GOOD_01'].status, JOB_STATUS.SENT);
  assert.equal(records['job:GOOD_05'].status, JOB_STATUS.SENT);
  assert.equal(records['job:DONE_04'].status, JOB_STATUS.EXTERNAL_PROCESSED);
  assert.equal(records['job:EXCL_02'], undefined);
  assert.equal(records['job:NODESC_03'], undefined);
  assert.equal(await harness.storage.getSession(), null);
});

test('24. executor.js 异常熔断：右侧防串岗失败立即阻断（绝不点击发送）', async () => {
  const job = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/CARD_01.html',
    domJobId: 'CARD_01'
  });
  const wrongDetail = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/WRONG_99.html',
    domJobId: 'WRONG_99',
    title: '完全不相关的销售岗位',
    company: '其他公司'
  });

  const harness = await createExecutorTestHarness({
    batches: [[job]],
    behavior: { mismatchDetail: wrongDetail }
  });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  const snap = harness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.BLOCKED);
  assert.equal(snap.blocker?.kind, 'detail_mismatch');
  assert.equal(harness.getCounts().greetClickCount, 0);
  assert.equal(await harness.storage.getSession(), null);
});

test('25. executor.js 异常熔断：命中「投递简历」危险按钮绝对禁止点击', async () => {
  const forbiddenJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/FORB_01.html',
    domJobId: 'FORB_01',
    actionType: 'forbidden'
  });

  const harness = await createExecutorTestHarness({ batches: [[forbiddenJob]] });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  const snap = harness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.BLOCKED);
  assert.equal(snap.blocker?.kind, 'forbidden_action');
  assert.equal(harness.getCounts().forbiddenClickCount, 0);
  assert.equal(harness.getCounts().greetClickCount, 0);
});

test('26. executor.js 异常熔断：验证码弹窗立即熔断停止', async () => {
  const job = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/CAP_01.html',
    domJobId: 'CAP_01'
  });

  const harness = await createExecutorTestHarness({
    batches: [[job]],
    behavior: {
      triggerRiskOnGreet: {
        blocked: true,
        kind: 'risk_control',
        message: '检测到滑块验证码，已立即暂停'
      }
    }
  });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  const snap = harness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.BLOCKED);
  assert.equal(snap.blocker?.kind, 'risk_control');
  const records = await harness.storage.getRecordsMap();
  assert.equal(records['job:CAP_01'].status, JOB_STATUS.UNKNOWN_RESULT);

  // 点击前就出现验证码时连点都不点
  const harnessPre = await createExecutorTestHarness({ batches: [[job]] });
  harnessPre.setRisk({ blocked: true, kind: 'risk_control', message: '请完成滑块安全验证' });
  const resPre = await harnessPre.executor.start();
  assert.equal(resPre.ok, false);
  assert.equal(harnessPre.executor.getSnapshot().status, EXEC_STATUS.BLOCKED);
  assert.equal(harnessPre.getCounts().greetClickCount, 0);
});

test('27. executor.js 异常熔断：点击后超时无确认弹窗记 unknown_result 且永不重试', async () => {
  const job = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/UNK_01.html',
    domJobId: 'UNK_01'
  });

  const harness = await createExecutorTestHarness({
    batches: [[job]],
    behavior: { suppressConfirmModal: true }
  });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  const snap = harness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.BLOCKED);
  assert.equal(snap.blocker?.kind, 'unknown_result');
  assert.equal(harness.getCounts().greetClickCount, 1);

  const records = await harness.storage.getRecordsMap();
  assert.equal(records['job:UNK_01'].status, JOB_STATUS.UNKNOWN_RESULT);

  // 即使重新启动新一轮执行，unknown_result 岗位也必须被去重永久锁死，绝不再次点击发送
  await harness.executor.stop();
  const restartRes = await harness.executor.start();
  assert.equal(restartRes.ok, true);
  await harness.executor.waitForIdle();
  assert.equal(harness.getCounts().greetClickCount, 1, 'unknown_result 岗位绝不可自动重试');
});

test('28. executor.js 异常熔断：标签页不可见自动暂停 & 侧边栏关闭秒停并释锁', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/VIS_01.html', domJobId: 'VIS_01' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/VIS_02.html', domJobId: 'VIS_02', company: '智海科技' })
  ];

  // A. 冷却期间标签页切后台 -> 立即 PAUSED (tab_hidden)
  let hidOnce = false;
  const harnessVis = await createExecutorTestHarness({
    batches: [jobs],
    behavior: {
      timings: { cooldownScale: 0.005 },
      onSnapshot: (snap, ctrls) => {
        if (!hidOnce && snap.status === EXEC_STATUS.COOLDOWN) {
          hidOnce = true;
          ctrls.setDocVisible(false);
          ctrls.executor.handleVisibilityChange(false);
        }
      }
    }
  });
  await harnessVis.executor.start();
  await harnessVis.executor.waitForIdle();
  assert.equal(harnessVis.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  assert.equal(harnessVis.executor.getSnapshot().blocker?.kind, 'tab_hidden');
  assert.equal(harnessVis.getCounts().greetClickCount, 1);

  // B. 冷却期间侧边栏关闭 -> 立即 STOPPED (sidepanel_closed) 且释放锁
  let closedOnce = false;
  const harnessSp = await createExecutorTestHarness({
    batches: [jobs],
    behavior: {
      timings: { cooldownScale: 0.005 },
      onSnapshot: (snap, ctrls) => {
        if (!closedOnce && snap.status === EXEC_STATUS.COOLDOWN) {
          closedOnce = true;
          ctrls.closeSidePanel();
        }
      }
    }
  });
  await harnessSp.executor.start();
  await harnessSp.executor.waitForIdle();
  assert.equal(harnessSp.executor.getSnapshot().status, EXEC_STATUS.STOPPED);
  assert.equal(harnessSp.executor.getSnapshot().blocker?.kind, 'sidepanel_closed');
  assert.equal(harnessSp.getCounts().greetClickCount, 1);
  assert.equal(await harnessSp.storage.getSession(), null);
});

test('29. executor.js 异常熔断：达到每日沟通上限自动停止，不超额发送', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/LIM_01.html', domJobId: 'LIM_01', company: '甲公司' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/LIM_02.html', domJobId: 'LIM_02', company: '乙公司' })
  ];

  const harness = await createExecutorTestHarness({
    batches: [jobs],
    execConfigOverrides: { dailyLimit: 1 }
  });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  const snap = harness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.COMPLETED);
  assert.equal(harness.getCounts().greetClickCount, 1);
  assert.equal(snap.stats.today.greetedCount, 1);
  assert.equal(snap.stats.today.remainingQuota, 0);
});

test('30. 端到端闭环：自动打招呼后在聊天页只读扫描 HR 回复并实时更新回复率', async () => {
  const jobs = [
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/REP_01.html',
      domJobId: 'REP_01',
      title: 'AI算法工程师',
      company: '星辰智算科技'
    }),
    makeGoodJob({
      url: 'https://www.zhipin.com/job_detail/REP_02.html',
      domJobId: 'REP_02',
      title: '大模型工程师',
      company: '云帆人工智能'
    })
  ];

  const harness = await createExecutorTestHarness({ batches: [jobs] });
  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.getCounts().greetClickCount, 2);

  // 初始回复率为 0%
  const beforeStats = await harness.controller.handleMessage(createMessage(MSG.GET_STATS));
  assert.equal(beforeStats.data.allTime.totalGreeted, 2);
  assert.equal(beforeStats.data.allTime.responseRate, 0);

  // 模拟打开 BOSS 聊天页，星辰智算 HR 已回复
  const chatEnv = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/chat',
    bodyChildren: [
      new MiniElement('div', {
        classes: ['user-list'],
        children: [
          new MiniElement('div', {
            classes: ['geek-item'],
            attrs: {
              'data-company': '星辰智算科技',
              'data-title': 'AI算法工程师',
              'data-has-hr-reply': 'true'
            }
          }),
          new MiniElement('div', {
            classes: ['geek-item'],
            attrs: {
              'data-company': '云帆人工智能',
              'data-title': '大模型工程师'
            }
          })
        ]
      })
    ]
  });

  const scannedReplies = scanChatRepliesReadOnly(chatEnv.doc, chatEnv.win);
  const syncRes = await harness.controller.handleMessage(
    createMessage(MSG.SYNC_CHAT_REPLIES, { items: scannedReplies })
  );
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.data.updatedCount, 1);
  assert.equal(syncRes.data.stats.allTime.totalGreeted, 2);
  assert.equal(syncRes.data.stats.allTime.repliedCount, 1);
  assert.equal(syncRes.data.stats.allTime.responseRate, 50.0);
});

test('31. executor.js 补充门禁：多按钮歧义拦截、紧急停止关闭总开关与释放会话锁', async () => {
  const ambigJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/AMB_01.html',
    domJobId: 'AMB_01',
    actionType: 'ambiguous'
  });

  const harness = await createExecutorTestHarness({ batches: [[ambigJob]] });
  await harness.executor.start();
  await harness.executor.waitForIdle();

  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.BLOCKED);
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'ambiguous_button');
  assert.equal(harness.getCounts().greetClickCount, 0);

  // 紧急停止必须关闭总开关并清除锁
  const stopRes = await harness.controller.handleMessage(createMessage(MSG.CMD_EMERGENCY_STOP));
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.data.execConfig.masterEnabled, false);
  await harness.executor.emergencyStop();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.STOPPED);
  assert.equal(await harness.storage.getSession(), null);
});

test('32. executor.js 暂停后恢复强制重跑页面与风控校验（有风控阻断恢复，清风控后顺利恢复）', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/RES_01.html', domJobId: 'RES_01', company: '智云一' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/RES_02.html', domJobId: 'RES_02', company: '智云二' })
  ];

  let pausedOnce = false;
  const harness = await createExecutorTestHarness({
    batches: [jobs],
    behavior: {
      timings: { cooldownScale: 0.005 },
      onSnapshot: (snap, ctrls) => {
        if (!pausedOnce && snap.status === EXEC_STATUS.COOLDOWN) {
          pausedOnce = true;
          ctrls.executor.pause('测试手动暂停');
        }
      }
    }
  });

  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  assert.equal(harness.getCounts().greetClickCount, 1);

  // 恢复前插入风控弹窗：resume() 必须强制重校验并拒绝恢复
  harness.setRisk({ blocked: true, kind: 'risk_control', message: '请先完成滑块验证' });
  const deniedResume = await harness.executor.resume();
  assert.equal(deniedResume.ok, false);
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.BLOCKED);
  assert.equal(harness.getCounts().greetClickCount, 1);

  // 解除风控后恢复：应顺利发送第 2 个岗位并完成 5 次空滚结束
  harness.setRisk(null);
  const okResume = await harness.executor.resume();
  assert.equal(okResume.ok, true);
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  assert.equal(harness.getCounts().greetClickCount, 2);
});

test('33. 回归验收：onlyCompleteJobs 开关生效 & SYNC_CHAT_REPLIES 触发回复率实时广播', async () => {
  const missingDescJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/COMP_01.html',
    domJobId: 'COMP_01',
    description: '' // 完整度 65% < 70%
  });

  // A. onlyCompleteJobs = true（默认）：缺职责岗位标 needs_confirm，绝不发送
  const strictHarness = await createExecutorTestHarness({
    batches: [[missingDescJob]],
    execConfigOverrides: { onlyCompleteJobs: true }
  });
  await strictHarness.executor.start();
  await strictHarness.executor.waitForIdle();
  assert.equal(strictHarness.getCounts().greetClickCount, 0);
  assert.equal(strictHarness.executor.getSnapshot().jobs[0]?.status, JOB_STATUS.NEEDS_CONFIRM);

  // B. onlyCompleteJobs = false：放开完整度门槛，高分岗位正常发送
  const relaxedHarness = await createExecutorTestHarness({
    batches: [[missingDescJob]],
    execConfigOverrides: { onlyCompleteJobs: false }
  });
  await relaxedHarness.executor.start();
  await relaxedHarness.executor.waitForIdle();
  assert.equal(relaxedHarness.getCounts().greetClickCount, 1);

  // C. SYNC_CHAT_REPLIES 升级 sent -> replied 后实时广播 EVT_CONFIG_UPDATED
  const runtimeEvents = [];
  const storage = createStorageAdapter(createMemoryStorageArea());
  const controller = createBackgroundController({
    storage,
    broadcastRuntimeEvent: async (type, payload) => runtimeEvents.push({ type, payload })
  });
  await controller.handleMessage(
    createMessage(MSG.UPSERT_RECORD, {
      jobKey: 'job:bc_1',
      urlJobId: 'bc_1',
      title: 'AI算法工程师',
      company: '星辰智算科技',
      status: JOB_STATUS.SENT
    })
  );
  const syncRes = await controller.handleMessage(
    createMessage(MSG.SYNC_CHAT_REPLIES, {
      items: [{ company: '星辰智算科技', title: 'AI算法工程师', hasHrReply: true }]
    })
  );
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.data.updatedCount, 1);
  assert.ok(
    runtimeEvents.some(
      (e) => e.type === MSG.EVT_CONFIG_UPDATED && e.payload?.reason === 'chat_replies_synced'
    ),
    'SYNC_CHAT_REPLIES 升级记录后必须广播 EVT_CONFIG_UPDATED 通知前端刷新回复率'
  );
});

test('34. collectDomDiagnostics 采集脱敏结构诊断快照（不泄露查询参数与隐私）', () => {
  const env = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/job?query=AI&secretToken=SENSITIVE_123',
    bodyChildren: [
      new MiniElement('div', {
        classes: ['job-list-box'],
        children: [
          new MiniElement('div', {
            classes: ['job-card-box'],
            attrs: { 'data-jobid': 'DIAG_01' },
            children: [
              new MiniElement('span', { classes: ['job-name'], text: 'AI算法工程师' }),
              new MiniElement('span', { classes: ['company-name'], text: '星辰智算' })
            ]
          })
        ]
      }),
      new MiniElement('div', {
        classes: ['job-detail-box'],
        children: [
          new MiniElement('button', { classes: ['btn-startchat'], text: '立即沟通' })
        ]
      }),
      new MiniElement('div', {
        classes: ['dialog-wrap'],
        children: [
          new MiniElement('div', { classes: ['dialog-title'], text: '已向BOSS发送消息' })
        ]
      })
    ]
  });

  const diag = collectDomDiagnostics(env.doc, env.win);
  assert.equal(diag.pathname, '/web/geek/job');
  assert.equal(JSON.stringify(diag).includes('SENSITIVE_123'), false, '绝不能泄露 URL query token');
  assert.equal(diag.pageType, PAGE_TYPES.JOB_SEARCH);
  assert.equal(diag.cardCount, 1);
  assert.equal(diag.cardSelector, '.job-card-box');
  assert.equal(diag.detailBoxVisible, true);
  assert.equal(diag.detailSelector, '.job-detail-box');
  assert.equal(diag.actionButtonStatus, 'ready');
  assert.ok(diag.actionButtonTexts.includes('立即沟通'));
  assert.equal(diag.visibleDialogCount, 1);
  assert.ok(diag.visibleDialogSnippets.includes('已向BOSS发送消息'));
});

test('35. 错误与诊断日志增强：扫描为空/熔断附带诊断 detail，后台未捕获异常自动落盘 sw_message_error', async () => {
  // A. 扫描 0 卡片记录 scan_empty_result + 诊断 detail
  const emptyHarness = await createExecutorTestHarness({ batches: [[]] });
  emptyHarness.executor.adapter.collectDomDiagnostics = () => ({
    pathname: '/web/geek/job',
    pageType: PAGE_TYPES.JOB_SEARCH,
    cardCount: 0,
    cardSelector: null,
    detailBoxVisible: false
  });
  const scanRes = await emptyHarness.executor.scanCurrentPage();
  assert.equal(scanRes.ok, true);
  const logsAfterScan = await emptyHarness.storage.getLogs();
  const emptyLog = logsAfterScan.find((l) => l.event === 'scan_empty_result');
  assert.ok(emptyLog, '扫描 0 张卡片时必须记录 scan_empty_result 日志');
  assert.equal(emptyLog.level, 'warn');
  assert.equal(emptyLog.detail?.cardCount, 0);
  assert.equal(emptyLog.detail?.cardSelector, null);

  // B. 熔断事件自动附带诊断 detail
  const badBtnJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/DIAG_FORBID.html',
    domJobId: 'DIAG_FORBID',
    actionType: 'forbidden'
  });
  const forbidHarness = await createExecutorTestHarness({ batches: [[badBtnJob]] });
  forbidHarness.executor.adapter.collectDomDiagnostics = () => ({
    pathname: '/web/geek/job',
    actionButtonStatus: 'forbidden',
    actionButtonTexts: ['投递简历']
  });
  await forbidHarness.executor.start();
  await forbidHarness.executor.waitForIdle();
  const forbidLogs = await forbidHarness.storage.getLogs();
  const breakerLog = forbidLogs.find((l) => l.event === 'breaker_forbidden_action');
  assert.ok(breakerLog, '熔断必须写入 breaker_forbidden_action 日志');
  assert.equal(breakerLog.level, 'error');
  assert.deepEqual(breakerLog.detail?.actionButtonTexts, ['投递简历']);

  // C. 后台发生未预期异常时自动记录 sw_message_error
  const memArea = createMemoryStorageArea();
  const storage = createStorageAdapter(memArea);
  const brokenStorage = {
    ...storage,
    async getRecordsMap() {
      throw new Error('模拟存储读取故障');
    }
  };
  const controller = createBackgroundController({ storage: brokenStorage });
  const failRes = await controller.handleMessage(createMessage(MSG.GET_RECORDS));
  assert.equal(failRes.ok, false);
  const swLogs = await storage.getLogs();
  const swErrLog = swLogs.find((l) => l.event === 'sw_message_error');
  assert.ok(swErrLog, '后台未捕获异常必须落盘 sw_message_error 日志');
  assert.equal(swErrLog.level, 'error');
  assert.equal(swErrLog.detail?.msgType, MSG.GET_RECORDS);
  assert.ok(swErrLog.reason.includes('模拟存储读取故障'));
});

test('36. 日志与备份导出统一归档至 boss-job-assistant-logs 子目录并带秒级时间戳防覆盖', async () => {
  const sampleDate = new Date(2026, 11, 23, 17, 35, 9);
  const ts = formatFilenameTimestamp(sampleDate);
  assert.equal(ts, '2026-12-23_17-35-09');
  assert.equal(ts.includes(':'), false, 'Windows 文件名不能包含冒号');

  const captured = [];
  const fakeDownloads = {
    async download(opts) {
      captured.push(opts);
      return 101;
    }
  };

  const logOut = await downloadJsonFile({
    data: { logs: [] },
    subfolder: 'boss-job-assistant-logs',
    filenamePrefix: 'boss-job-assistant-logs',
    now: sampleDate,
    downloadsApi: fakeDownloads
  });
  assert.equal(logOut.usedDownloadsApi, true);
  assert.equal(
    logOut.filename,
    'boss-job-assistant-logs/boss-job-assistant-logs-2026-12-23_17-35-09.json'
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0].filename, logOut.filename);
  assert.equal(captured[0].saveAs, false);
  assert.equal(captured[0].conflictAction, 'uniquify');

  const backupOut = await downloadJsonFile({
    data: { schema: 'boss-job-assistant-backup' },
    subfolder: 'boss-job-assistant-logs',
    filenamePrefix: 'boss-job-assistant-backup',
    now: sampleDate,
    downloadsApi: fakeDownloads
  });
  assert.equal(backupOut.usedDownloadsApi, true);
  assert.equal(
    backupOut.filename,
    'boss-job-assistant-logs/boss-job-assistant-backup-2026-12-23_17-35-09.json'
  );
});

test('37. 确认弹窗零 class 依赖文本锚点兜底（兼容未知 BOSS 弹窗类名与嵌套 span 按钮）', () => {
  const stayInnerSpan = new MiniElement('span', { text: '留在此页' });
  const stayLink = new MiniElement('a', {
    classes: ['unknown-stay-btn'],
    children: [stayInnerSpan]
  });
  const continueLink = new MiniElement('a', {
    classes: ['unknown-chat-btn'],
    text: '继续沟通'
  });

  // 故意使用完全不在 SELECTORS.modal.containers 中的未知类名
  const customModal = new MiniElement('div', {
    classes: ['boss-v9-unlisted-overlay-card'],
    children: [
      new MiniElement('div', { classes: ['hd'], text: '已向BOSS发送消息' }),
      new MiniElement('div', { classes: ['bd'], text: '你好呀，这个岗位我很感兴趣' }),
      new MiniElement('div', { classes: ['ft'], children: [stayLink, continueLink] })
    ]
  });

  const env = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/jobs',
    bodyChildren: [
      new MiniElement('div', {
        classes: ['job-detail-box'],
        children: [
          new MiniElement('div', {
            classes: ['op-btn-chat'],
            children: [new MiniElement('a', { classes: ['inner-chat-link'], text: '立即沟通' })]
          })
        ]
      }),
      customModal
    ]
  });

  const found = findGreetSuccessModal(env.doc, env.win);
  assert.equal(found.found, true, '必须通过文本锚点识别出未知 class 的确认弹窗');
  assert.equal(found.modalElement, customModal);
  assert.equal(found.ambiguousStayButton, false, '嵌套 span 不得造成留在此页按钮歧义');
  assert.equal(found.stayButton, stayLink, '必须唯一定位外层 <a> 留在此页按钮，绝不误点继续沟通');

  // 同时校验 inspectActionButton 自动下钻到内层 <a>
  const btn = inspectActionButton(env.doc, env.win);
  assert.equal(btn.status, 'ready');
  assert.equal(btn.element?.tagName, 'A');

  // 校验诊断快照包含 bodyHasGreetSuccessText 与真实容器类名
  const diag = collectDomDiagnostics(env.doc, env.win);
  assert.equal(diag.bodyHasGreetSuccessText, true);
  assert.equal(diag.greetModalFound, true);
  assert.equal(diag.greetModalStayButtonFound, true);
  assert.ok(diag.greetModalTagClass?.includes('boss-v9-unlisted-overlay-card'));
});

test('38. 点击立即沟通后无弹窗但按钮直接切换为「继续沟通」：可验证确认发送成功且不误判结果未知', async () => {
  const job = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/BTN_TRANS_01.html',
    domJobId: 'BTN_TRANS_01',
    company: '天瞳智行测试'
  });

  let buttonNowCommunicated = false;
  const harness = await createExecutorTestHarness({
    batches: [[job]],
    behavior: { suppressConfirmModal: true }
  });

  const origInspect = harness.executor.adapter.inspectActionButton;
  harness.executor.adapter.inspectActionButton = () => {
    if (buttonNowCommunicated) {
      return {
        status: 'already_communicated',
        element: null,
        text: '继续沟通',
        reason: '按钮已切换为继续沟通'
      };
    }
    const res = origInspect();
    if (res.status === 'ready' && res.element) {
      const origClick = res.element.click.bind(res.element);
      res.element.click = () => {
        origClick();
        buttonNowCommunicated = true;
      };
    }
    return res;
  };

  await harness.executor.start();
  await harness.executor.waitForIdle();

  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  const records = await harness.storage.getRecordsMap();
  assert.equal(records['job:BTN_TRANS_01']?.status, JOB_STATUS.SENT);
});

test('39. 仅填写目标岗位关键词（ai应用开发/算法工程师）时：未配置维度不白送分，绝不误发机器人开发工程师', () => {
  const onlyPosProfile = {
    ...DEFAULT_PROFILE,
    targetPositions: ['ai应用开发', '算法工程师'],
    confirmed: true,
    version: 1
  };
  const defaultRules = makeBaseRules();

  const robotJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/ROBOT_01.html',
    domJobId: 'ROBOT_01',
    title: '机器人开发工程师 巡逻巡检方向',
    company: '天津芯链科技有限公司',
    tags: ['ROS', '嵌入式', 'C++'],
    description: '负责巡逻巡检机器人的运动控制、传感器驱动开发与现场调试部署。'
  });

  const robotMentionAlgoJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/ROBOT_02.html',
    domJobId: 'ROBOT_02',
    title: '机器人开发工程师 巡逻巡检方向',
    company: '天津芯链科技有限公司',
    tags: ['ROS', '嵌入式'],
    description: '负责巡检机器人整机开发，日常配合算法工程师完成感知模块集成联调。'
  });

  const aiAppJob = makeGoodJob({
    url: 'https://www.zhipin.com/job_detail/AIAPP_01.html',
    domJobId: 'AIAPP_01',
    title: 'AI应用开发工程师',
    company: '星辰智算科技',
    tags: ['LLM', 'RAG'],
    description: '负责企业级 AI 应用开发、Agent 编排与 RAG 问答系统落地。'
  });

  // A. 默认规则（required.position 默认 true + 未配置维度不参与计分）
  assert.equal(DEFAULT_RULES.required.position, true);
  const rRobot = evaluateJob(robotJob, onlyPosProfile, defaultRules, {});
  assert.equal(rRobot.eligibleForAuto, false, '机器人开发工程师绝不允许自动发送');
  assert.equal(rRobot.status, JOB_STATUS.SKIPPED);
  assert.equal(rRobot.totalScore, 0);
  assert.equal(rRobot.dimensions.city.configured, false);
  assert.equal(rRobot.dimensions.city.rawScore, null);
  assert.equal(rRobot.dimensions.skills.configured, false);
  assert.equal(rRobot.dimensions.position.normalizedWeight, 100);

  // 即使描述中顺口提到「算法工程师」，仅描述擦边也必须拦截
  const rRobotMention = evaluateJob(robotMentionAlgoJob, onlyPosProfile, defaultRules, {});
  assert.equal(rRobotMention.eligibleForAuto, false);
  assert.equal(rRobotMention.status, JOB_STATUS.SKIPPED);
  assert.equal(rRobotMention.totalScore, 55);

  // 目标岗位正常命中应得满分且可自动发送
  const rAiApp = evaluateJob(aiAppJob, onlyPosProfile, defaultRules, {});
  assert.equal(rAiApp.eligibleForAuto, true);
  assert.equal(rAiApp.status, JOB_STATUS.READY);
  assert.equal(rAiApp.totalScore, 100);

  // B. 兼容旧存量配置（即便旧用户已保存 required.position=false 且 experienceYears=0，依然绝不误发）
  const legacyProfile = { ...onlyPosProfile, experienceYears: 0 };
  const legacyRules = makeBaseRules({ required: { position: false } });
  const rLegacyRobot = evaluateJob(robotJob, legacyProfile, legacyRules, {});
  assert.equal(rLegacyRobot.eligibleForAuto, false, '旧配置下机器人开发工程师依然必须被拦截');
  assert.ok(rLegacyRobot.totalScore < 70, `旧配置下得分应远低于 70，实际为 ${rLegacyRobot.totalScore}`);

  // C. 6 维全部未配置时严禁盲目发送
  const emptyProfile = { ...DEFAULT_PROFILE, confirmed: true };
  const rEmpty = evaluateJob(aiAppJob, emptyProfile, legacyRules, {});
  assert.equal(rEmpty.eligibleForAuto, false);
  assert.equal(rEmpty.totalScore, 0);
});

// ================== 11. 新增 8 项可配置参数专项验收测试 ==================

test('40. storage.js 新增 8 项配置参数默认值、严格钳位（含 sessionLimit 默认 150 / 1~150）与备份全对称', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());

  // A. 默认值校验
  const defRules = await storage.getRules();
  const defCfg = await storage.getExecConfig();
  assert.equal(defRules.enableBuiltinPositionAliases, true);
  assert.equal(defCfg.sessionLimit, 150);
  assert.equal(defCfg.maxEmptyScrolls, 5);
  assert.equal(defCfg.cardSwitchDelaySec, 0.8);
  assert.equal(defCfg.detailSyncTimeoutSec, 5.0);
  assert.equal(defCfg.modalConfirmTimeoutSec, 6.0);
  assert.equal(defCfg.scrollWaitTimeoutSec, 4.5);
  assert.equal(defCfg.maxConsecutiveParseFailures, 5);

  // B. sessionLimit 为 null/''/<=0/NaN 均安全回退为默认 150
  for (const blankVal of [null, undefined, '', 0, -10, 'invalid']) {
    const saved = await storage.saveExecConfig({ sessionLimit: blankVal });
    assert.equal(saved.sessionLimit, 150, `sessionLimit=${String(blankVal)} 应回退默认 150`);
  }

  // C. 上限超界钳位 + 1 位小数精度校验
  const highClamped = await storage.saveExecConfig({
    sessionLimit: 999,
    maxEmptyScrolls: 99,
    maxConsecutiveParseFailures: 50,
    cardSwitchDelaySec: 25.4,
    detailSyncTimeoutSec: 99.9,
    modalConfirmTimeoutSec: 88.8,
    scrollWaitTimeoutSec: 77.7
  });
  assert.equal(highClamped.sessionLimit, HARD_LIMITS.MAX_SESSION_LIMIT); // 150
  assert.equal(highClamped.sessionLimit, 150);
  assert.equal(highClamped.maxEmptyScrolls, HARD_LIMITS.MAX_EMPTY_SCROLLS); // 15
  assert.equal(highClamped.maxConsecutiveParseFailures, HARD_LIMITS.MAX_PARSE_FAILURES); // 15
  assert.equal(highClamped.cardSwitchDelaySec, HARD_LIMITS.MAX_CARD_SWITCH_DELAY_SEC); // 10.0
  assert.equal(highClamped.detailSyncTimeoutSec, HARD_LIMITS.MAX_DETAIL_SYNC_TIMEOUT_SEC); // 20.0
  assert.equal(highClamped.modalConfirmTimeoutSec, HARD_LIMITS.MAX_MODAL_CONFIRM_TIMEOUT_SEC); // 20.0
  assert.equal(highClamped.scrollWaitTimeoutSec, HARD_LIMITS.MAX_SCROLL_WAIT_TIMEOUT_SEC); // 15.0

  // D. 下限超界钳位
  const lowClamped = await storage.saveExecConfig({
    sessionLimit: 0.4,
    maxEmptyScrolls: 0,
    maxConsecutiveParseFailures: 1,
    cardSwitchDelaySec: 0.1,
    detailSyncTimeoutSec: 1.0,
    modalConfirmTimeoutSec: 2.0,
    scrollWaitTimeoutSec: 0.5
  });
  assert.equal(lowClamped.sessionLimit, HARD_LIMITS.MIN_SESSION_LIMIT); // 1
  assert.equal(lowClamped.maxEmptyScrolls, HARD_LIMITS.MIN_EMPTY_SCROLLS); // 1
  assert.equal(lowClamped.maxConsecutiveParseFailures, HARD_LIMITS.MIN_PARSE_FAILURES); // 2
  assert.equal(lowClamped.cardSwitchDelaySec, HARD_LIMITS.MIN_CARD_SWITCH_DELAY_SEC); // 0.5
  assert.equal(lowClamped.detailSyncTimeoutSec, HARD_LIMITS.MIN_DETAIL_SYNC_TIMEOUT_SEC); // 3.0
  assert.equal(lowClamped.modalConfirmTimeoutSec, HARD_LIMITS.MIN_MODAL_CONFIRM_TIMEOUT_SEC); // 4.0
  assert.equal(lowClamped.scrollWaitTimeoutSec, HARD_LIMITS.MIN_SCROLL_WAIT_TIMEOUT_SEC); // 2.0

  // E. 正常值保留 1 位小数 & 导出导入对称（含 enableBuiltinPositionAliases: false）
  await storage.saveRules(makeBaseRules({ enableBuiltinPositionAliases: false }));
  const customCfg = await storage.saveExecConfig({
    sessionLimit: 25,
    maxEmptyScrolls: 3,
    maxConsecutiveParseFailures: 4,
    cardSwitchDelaySec: 1.26,
    detailSyncTimeoutSec: 7.44,
    modalConfirmTimeoutSec: 8.86,
    scrollWaitTimeoutSec: 5.25
  });
  assert.equal(customCfg.sessionLimit, 25);
  assert.equal(customCfg.cardSwitchDelaySec, 1.3);
  assert.equal(customCfg.detailSyncTimeoutSec, 7.4);
  assert.equal(customCfg.modalConfirmTimeoutSec, 8.9);
  assert.equal(customCfg.scrollWaitTimeoutSec, 5.3);

  const bundle = await storage.exportAll();
  const storage2 = createStorageAdapter(createMemoryStorageArea());
  await storage2.importAll(bundle);
  const restoredRules = await storage2.getRules();
  const restoredCfg = await storage2.getExecConfig();
  assert.equal(restoredRules.enableBuiltinPositionAliases, false);
  assert.equal(restoredCfg.sessionLimit, 25);
  assert.equal(restoredCfg.maxEmptyScrolls, 3);
  assert.equal(restoredCfg.maxConsecutiveParseFailures, 4);
  assert.equal(restoredCfg.cardSwitchDelaySec, 1.3);
  assert.equal(restoredCfg.detailSyncTimeoutSec, 7.4);
  assert.equal(restoredCfg.modalConfirmTimeoutSec, 8.9);
  assert.equal(restoredCfg.scrollWaitTimeoutSec, 5.3);
});

test('41. matcher.js enableBuiltinPositionAliases=false 不扩散内置岗位别名，仅匹配手填词与自定义别名；SW 日志记录新参数', async () => {
  const profile = makeBaseProfile({
    targetPositions: ['AI算法工程师'],
    targetCities: [],
    minSalaryK: 0,
    maxSalaryK: 0,
    skills: [],
    experienceYears: null,
    education: 'unlimited'
  });

  // 「深度学习算法」位于内置 POSITION_ALIASES['AI算法工程师'] 中
  const builtinAliasJob = makeGoodJob({
    title: '深度学习算法工程师',
    description: '负责视觉与深度学习模型训练及推理部署优化，要求扎实算法能力。'
  });
  // 用户自定义别名岗位
  const customAliasJob = makeGoodJob({
    title: '端侧模型量化专家',
    description: '负责大模型端侧量化压缩与推理引擎优化，具备扎实工程经验。'
  });
  // 精确匹配岗位
  const exactJob = makeGoodJob({
    title: 'AI算法工程师',
    description: '负责企业级 AI 算法落地与工程化上线。'
  });

  // A. 默认开启内置同义词：命中内置别名 (90分, READY)
  const rulesOn = makeBaseRules({ enableBuiltinPositionAliases: true });
  const resOn = evaluateJob(builtinAliasJob, profile, rulesOn, {});
  assert.equal(resOn.dimensions.position.rawScore, 90);
  assert.equal(resOn.status, JOB_STATUS.READY);
  assert.equal(resOn.eligibleForAuto, true);

  // B. 关闭内置同义词：不再扩散内置别名 -> 未命中 (0分, SKIPPED)
  const rulesOff = makeBaseRules({
    enableBuiltinPositionAliases: false,
    customAliases: { positions: { 'AI算法工程师': ['端侧模型量化专家'] } }
  });
  const resOffBuiltin = evaluateJob(builtinAliasJob, profile, rulesOff, {});
  assert.equal(resOffBuiltin.dimensions.position.rawScore, 0);
  assert.equal(resOffBuiltin.eligibleForAuto, false);
  assert.equal(resOffBuiltin.status, JOB_STATUS.SKIPPED);

  // C. 关闭内置同义词后，用户自定义岗位别名与手填词依然正常命中
  const resOffCustom = evaluateJob(customAliasJob, profile, rulesOff, {});
  assert.equal(resOffCustom.dimensions.position.rawScore, 90);
  assert.equal(resOffCustom.eligibleForAuto, true);

  const resOffExact = evaluateJob(exactJob, profile, rulesOff, {});
  assert.equal(resOffExact.dimensions.position.rawScore, 100);
  assert.equal(resOffExact.eligibleForAuto, true);

  // D. Service Worker 持久化 enableBuiltinPositionAliases=false 并在 SAVE_EXEC_CONFIG 日志中记录单次上限与空滚上限
  const storage = createStorageAdapter(createMemoryStorageArea());
  const controller = createBackgroundController({ storage });
  const saveRulesRes = await controller.handleMessage(
    createMessage(MSG.SAVE_RULES, { enableBuiltinPositionAliases: false })
  );
  assert.equal(saveRulesRes.ok, true);
  assert.equal(saveRulesRes.data.rules.enableBuiltinPositionAliases, false);

  await controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, { sessionLimit: 18, maxEmptyScrolls: 7 })
  );
  const logs = await storage.getLogs();
  const cfgLog = logs.find((l) => l.event === 'exec_config_saved');
  assert.ok(cfgLog, '应记录 exec_config_saved 日志');
  assert.ok(cfgLog.reason.includes('18'), `日志应包含 sessionLimit: ${cfgLog.reason}`);
  assert.ok(cfgLog.reason.includes('7'), `日志应包含 maxEmptyScrolls: ${cfgLog.reason}`);
});

test('42. executor.js 命中 sessionLimit 本次执行沟通上限后自动完结并释放锁（默认 150，范围 1~150）', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SL_01.html', domJobId: 'SL_01', company: '甲智算' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SL_02.html', domJobId: 'SL_02', company: '乙智算' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SL_03.html', domJobId: 'SL_03', company: '丙智算' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SL_04.html', domJobId: 'SL_04', company: '丁智算' })
  ];

  // A. sessionLimit = 2（小于默认 150 与 dailyLimit = 300）
  const cappedHarness = await createExecutorTestHarness({
    batches: [jobs],
    execConfigOverrides: { dailyLimit: 300, sessionLimit: 2 }
  });
  const startRes = await cappedHarness.executor.start();
  assert.equal(startRes.ok, true);
  await cappedHarness.executor.waitForIdle();

  const snap = cappedHarness.executor.getSnapshot();
  assert.equal(snap.status, EXEC_STATUS.COMPLETED);
  assert.equal(cappedHarness.getCounts().greetClickCount, 2);
  assert.equal(snap.counts.sessionSent, 2);
  assert.equal(snap.counts.sessionLimit, 2);
  assert.equal(await cappedHarness.storage.getSession(), null);

  const logs = await cappedHarness.storage.getLogs();
  assert.ok(
    logs.some((l) => l.event === 'execution_completed' && l.reason.includes('本次执行沟通上限')),
    '应记录命中本次执行沟通上限的完成日志'
  );

  // B. 默认 sessionLimit = 150（传入 null 时也安全回退 150）：全部 4 个均正常发送完成
  const defaultHarness = await createExecutorTestHarness({
    batches: [jobs],
    execConfigOverrides: { dailyLimit: 300, sessionLimit: null }
  });
  await defaultHarness.executor.start();
  await defaultHarness.executor.waitForIdle();
  assert.equal(defaultHarness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  assert.equal(defaultHarness.getCounts().greetClickCount, 4);
  assert.equal(defaultHarness.executor.getSnapshot().counts.sessionLimit, 150);
});

test('43. executor.js 自定义 maxEmptyScrolls 与 maxConsecutiveParseFailures 动态生效', async () => {
  // A. 自定义 maxEmptyScrolls = 2（不传构造函数显式 maxEmptyScrolls 覆盖）
  const oneJob = makeGoodJob({ url: 'https://www.zhipin.com/job_detail/ES_01.html', domJobId: 'ES_01' });
  const scrollHarness = await createExecutorTestHarness({
    batches: [[oneJob]],
    execConfigOverrides: { maxEmptyScrolls: 2 },
    behavior: { timings: { maxEmptyScrolls: undefined } }
  });
  await scrollHarness.executor.start();
  await scrollHarness.executor.waitForIdle();

  const scrollSnap = scrollHarness.executor.getSnapshot();
  assert.equal(scrollSnap.status, EXEC_STATUS.COMPLETED);
  assert.equal(scrollSnap.scroll.maxEmptyScrolls, 2);
  assert.equal(scrollSnap.scroll.emptyScrollCount, 2, '应精确在连续 2 次空滚动后自动结束');

  // B. 自定义 maxConsecutiveParseFailures = 2（构造 3 张缺职位名/公司名的异常卡片）
  const badCards = [
    { url: 'https://www.zhipin.com/job_detail/PF_01.html', domJobId: 'PF_01', title: '', company: '' },
    { url: 'https://www.zhipin.com/job_detail/PF_02.html', domJobId: 'PF_02', title: '', company: '' },
    { url: 'https://www.zhipin.com/job_detail/PF_03.html', domJobId: 'PF_03', title: '', company: '' }
  ];
  const parseHarness = await createExecutorTestHarness({
    batches: [badCards],
    execConfigOverrides: { maxConsecutiveParseFailures: 2 }
  });
  // 允许缺标题卡片进入右侧详情合并以测试连续解析失败计数
  parseHarness.executor.adapter.verifyDetailMatchesCard = () => ({ matched: true, reason: '' });
  await parseHarness.executor.start();
  await parseHarness.executor.waitForIdle();

  const parseSnap = parseHarness.executor.getSnapshot();
  assert.equal(parseSnap.status, EXEC_STATUS.BLOCKED);
  assert.equal(parseSnap.blocker?.kind, 'parse_failures');
  assert.ok(parseSnap.blocker?.what?.includes('2'), `应在连续 2 次失败即熔断，实际：${parseSnap.blocker?.what}`);
  assert.equal(parseSnap.counts.parseFailed, 2);
});

test('44. executor.js 4 项秒级超时/延时配置动态生效，且构造函数显式 timings 优先级最高', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const controller = createBackgroundController({ storage });
  await controller.handleMessage(createMessage(MSG.SAVE_PROFILE, makeBaseProfile()));
  await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { riskAcknowledged: true, bossGreetingConfirmed: true })
  );
  await controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, {
      masterEnabled: true,
      cardSwitchDelaySec: 1.5,
      detailSyncTimeoutSec: 8.2,
      modalConfirmTimeoutSec: 9.5,
      scrollWaitTimeoutSec: 6.4,
      maxEmptyScrolls: 9,
      maxConsecutiveParseFailures: 7
    })
  );

  const dummyBridge = {
    getStateSnapshot: () => controller.handleMessage(createMessage(MSG.GET_STATE_SNAPSHOT)),
    getRecords: () => controller.handleMessage(createMessage(MSG.GET_RECORDS))
  };
  const dummyAdapter = {
    detectPage: () => ({ pageType: PAGE_TYPES.JOB_SEARCH, loggedIn: true, supported: true, canAutoExec: true }),
    detectRiskOrBlocker: () => ({ blocked: false }),
    scanJobCards: () => [],
    readRightDetail: () => null
  };

  // A. 未传显式 timings：6 项参数全部由 execConfig 动态驱动
  const execDynamic = createAutoExecutor({ adapter: dummyAdapter, bridge: dummyBridge });
  await execDynamic._refreshRemoteState();
  const effDyn = execDynamic._getEffectiveTimings();
  assert.equal(effDyn.cardSwitchDelayMs, 1500);
  assert.equal(effDyn.detailSyncTimeoutMs, 8200);
  assert.equal(effDyn.modalConfirmTimeoutMs, 9500);
  assert.equal(effDyn.scrollWaitTimeoutMs, 6400);
  assert.equal(effDyn.maxEmptyScrolls, 9);
  assert.equal(effDyn.maxParseFailures, 7);

  // B. 构造显式传入 timings：显式键优先于 execConfig，未传键仍由 execConfig 驱动
  const execOverride = createAutoExecutor({
    adapter: dummyAdapter,
    bridge: dummyBridge,
    timings: { cardSwitchDelayMs: 12, modalConfirmTimeoutMs: 55 }
  });
  await execOverride._refreshRemoteState();
  const effOvr = execOverride._getEffectiveTimings();
  assert.equal(effOvr.cardSwitchDelayMs, 12);
  assert.equal(effOvr.modalConfirmTimeoutMs, 55);
  assert.equal(effOvr.detailSyncTimeoutMs, 8200);
  assert.equal(effOvr.scrollWaitTimeoutMs, 6400);
});

// ================== 12. UI 焕新底座专项验收测试（uiTheme / BadgeOverlay / ui-kit） ==================

test('45. uiTheme 规范化、导出导入对称，以及 SW 纯主题更新绝不中断活跃会话锁且无需前置引导', async () => {
  assert.deepEqual([...UI_THEMES], ['light', 'dark', 'system']);

  const storage = createStorageAdapter(createMemoryStorageArea());
  assert.equal((await storage.getExecConfig()).uiTheme, 'light');

  // 合法值原样保留，非法值回退 'light'
  for (const valid of ['light', 'dark', 'system']) {
    const saved = await storage.saveExecConfig({ uiTheme: valid });
    assert.equal(saved.uiTheme, valid);
  }
  for (const bad of ['neon', 'DARK', '', null, undefined, 123]) {
    const saved = await storage.saveExecConfig({ uiTheme: bad });
    assert.equal(saved.uiTheme, 'light', `非法 uiTheme=${String(bad)} 应回退为 light`);
  }

  // exportAll <-> importAll 对称还原 uiTheme（同时强制关闭总开关）
  await storage.saveExecConfig({
    riskAcknowledged: true,
    bossGreetingConfirmed: true,
    masterEnabled: true,
    uiTheme: 'dark'
  });
  const bundle = await storage.exportAll();
  const storage2 = createStorageAdapter(createMemoryStorageArea());
  await storage2.importAll(bundle);
  const restoredCfg = await storage2.getExecConfig();
  assert.equal(restoredCfg.uiTheme, 'dark');
  assert.equal(restoredCfg.masterEnabled, false);

  // SW：未完成首次引导前即可切换纯主题，写入简明 ui_theme_changed 日志；重复切同主题 0 噪音日志
  const swStorage = createStorageAdapter(createMemoryStorageArea());
  const tabEvents = [];
  const runtimeEvents = [];
  const controller = createBackgroundController({
    storage: swStorage,
    broadcastToBossTabs: async (type, payload) => tabEvents.push({ type, payload }),
    broadcastRuntimeEvent: async (type, payload) => runtimeEvents.push({ type, payload })
  });

  const preOnboardTheme = await controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, { uiTheme: 'dark' })
  );
  assert.equal(preOnboardTheme.ok, true);
  assert.equal(preOnboardTheme.data.execConfig.uiTheme, 'dark');
  const logsAfter1 = await swStorage.getLogs();
  assert.equal(logsAfter1.filter((l) => l.event === 'ui_theme_changed').length, 1);
  assert.ok(
    runtimeEvents.some(
      (e) =>
        e.type === MSG.EVT_CONFIG_UPDATED &&
        e.payload?.reason === 'ui_theme_changed' &&
        e.payload?.invalidateSession === false
    )
  );

  // 重复保存相同主题不刷噪音日志
  await controller.handleMessage(createMessage(MSG.SAVE_EXEC_CONFIG, { uiTheme: 'dark' }));
  const logsAfter2 = await swStorage.getLogs();
  assert.equal(logsAfter2.filter((l) => l.event === 'ui_theme_changed').length, 1);

  // 活跃运行会话期间切换纯主题：绝不释放会话锁，且 executor 收到 EVT_CONFIG_UPDATED 绝不中断运行
  await controller.handleMessage(createMessage(MSG.SAVE_PROFILE, makeBaseProfile()));
  await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { riskAcknowledged: true, bossGreetingConfirmed: true })
  );
  await controller.handleMessage(createMessage(MSG.SAVE_EXEC_CONFIG, { masterEnabled: true }));
  controller.registerSidePanelPort({
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {}
  });
  const lockRes = await controller.handleMessage(
    createMessage(MSG.ACQUIRE_SESSION_LOCK, { sessionId: 'sess_theme_keep', tabId: 88 })
  );
  assert.equal(lockRes.ok, true);

  tabEvents.length = 0;
  const switchDuringRun = await controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, { uiTheme: 'light' })
  );
  assert.equal(switchDuringRun.ok, true);
  assert.equal(switchDuringRun.data.execConfig.uiTheme, 'light');
  const activeSessionAfter = await swStorage.getSession();
  assert.equal(activeSessionAfter?.sessionId, 'sess_theme_keep', '纯主题切换绝不能释放活跃会话锁');

  const themeEvt = tabEvents.find(
    (e) => e.type === MSG.EVT_CONFIG_UPDATED && e.payload?.reason === 'ui_theme_changed'
  );
  assert.ok(themeEvt, '应向 BOSS 标签页广播 ui_theme_changed');
  assert.equal(themeEvt.payload.invalidateSession, false);

  // 验证正在冷却/运行的 AutoExecutor 收到纯主题变更事件绝不触发熔断暂停
  const harness = await createExecutorTestHarness({
    batches: [[makeGoodJob({ url: 'https://www.zhipin.com/job_detail/THM_01.html', domJobId: 'THM_01' })]]
  });
  harness.executor.status = EXEC_STATUS.RUNNING;
  harness.executor.execConfig = { ...harness.executor.execConfig, masterEnabled: true };
  await harness.executor.handleConfigUpdated(themeEvt.payload);
  assert.equal(harness.executor.status, EXEC_STATUS.RUNNING, '纯主题更新绝不中断正在执行的会话');
});

test('46. BadgeOverlay 新版毛玻璃双段角标、无分态单段渲染、重复更新零重复节点与 clearAll 完整清理', () => {
  function makeBadgeNode(tagName) {
    const classes = new Set();
    const attrs = {};
    const node = {
      tagName: tagName.toUpperCase(),
      children: [],
      parentElement: null,
      _text: '',
      title: '',
      classList: {
        contains: (c) => classes.has(c),
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c))
      },
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(val) {
        classes.clear();
        String(val || '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      get firstChild() {
        return this.children[0] || null;
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentElement = null;
        }
        return child;
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      scrollIntoView() {},
      querySelector(sel) {
        const wantBadge = sel.includes('.bja-badge');
        if (wantBadge) {
          return this.children.find((c) => c.classList.contains('bja-badge')) || null;
        }
        return null;
      }
    };
    return node;
  }

  const rootCards = [];
  const mockDoc = {
    createElement: (tag) => makeBadgeNode(tag),
    querySelectorAll: (sel) => {
      if (!sel.includes('.bja-badge')) return [];
      const out = [];
      for (const card of rootCards) {
        for (const ch of card.children) {
          if (ch.classList.contains('bja-badge') && ch.getAttribute('data-bja-badge') === '1') {
            out.push(ch);
          }
        }
      }
      return out;
    }
  };
  const mockWin = {
    getComputedStyle: () => ({ position: 'static' })
  };

  const card1 = makeBadgeNode('div');
  const card2 = makeBadgeNode('div');
  rootCards.push(card1, card2);

  const overlay = createBadgeOverlay(mockDoc, mockWin);

  // 未开启时不渲染
  assert.equal(overlay.updateCardBadge(card1, 'ready', { score: 92 }), null);
  assert.equal(card1.children.length, 0);

  // 开启后渲染双段毛玻璃角标（92分 | 可发送）
  overlay.setEnabled(true);
  const badge1 = overlay.updateCardBadge(card1, 'ready', { score: 92.4, reason: '高匹配' });
  assert.ok(badge1);
  assert.equal(card1.classList.contains('bja-card-host'), true);
  assert.equal(badge1.classList.contains('bja-badge--ready'), true);
  assert.equal(badge1.classList.contains('bja-badge--has-score'), true);
  assert.equal(badge1.children.length, 2);
  assert.equal(badge1.children[0].className, 'bja-badge-score');
  assert.equal(badge1.children[0].textContent, '92分');
  assert.equal(badge1.children[1].className, 'bja-badge-state');
  assert.equal(badge1.children[1].textContent, '可发送');
  assert.equal(badge1.textContent, '92分可发送');
  assert.equal(badge1.title, '高匹配');

  // 重复刷新同一张卡片：复用原角标、清理旧子节点，绝不产生重复节点
  const badge1Updated = overlay.updateCardBadge(card1, 'sent', { score: 90 });
  assert.equal(badge1Updated, badge1);
  assert.equal(card1.children.length, 1);
  assert.equal(badge1Updated.children.length, 2);
  assert.equal(badge1Updated.children[0].textContent, '90分');
  assert.equal(badge1Updated.children[1].textContent, '已发送');
  assert.equal(badge1Updated.classList.contains('bja-badge--sent'), true);

  // 无分态（score=null / '' / parse_failed）仅渲染单段 .bja-badge-state，不误显示 0分
  const badgeNoScore = overlay.updateCardBadge(card2, 'replied', { score: null });
  assert.equal(badgeNoScore.classList.contains('bja-badge--no-score'), true);
  assert.equal(badgeNoScore.children.length, 1);
  assert.equal(badgeNoScore.children[0].className, 'bja-badge-state');
  assert.equal(badgeNoScore.children[0].textContent, '已回复');

  const badgeParseFailed = overlay.updateCardBadge(card2, 'parse_failed', { score: 0 });
  assert.equal(badgeParseFailed.classList.contains('bja-badge--no-score'), true);
  assert.equal(badgeParseFailed.children.length, 1);
  assert.equal(badgeParseFailed.children[0].textContent, '解析失败');

  // 高亮卡片 + clearAll 完整清理角标、宿主类与高亮脉冲
  overlay.highlightCard(card1);
  assert.equal(card1.classList.contains('bja-highlight-pulse'), true);
  overlay.clearAll();
  assert.equal(card1.children.length, 0);
  assert.equal(card2.children.length, 0);
  assert.equal(card1.classList.contains('bja-card-host'), false);
  assert.equal(card2.classList.contains('bja-card-host'), false);
  assert.equal(card1.classList.contains('bja-highlight-pulse'), false);
  overlay.destroy();
});

test('47. ui-kit.js 纯逻辑函数（THEME_STORAGE_KEY / resolveEffectiveTheme / getNextTheme / applyTheme）', () => {
  assert.equal(THEME_STORAGE_KEY, 'bja_ui_theme');

  // 无浏览器 window/document/localStorage 环境下依然安全无异常
  assert.equal(resolveEffectiveTheme('light'), 'light');
  assert.equal(resolveEffectiveTheme('dark'), 'dark');
  assert.equal(resolveEffectiveTheme('invalid-value'), 'light');
  assert.equal(resolveEffectiveTheme(undefined), 'light');
  assert.equal(getNextTheme('light'), 'dark');
  assert.equal(getNextTheme('dark'), 'light');
  assert.equal(applyTheme('dark'), 'dark');
  assert.equal(applyTheme('bogus'), 'light');

  // 模拟 prefers-color-scheme: dark 切换验证 'system' 解析与 getNextTheme 反向切换
  const origWindow = globalThis.window;
  try {
    globalThis.window = {
      matchMedia: (q) => ({ matches: q.includes('dark') })
    };
    assert.equal(resolveEffectiveTheme('system'), 'dark');
    assert.equal(getNextTheme('system'), 'light');

    globalThis.window = {
      matchMedia: () => ({ matches: false })
    };
    assert.equal(resolveEffectiveTheme('system'), 'light');
    assert.equal(getNextTheme('system'), 'dark');
  } finally {
    if (origWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = origWindow;
    }
  }
});

// ================== 13. 首次两步强门禁与内嵌免责声明专项验收测试 ==================

test('48. storage.normalizeOnboarding 与 exportAll <-> importAll 对称还原（含强顺序约束与老字段兼容）', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());

  // 默认态 6 字段齐全
  const initOb = await storage.getOnboarding();
  assert.deepEqual(initOb, {
    completed: false,
    completedAt: null,
    disclaimerAccepted: false,
    disclaimerAcceptedAt: null,
    guideViewed: false,
    guideViewedAt: null
  });

  // 未同意免责声明时，guideViewed 强制归 false（防脏数据绕过）
  const clamped = storage.normalizeOnboarding({
    completed: true,
    completedAt: 1000,
    disclaimerAccepted: false,
    guideViewed: true,
    guideViewedAt: 2000
  });
  assert.equal(clamped.completed, true);
  assert.equal(clamped.completedAt, 1000);
  assert.equal(clamped.disclaimerAccepted, false);
  assert.equal(clamped.disclaimerAcceptedAt, null);
  assert.equal(clamped.guideViewed, false);
  assert.equal(clamped.guideViewedAt, null);

  // 正常两步完成后 exportAll <-> importAll 完整对称
  await storage.saveOnboarding({
    completed: true,
    completedAt: 1700000001000,
    disclaimerAccepted: true,
    disclaimerAcceptedAt: 1700000002000,
    guideViewed: true,
    guideViewedAt: 1700000003000
  });
  const bundle = await storage.exportAll();
  const storage2 = createStorageAdapter(createMemoryStorageArea());
  await storage2.importAll(bundle);
  assert.deepEqual(await storage2.getOnboarding(), {
    completed: true,
    completedAt: 1700000001000,
    disclaimerAccepted: true,
    disclaimerAcceptedAt: 1700000002000,
    guideViewed: true,
    guideViewedAt: 1700000003000
  });

  // 导入被篡改的备份（未同意免责声明却标记 guideViewed: true）仍必须强制归 false
  const tampered = structuredClone(bundle);
  tampered.data.onboarding = {
    completed: false,
    disclaimerAccepted: false,
    guideViewed: true,
    guideViewedAt: 1700000009000
  };
  await storage2.importAll(tampered);
  const afterTamper = await storage2.getOnboarding();
  assert.equal(afterTamper.disclaimerAccepted, false);
  assert.equal(afterTamper.guideViewed, false);
  assert.equal(afterTamper.guideViewedAt, null);
});

test('49. service-worker MSG.UPDATE_ONBOARDING 后端强顺序门禁、日志审计与不中断活跃会话锁', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const broadcasts = [];
  let now = 1700001000000;

  const controller = createBackgroundController({
    storage,
    broadcastRuntimeEvent: async (type, payload) => broadcasts.push({ type, payload }),
    nowFn: () => now
  });

  // 1. 绕过免责声明直接提交 guideViewed: true 必须被后端拒绝
  const bypassRes = await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { guideViewed: true })
  );
  assert.equal(bypassRes.ok, false);
  assert.ok(bypassRes.error.includes('免责声明'));
  assert.equal((await storage.getOnboarding()).guideViewed, false);

  // 2. 先准备一个活跃运行会话锁，验证纯免责声明/使用说明更新绝不释放锁也不破坏 execConfig
  await controller.handleMessage(createMessage(MSG.SAVE_PROFILE, makeBaseProfile()));
  await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { riskAcknowledged: true, bossGreetingConfirmed: true })
  );
  await controller.handleMessage(createMessage(MSG.SAVE_EXEC_CONFIG, { masterEnabled: true, dailyLimit: 120 }));
  controller.registerSidePanelPort({
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {}
  });
  const lockRes = await controller.handleMessage(
    createMessage(MSG.ACQUIRE_SESSION_LOCK, { sessionId: 'sess_keep_gate', tabId: 77 })
  );
  assert.equal(lockRes.ok, true);

  // 3. Step 1: 同意免责声明 -> 落盘、写 onboarding_disclaimer_accepted、保持会话锁
  broadcasts.length = 0;
  now += 5000;
  const step1 = await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { disclaimerAccepted: true })
  );
  assert.equal(step1.ok, true);
  assert.equal(step1.data.onboarding.disclaimerAccepted, true);
  assert.equal(step1.data.onboarding.disclaimerAcceptedAt, now);
  assert.equal(step1.data.onboarding.guideViewed, false);
  assert.equal(step1.data.onboarding.completed, true, '原有 completed 字段不得被覆盖破坏');
  assert.equal((await storage.getSession())?.sessionId, 'sess_keep_gate');
  assert.equal((await storage.getExecConfig()).dailyLimit, 120);
  assert.ok(
    broadcasts.some(
      (b) =>
        b.type === MSG.EVT_CONFIG_UPDATED &&
        b.payload?.reason === 'onboarding_updated' &&
        b.payload?.invalidateSession === false
    )
  );

  // 4. Step 2: 确认看完使用说明 -> 落盘、写 onboarding_guide_completed、保留原 disclaimerAcceptedAt 与会话锁
  const t1 = now;
  now += 8000;
  const step2 = await controller.handleMessage(
    createMessage(MSG.UPDATE_ONBOARDING, { guideViewed: true })
  );
  assert.equal(step2.ok, true);
  assert.equal(step2.data.onboarding.disclaimerAccepted, true);
  assert.equal(step2.data.onboarding.disclaimerAcceptedAt, t1);
  assert.equal(step2.data.onboarding.guideViewed, true);
  assert.equal(step2.data.onboarding.guideViewedAt, now);
  assert.equal((await storage.getSession())?.sessionId, 'sess_keep_gate');

  const logs = await storage.getLogs();
  assert.ok(logs.some((l) => l.event === 'onboarding_disclaimer_accepted'));
  assert.ok(logs.some((l) => l.event === 'onboarding_guide_completed'));
});

test('50. ui-kit.js 免责声明常量、幂等内嵌渲染与 createFirstRunGate 防绕过全状态机', async () => {
  // A. 静态文案与纯函数校验
  assert.equal(DISCLAIMER_ITEMS.length, 4);
  for (const item of DISCLAIMER_ITEMS) {
    assert.ok(item.title && item.text);
  }
  assert.equal(GUIDE_ENTRY_TIPS.length, 3);
  assert.deepEqual(
    GUIDE_ENTRY_TIPS.map((t) => t.surface).sort(),
    ['options', 'popup', 'sidepanel']
  );

  assert.equal(isFirstRunGatePassed(null), false);
  assert.equal(isFirstRunGatePassed({ disclaimerAccepted: true, guideViewed: false }), false);
  assert.equal(isFirstRunGatePassed({ disclaimerAccepted: false, guideViewed: true }), false);
  assert.equal(isFirstRunGatePassed({ disclaimerAccepted: true, guideViewed: true }), true);

  // B. 构造支持事件派发（含捕获阶段）与滚动属性的轻量 Mock DOM 测全状态机
  function createGateElement(tagName, { id = '', className = '' } = {}) {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const attrs = {};
    const listeners = new Map(); // key: `${type}:${capture}` -> fn[]
    const el = {
      tagName: tagName.toUpperCase(),
      id,
      type: '',
      hidden: false,
      disabled: false,
      checked: false,
      scrollTop: 0,
      clientHeight: 200,
      scrollHeight: 200,
      children: [],
      parentNode: null,
      parentElement: null,
      _text: '',
      classList: {
        contains: (c) => classes.has(c),
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        }
      },
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        String(v || '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      appendChild(child) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        newNode.parentNode = this;
        newNode.parentElement = this;
        const idx = this.children.indexOf(refNode);
        if (idx >= 0) this.children.splice(idx, 0, newNode);
        else this.children.push(newNode);
        return newNode;
      },
      replaceChild(newNode, oldNode) {
        const idx = this.children.indexOf(oldNode);
        if (idx >= 0) {
          oldNode.parentNode = null;
          oldNode.parentElement = null;
          newNode.parentNode = this;
          newNode.parentElement = this;
          this.children[idx] = newNode;
        }
        return oldNode;
      },
      remove() {
        if (this.parentNode) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
          this.parentElement = null;
        }
      },
      scrollTo(opts) {
        if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
      },
      addEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        const key = `${type}:${capture}`;
        if (!listeners.has(key)) listeners.set(key, []);
        listeners.get(key).push(fn);
      },
      removeEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        const key = `${type}:${capture}`;
        const list = listeners.get(key);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(type, extra = {}, capture = false) {
        const event = {
          type,
          target: this,
          defaultPrevented: false,
          propagationStopped: false,
          immediateStopped: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          stopImmediatePropagation() {
            this.propagationStopped = true;
            this.immediateStopped = true;
          },
          ...extra
        };
        const list = [...(listeners.get(`${type}:${capture}`) || [])];
        for (const fn of list) {
          fn(event);
          if (event.immediateStopped) break;
        }
        return event;
      },
      matchesToken(sel) {
        return sel.split(',').some((raw) => {
          const s = raw.trim();
          if (s.startsWith('#')) return this.id === s.slice(1);
          if (s.startsWith('.')) return this.classList.contains(s.slice(1));
          if (s.startsWith('[') && s.endsWith(']')) return this.getAttribute(s.slice(1, -1)) !== null;
          return this.tagName === s.toUpperCase();
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matchesToken(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const visit = (node) => {
          for (const ch of node.children) {
            if (ch.matchesToken(sel)) out.push(ch);
            visit(ch);
          }
        };
        visit(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      }
    };
    return el;
  }

  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const winListeners = new Map();
  const mockBody = createGateElement('body');
  const mockDoc = {
    body: mockBody,
    createElement: (tag) => createGateElement(tag)
  };
  const mockWin = {
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture}`;
      if (!winListeners.has(key)) winListeners.set(key, []);
      winListeners.get(key).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture}`;
      const list = winListeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, extra = {}, capture = true) {
      const event = {
        type,
        defaultPrevented: false,
        propagationStopped: false,
        immediateStopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
        stopImmediatePropagation() {
          this.propagationStopped = true;
          this.immediateStopped = true;
        },
        ...extra
      };
      const list = [...(winListeners.get(`${type}:${capture}`) || [])];
      for (const fn of list) {
        fn(event);
        if (event.immediateStopped) break;
      }
      return event;
    }
  };

  try {
    globalThis.document = mockDoc;
    globalThis.window = mockWin;

    // 1. 幂等内嵌免责声明测试
    const slot = createGateElement('div', { id: 'slot' });
    const guideModal = createGateElement('div', { id: 'guide-modal' });
    guideModal.hidden = true;
    const guideCard = createGateElement('div', { className: 'guide-card' });
    const closeBtn = createGateElement('button', { id: 'btn-close-guide' });
    const guideBody = createGateElement('div', { id: 'guide-body' });
    guideBody.clientHeight = 200;
    guideBody.scrollHeight = 800; // 模拟需要下滑的长内容
    guideBody.appendChild(slot);
    const guideFoot = createGateElement('div', { id: 'guide-foot' });
    guideCard.appendChild(closeBtn);
    guideCard.appendChild(guideBody);
    guideCard.appendChild(guideFoot);
    guideModal.appendChild(guideCard);
    const triggerBtn = createGateElement('button', { id: 'btn-open-guide' });
    mockBody.appendChild(triggerBtn);
    mockBody.appendChild(guideModal);

    renderEmbeddedDisclaimer(slot);
    renderEmbeddedDisclaimer(slot); // 二次调用必须幂等替换而非重复叠加
    assert.equal(guideBody.querySelectorAll('.guide-disclaimer-box').length, 1);
    assert.equal(guideBody.querySelectorAll('.disclaimer-item').length, 4);

    let acceptCalls = 0;
    let completeCalls = 0;
    const gate = createFirstRunGate({
      container: mockBody,
      guideModal,
      guideBody,
      guideModalFoot: guideFoot,
      guideTriggerBtn: triggerBtn,
      currentSurface: 'sidepanel',
      onAcceptDisclaimer: async () => {
        acceptCalls += 1;
        return { ok: true };
      },
      onCompleteGuide: async () => {
        completeCalls += 1;
        return { ok: true };
      }
    });

    // 仍保持仅 1 份内嵌免责声明（绝不重复挂载）
    assert.equal(guideBody.querySelectorAll('.guide-disclaimer-box').length, 1);

    // 2. Step 1：未同意免责声明 -> 展示独立首次视图、未勾选按钮禁用、Esc 拦截
    gate.sync({ disclaimerAccepted: false, guideViewed: false });
    const backdrop = mockBody.querySelector('.first-run-backdrop');
    assert.equal(backdrop.hidden, false);
    assert.equal(gate.isPassed(), false);
    assert.equal(mockBody.classList.contains('bja-first-run-active'), true, 'Step 1 应启用独立首次视图隐藏正式主界面');

    const agreeCheckbox = backdrop.querySelector('input');
    const acceptBtn = backdrop.querySelectorAll('button')[0];
    assert.equal(acceptBtn.disabled, true);

    const escStep1 = mockWin.dispatch('keydown', { key: 'Escape' }, true);
    assert.equal(escStep1.defaultPrevented, true, 'Step 1 必须拦截 Escape 绕过');

    // 3. 勾选同意并点击 -> 自动进入 Step 2 强制必读使用说明模式
    agreeCheckbox.checked = true;
    agreeCheckbox.dispatch('change');
    assert.equal(acceptBtn.disabled, false);

    acceptBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(acceptCalls, 1);
    assert.equal(backdrop.hidden, true);
    assert.equal(guideModal.hidden, false);
    assert.equal(gate.isMandatoryGuideOpen(), true);
    assert.equal(guideModal.classList.contains('is-mandatory-guide'), true);
    assert.equal(mockBody.classList.contains('bja-first-run-active'), true, 'Step 2 强制使用说明阶段仍应保持独立首次视图');
    assert.equal(triggerBtn.classList.contains('is-guide-spotlight'), true);

    // 4. 强制必读模式下：closeGuide / Esc / 遮罩点击 / × 关闭按钮全部被拦截
    assert.equal(gate.closeGuide(), false);
    assert.equal(guideModal.hidden, false);
    assert.equal(mockWin.dispatch('keydown', { key: 'Escape' }, true).defaultPrevented, true);
    assert.equal(guideModal.dispatch('click', { target: guideModal }, true).defaultPrevented, true);
    assert.equal(guideModal.dispatch('click', { target: closeBtn }, true).defaultPrevented, true);

    // 5. 未滑到底部时：确认按钮处于禁用态且提示先下滑，点击绝不自动滚到底部也绝不提前解锁
    const confirmBar = guideFoot.querySelector('.first-run-guide-confirm-bar');
    const confirmBtn = confirmBar.querySelector('button');
    assert.equal(confirmBtn.disabled, true, '未滑到底部前确认按钮必须禁用，防止误点或连点自动滚到底部');
    assert.ok(confirmBtn.textContent.includes('请先下滑'));
    assert.equal(guideBody.scrollTop, 0, '刚进入使用说明必须停留在顶部');
    confirmBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(guideBody.scrollTop, 0, '未滑到底部时点击按钮绝不得自动滚到最下面');
    assert.equal(completeCalls, 0);

    // 滑到底部 -> 按钮解锁并切为「我已看完使用说明，开始正式使用」
    guideBody.scrollTop = 600;
    guideBody.dispatch('scroll');
    assert.equal(confirmBtn.disabled, false);
    assert.equal(confirmBtn.textContent, '我已看完使用说明，开始正式使用');

    // 点击确认 -> 调 onCompleteGuide、解锁门禁、关闭弹窗并移除聚光高亮
    confirmBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(completeCalls, 1);
    assert.equal(gate.isPassed(), true);
    assert.equal(gate.isMandatoryGuideOpen(), false);
    assert.equal(guideModal.hidden, true);
    assert.equal(backdrop.hidden, true);
    assert.equal(mockBody.classList.contains('bja-first-run-active'), false, '完成两步确认后必须退出独立首次视图并展现正式窗口');
    assert.equal(triggerBtn.classList.contains('is-guide-spotlight'), false);

    // 6. 解锁后再次打开使用说明：自由模式可随时关闭
    gate.openGuide();
    assert.equal(guideModal.hidden, false);
    assert.equal(gate.isMandatoryGuideOpen(), false);
    assert.equal(gate.closeGuide(), true);
    assert.equal(guideModal.hidden, true);

    gate.destroy();
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  }
});

test('51. 五维匹配与加密薪资兼容：私用区薪资不扣完整度、乱码自动清洗、旧版含薪资备份平滑导入', async () => {
  const obfuscatedSalary = '\uE038-\uE032\uE033K';
  assert.equal(isObfuscatedSalaryText(obfuscatedSalary), true);
  assert.equal(isObfuscatedSalaryText('20-35K'), false);
  assert.equal(sanitizeDisplaySalary(obfuscatedSalary), '');
  assert.equal(sanitizeDisplaySalary('20-35K·15薪'), '20-35K·15薪');

  // 即使页面薪资为 BOSS 自定义字体私用区字符，5 维完整度仍应为 100% 且不含 salary 维度
  const evalRes = evaluateJob(
    makeGoodJob({ salaryRaw: obfuscatedSalary }),
    makeBaseProfile(),
    makeBaseRules(),
    {}
  );
  assert.equal(evalRes.completeness, 100);
  assert.equal(evalRes.totalScore, 100);
  assert.equal(evalRes.status, JOB_STATUS.READY);
  assert.equal('salary' in evalRes.dimensions, false);
  assert.equal(evalRes.missingFields.includes('salary'), false);

  // 组合指纹忽略私用区加密字符：字体码点变化不导致指纹漂移
  const fp1 = buildJobIdentity({
    title: 'AI算法工程师',
    company: '星辰科技',
    cityRaw: '昆明',
    salaryRaw: '\uE038-\uE032\uE033K'
  }).fingerprint;
  const fp2 = buildJobIdentity({
    title: 'AI算法工程师',
    company: '星辰科技',
    cityRaw: '昆明',
    salaryRaw: '\uE035-\uE036K'
  }).fingerprint;
  assert.equal(fp1, fp2);

  // 旧版 6 维备份（含 minSalaryK / maxSalaryK / weights.salary / required.salary / minSalaryFloorK）导入平滑兼容并剥离
  const storage = createStorageAdapter(createMemoryStorageArea());
  await storage.importAll({
    schema: 'boss-job-assistant-backup',
    version: '1.1.0',
    data: {
      profile: {
        targetPositions: ['算法工程师'],
        minSalaryK: 20,
        maxSalaryK: 40,
        confirmed: true
      },
      rules: {
        weights: { position: 20, city: 10, salary: 15, skills: 30, experience: 15, education: 10 },
        required: { position: true, city: false, salary: true, experience: false, education: false },
        exclude: { workModes: ['兼职'], minSalaryFloorK: 15 }
      },
      records: {},
      logs: []
    }
  });
  const importedProfile = await storage.getProfile();
  const importedRules = await storage.getRules();
  assert.equal('minSalaryK' in importedProfile, false);
  assert.equal('maxSalaryK' in importedProfile, false);
  assert.equal('salary' in importedRules.weights, false);
  assert.equal('salary' in importedRules.required, false);
  assert.equal('minSalaryFloorK' in importedRules.exclude, false);
  assert.deepEqual(Object.keys(importedRules.weights), [
    'position',
    'city',
    'skills',
    'experience',
    'education'
  ]);
});

test('52. verifyDetailMatchesCard 猎头匿名公司名放行与普通不同公司严防串岗', () => {
  // 真实日志场景：左侧匿名客户代称 vs 右侧代理猎头机构名，职位标题与 ID 一致 -> 放行
  const headhunterCard = {
    jobId: 'HH_001',
    title: 'AI算法工程师',
    company: '北京某大型人力资源服务公司',
    salaryRaw: '\uE032\uE035-\uE033\uE035K'
  };
  const headhunterPass = verifyDetailMatchesCard(headhunterCard, {
    jobId: 'HH_001',
    title: 'AI算法工程师',
    company: '锐仕方达昆明分公司',
    salaryRaw: '\uE032\uE035-\uE033\uE035K'
  });
  assert.equal(headhunterPass.matched, true);

  // 无显式 jobId 但职位名称完全一致且一侧为匿名公司名 -> 放行
  const headhunterByTitle = verifyDetailMatchesCard(
    { jobId: '', title: '算法工程师', company: '某知名互联网科技公司', salaryRaw: '20-35K' },
    { jobId: '', title: '算法工程师', company: '科锐国际', salaryRaw: '20-35K' }
  );
  assert.equal(headhunterByTitle.matched, true);

  // 匿名公司名但标题不一致 -> 依然严格拦截串岗
  const headhunterTitleMismatch = verifyDetailMatchesCard(headhunterCard, {
    jobId: '',
    title: 'Java后端工程师',
    company: '锐仕方达昆明分公司',
    salaryRaw: '\uE032\uE035-\uE033\uE035K'
  });
  assert.equal(headhunterTitleMismatch.matched, false);

  // 匿名公司名但 jobId 不一致 -> 依然严格拦截串岗
  const headhunterIdMismatch = verifyDetailMatchesCard(headhunterCard, {
    jobId: 'HH_999',
    title: 'AI算法工程师',
    company: '锐仕方达昆明分公司',
    salaryRaw: '\uE032\uE035-\uE033\uE035K'
  });
  assert.equal(headhunterIdMismatch.matched, false);

  // 普通明确不同的两家公司（非匿名）即使标题完全一致 -> 依然严格拦截串岗
  const normalMismatch = verifyDetailMatchesCard(
    { jobId: '', title: 'AI算法工程师', company: '腾讯科技', salaryRaw: '25-40K' },
    { jobId: '', title: 'AI算法工程师', company: '阿里巴巴', salaryRaw: '25-40K' }
  );
  assert.equal(normalMismatch.matched, false);
});

test('53. scrollJobListDown 翻页一次直推到底部触发懒加载（避免未触底白等空滚）', () => {
  let lastCardRevealed = false;
  const lastCard = new MiniElement('li', { classes: ['job-card-box'], text: 'last' });
  lastCard.scrollIntoView = () => {
    lastCardRevealed = true;
  };
  const listContainer = new MiniElement('div', {
    classes: ['rec-job-list'],
    children: [
      new MiniElement('li', { classes: ['job-card-box'], text: 'card-1' }),
      lastCard
    ]
  });
  listContainer.style.overflowY = 'auto';
  listContainer.scrollTop = 0;
  listContainer.clientHeight = 600;
  listContainer.scrollHeight = 2400; // 距底部 1800px（远大于 0.85 * 600 = 510px）

  const { doc, win } = createMiniDocument({ bodyChildren: [listContainer] });
  const res = scrollJobListDown(doc, win);
  assert.equal(res.scrolled, true);
  assert.equal(res.afterTop, 1800, '应一次直推至容器最大可滚底部 1800px，而非停在 510px');
  assert.equal(lastCardRevealed, true, '应曝光最后一张卡片触发懒加载哨兵');
});

test('54. readRightDetail 剥离 JD 内嵌 <style> 代码 & UPSERT_RECORD 精简白名单防脏数据落盘', async () => {
  const styleNode = new MiniElement('style', {
    text: '.bphfcpYmxpc{display:inline-block;font-size:0!important;}'
  });
  const descEl = new MiniElement('div', {
    classes: ['job-sec-text'],
    text: '岗位职责：负责大模型算法研发与线上推理优化，熟悉 Python 与 PyTorch。',
    children: [styleNode]
  });
  const detailPanel = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('span', { classes: ['job-name'], text: 'AI算法工程师' }),
      new MiniElement('span', { classes: ['job-salary'], text: '\uE038-\uE032\uE033K' }),
      new MiniElement('span', { classes: ['company-name'], text: '星辰科技' }),
      new MiniElement('span', { classes: ['job-address-desc'], text: '昆明' }),
      descEl,
      new MiniElement('a', { classes: ['op-btn-chat'], text: '立即沟通' })
    ]
  });
  const { doc, win } = createMiniDocument({ bodyChildren: [detailPanel] });
  const detail = readRightDetail(doc, win);

  assert.ok(detail);
  assert.ok(detail.description.includes('岗位职责'));
  assert.equal(
    detail.description.includes('bphfcpYmxpc'),
    false,
    'JD 描述必须剥离内嵌 <style> 反爬样式文本'
  );

  // SW UPSERT_RECORD 写入含脏字段（element/description/tags/私用区薪资）时自动白名单精简
  const storage = createStorageAdapter(createMemoryStorageArea());
  const sw = createBackgroundController({ storage });
  const upsertRes = await sw.handleMessage(
    createMessage(MSG.UPSERT_RECORD, {
      record: {
        jobKey: 'job:CLEAN_TEST_01',
        title: '控制与导航算法工程师',
        company: '具身智航科技',
        city: '',
        cityRaw: '昆明西山区',
        salaryRaw: '\uE032\uE033-\uE033\uE031K',
        element: { fakeDom: true },
        description: '.css-noise{} 很长的 JD 正文',
        tags: ['1-3年', '本科'],
        cardIndex: 7,
        status: JOB_STATUS.EXTERNAL_PROCESSED,
        reason: '页面已显示继续沟通'
      }
    })
  );
  assert.equal(upsertRes.ok, true);
  const saved = (await storage.getRecordsMap())['job:CLEAN_TEST_01'];
  assert.equal(saved.city, '昆明西山区', 'city 为空时应回填 cityRaw');
  assert.equal(saved.salaryRaw, '', '私用区加密薪资应清洗为空字符串');
  assert.equal('element' in saved, false, '绝不允许将 DOM element 残渣写入台账');
  assert.equal('description' in saved, false, '绝不允许将大段 JD 描述写入台账');
  assert.equal('tags' in saved, false, '绝不允许将原始 tags 数组写入台账');
  assert.equal('cardIndex' in saved, false, '绝不允许将 cardIndex 写入台账');
});

// ================== 14. 真实日志缺陷修复专项回归测试（#55 ~ #59） ==================

test('55. 自定义别名容错解析（parseAliasText）与旧脏数据自愈（repairAliasMap / storage.importAll）', async () => {
  // A. 真实日志 3 组同行误粘案例
  const posMap = parseAliasText(
    '大模型应用=Agent开发,智能体开发,后端开发工程师=Python后端,大模型后端'
  );
  assert.deepEqual(posMap, {
    大模型应用: ['Agent开发', '智能体开发'],
    后端开发工程师: ['Python后端', '大模型后端']
  });

  const skillMap = parseAliasText(
    '大模型=LLM,GPT,Agent=智能体,Multi-Agent,RAG=检索增强生成,知识库,AI应用=Copilot,Workflow,MCP'
  );
  assert.deepEqual(skillMap, {
    大模型: ['LLM', 'GPT'],
    Agent: ['智能体', 'Multi-Agent'],
    RAG: ['检索增强生成', '知识库'],
    AI应用: ['Copilot', 'Workflow', 'MCP']
  });

  const cityMap = parseAliasText('广州=广佛,大湾区,上海=魔都,深圳=鹏城');
  assert.deepEqual(cityMap, {
    广州: ['广佛', '大湾区'],
    上海: ['魔都'],
    深圳: ['鹏城']
  });

  // B. 分号 ; / ； 与标准多行写法混合容错
  const semiMap = parseAliasText(
    'AI算法工程师=大模型算法,LLM算法;测试开发=QA开发，自动化测试；\n前端开发:Web前端、H5开发'
  );
  assert.deepEqual(semiMap, {
    AI算法工程师: ['大模型算法', 'LLM算法'],
    测试开发: ['QA开发', '自动化测试'],
    前端开发: ['Web前端', 'H5开发']
  });

  // C. repairAliasMap 修复历史坏数据 & storage.importAll 自动自愈并驱动 evaluateJob 命中
  const dirtySkills = {
    大模型: ['LLM', 'GPT', 'Agent=智能体', 'Multi-Agent', 'RAG=检索增强生成', '知识库']
  };
  const repaired = repairAliasMap(dirtySkills);
  assert.deepEqual(repaired, {
    大模型: ['LLM', 'GPT'],
    Agent: ['智能体', 'Multi-Agent'],
    RAG: ['检索增强生成', '知识库']
  });

  const storage = createStorageAdapter(createMemoryStorageArea());
  await storage.importAll({
    schema: 'boss-job-assistant-backup',
    version: APP_VERSION,
    data: {
      rules: {
        customAliases: {
          positions: {
            大模型应用: ['Agent开发', '智能体开发', '后端开发工程师=Python后端', '大模型后端']
          },
          skills: dirtySkills,
          cities: { 广州: ['广佛', '大湾区', '上海=魔都', '深圳=鹏城'] }
        }
      },
      records: {},
      logs: []
    }
  });
  const healedRules = await storage.getRules();
  assert.deepEqual(healedRules.customAliases.positions['后端开发工程师'], ['Python后端', '大模型后端']);
  assert.deepEqual(healedRules.customAliases.skills.Agent, ['智能体', 'Multi-Agent']);
  assert.deepEqual(healedRules.customAliases.skills.RAG, ['检索增强生成', '知识库']);
  assert.deepEqual(healedRules.customAliases.cities['深圳'], ['鹏城']);

  // 自愈后的别名在 evaluateJob 中准确命中 Agent -> 智能体 与 RAG -> 检索增强生成
  const profile = makeBaseProfile({
    targetPositions: ['大模型应用'],
    targetCities: [],
    skills: ['Agent', 'RAG'],
    experienceYears: null,
    education: 'unlimited'
  });
  const targetJob = makeGoodJob({
    title: '智能体开发工程师',
    tags: ['智能体', '检索增强生成'],
    description: '负责企业级智能体编排与检索增强生成系统落地研发。'
  });
  const evalRes = evaluateJob(targetJob, profile, healedRules, {});
  assert.equal(evalRes.status, JOB_STATUS.READY);
  assert.equal(evalRes.eligibleForAuto, true);
  assert.equal(evalRes.dimensions.skills.rawScore, 100);
  assert.ok(evalRes.dimensions.skills.matched.includes('Agent'));
  assert.ok(evalRes.dimensions.skills.matched.includes('RAG'));
});

test('56. downloadJsonFile 常规体积改用 data: URL 防止文件名变 UUID，超大与失败安全降级', async () => {
  const sampleDate = new Date(2026, 11, 24, 17, 45, 30);
  const payload = { logs: [{ event: 'start_rejected', reason: '测试中文编码与文件名防UUID' }] };
  const calls = [];
  const fakeDownloads = {
    async download(opts) {
      calls.push(opts);
      return 202;
    }
  };

  // A. 常规 JSON (<= 1.5MB)：使用 data:application/json;charset=utf-8, 且内容 100% 可无损解码
  const res = await downloadJsonFile({
    data: payload,
    subfolder: 'boss-job-assistant-logs',
    filenamePrefix: 'boss-job-assistant-logs',
    now: sampleDate,
    downloadsApi: fakeDownloads
  });
  assert.equal(res.usedDownloadsApi, true);
  assert.equal(
    res.filename,
    'boss-job-assistant-logs/boss-job-assistant-logs-2026-12-24_17-45-30.json'
  );
  assert.equal(calls.length, 1);
  assert.ok(
    calls[0].url.startsWith('data:application/json;charset=utf-8,'),
    `常规体积应使用 data: URL 防止被改成 UUID，实际：${calls[0].url.slice(0, 40)}`
  );
  assert.equal(calls[0].url.startsWith('blob:'), false);
  const decoded = JSON.parse(
    decodeURIComponent(calls[0].url.slice('data:application/json;charset=utf-8,'.length))
  );
  assert.deepEqual(decoded, payload);

  // B. 超大 JSON (> 1.5MB)：自动切回 blob: URL
  const hugeCalls = [];
  const hugeRes = await downloadJsonFile({
    data: { huge: 'A'.repeat(1_600_000) },
    subfolder: 'boss-job-assistant-logs',
    filenamePrefix: 'boss-job-assistant-backup',
    now: sampleDate,
    downloadsApi: {
      async download(opts) {
        hugeCalls.push(opts);
        return 203;
      }
    }
  });
  assert.equal(hugeRes.usedDownloadsApi, true);
  assert.ok(hugeCalls[0].url.startsWith('blob:'), '超大体积应安全回退 blob: URL');

  // C. downloadsApi 抛错时安全降级为 <a download>
  const origDoc = globalThis.document;
  let clickedDownloadName = '';
  try {
    globalThis.document = {
      body: { appendChild() {} },
      createElement() {
        return {
          href: '',
          download: '',
          click() {
            clickedDownloadName = this.download;
          },
          remove() {}
        };
      }
    };
    const fbRes = await downloadJsonFile({
      data: payload,
      filenamePrefix: 'boss-job-assistant-logs',
      now: sampleDate,
      downloadsApi: {
        async download() {
          throw new Error('模拟 downloads API 失败');
        }
      }
    });
    assert.equal(fbRes.usedDownloadsApi, false);
    assert.equal(fbRes.baseName, 'boss-job-assistant-logs-2026-12-24_17-45-30.json');
    assert.equal(clickedDownloadName, fbRes.baseName);
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

test('57. executor.js 启动/恢复门禁拒绝完整落盘日志 & 非风控前置拦截保持 IDLE 不锁死 BLOCKED', async () => {
  const job = makeGoodJob({ url: 'https://www.zhipin.com/job_detail/GATE_01.html', domJobId: 'GATE_01' });

  // A. 聊天页调用 start()：返回 ok:false，status 保持 IDLE（绝不锁死 BLOCKED），写 start_rejected 日志
  const chatHarness = await createExecutorTestHarness({ batches: [[job]] });
  chatHarness.executor.adapter.detectPage = () => ({
    pageType: PAGE_TYPES.CHAT,
    loggedIn: true,
    supported: true,
    canAutoExec: false,
    url: 'https://www.zhipin.com/web/geek/chat',
    host: 'www.zhipin.com',
    reason: '聊天页不支持自动打招呼'
  });
  chatHarness.executor.adapter.collectDomDiagnostics = () => ({
    pathname: '/web/geek/chat',
    pageType: PAGE_TYPES.CHAT
  });

  const chatStart = await chatHarness.executor.start();
  assert.equal(chatStart.ok, false);
  assert.ok(chatStart.error.includes('聊天页'));
  assert.equal(chatHarness.executor.getSnapshot().status, EXEC_STATUS.IDLE, '聊天页前置拦截应保持 IDLE');
  assert.ok(chatHarness.executor.getSnapshot().blocker?.what?.includes('聊天页'));
  const chatLogs = await chatHarness.storage.getLogs();
  const startRejChat = chatLogs.find((l) => l.event === 'start_rejected');
  assert.ok(startRejChat, '必须落盘 start_rejected 日志');
  assert.equal(startRejChat.level, 'warn');
  assert.equal(startRejChat.detail?.gateKind, 'unsupported_page');
  assert.equal(startRejChat.detail?.pathname, '/web/geek/chat');

  // B. 获取单会话互斥锁失败时同样保持 IDLE 并落盘 start_rejected
  const lockHarness = await createExecutorTestHarness({ batches: [[job]] });
  await lockHarness.controller.handleMessage(
    createMessage(MSG.ACQUIRE_SESSION_LOCK, { sessionId: 'other_tab_sess', tabId: 999 })
  );
  const lockStart = await lockHarness.executor.start();
  assert.equal(lockStart.ok, false);
  assert.equal(lockHarness.executor.getSnapshot().status, EXEC_STATUS.IDLE);
  const lockLogs = await lockHarness.storage.getLogs();
  const lockRej = lockLogs.find((l) => l.event === 'start_rejected');
  assert.ok(lockRej);
  assert.equal(lockRej.detail?.gateKind, 'session_lock_failed');

  // C. 验证码等真实风控拦截调用 start() 仍保持 BLOCKED 且同样写入 start_rejected 日志
  const riskHarness = await createExecutorTestHarness({ batches: [[job]] });
  riskHarness.setRisk({ blocked: true, kind: 'risk_control', message: '检测到滑块安全验证' });
  const riskStart = await riskHarness.executor.start();
  assert.equal(riskStart.ok, false);
  assert.equal(riskHarness.executor.getSnapshot().status, EXEC_STATUS.BLOCKED);
  const riskLogs = await riskHarness.storage.getLogs();
  assert.ok(riskLogs.some((l) => l.event === 'start_rejected' && l.detail?.gateKind === 'risk_control'));

  // D. resume() 门禁失败写入 resume_rejected 日志（非风控保持 PAUSED）
  const resumeHarness = await createExecutorTestHarness({ batches: [[job]] });
  resumeHarness.executor.status = EXEC_STATUS.PAUSED;
  resumeHarness.setDocVisible(false);
  const resumeRes = await resumeHarness.executor.resume();
  assert.equal(resumeRes.ok, false);
  assert.equal(resumeHarness.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  const resumeLogs = await resumeHarness.storage.getLogs();
  assert.ok(
    resumeLogs.some((l) => l.event === 'resume_rejected' && l.detail?.gateKind === 'tab_hidden'),
    'resume 门禁失败必须落盘 resume_rejected 日志'
  );
});

test('58. 聊天页点击「扫描当前页」拦截列表分支：不调 scanJobCards、不报 scan_empty_result、写入 scan_chat_page_hint', async () => {
  const harness = await createExecutorTestHarness({ batches: [[]] });
  let scanJobCardsCalled = 0;
  harness.executor.adapter.detectPage = () => ({
    pageType: PAGE_TYPES.CHAT,
    loggedIn: true,
    supported: true,
    canAutoExec: false,
    url: 'https://www.zhipin.com/web/geek/chat',
    host: 'www.zhipin.com',
    reason: ''
  });
  harness.executor.adapter.scanJobCards = () => {
    scanJobCardsCalled += 1;
    return [];
  };
  harness.executor.adapter.collectDomDiagnostics = () => ({
    pathname: '/web/geek/chat',
    pageType: PAGE_TYPES.CHAT
  });

  const scanRes = await harness.executor.scanCurrentPage();
  assert.equal(scanRes.ok, false);
  assert.ok(scanRes.error.includes('聊天页'));
  assert.ok(scanRes.error.includes('职位列表页'));
  assert.equal(scanJobCardsCalled, 0, '聊天页绝不允许调用 scanJobCards()');

  const logs = await harness.storage.getLogs();
  assert.equal(
    logs.some((l) => l.event === 'scan_empty_result'),
    false,
    '聊天页绝不能产生误导性的 scan_empty_result 日志'
  );
  const hintLog = logs.find((l) => l.event === 'scan_chat_page_hint');
  assert.ok(hintLog, '聊天页扫描应记录 scan_chat_page_hint 日志');
  assert.equal(hintLog.level, 'info');
  assert.equal(hintLog.detail?.pageType, PAGE_TYPES.CHAT);
});

test('59. 排除工作方式别名（劳务派遣）、排除省份/大区展开（新疆/东北/海外）与非阻断配置提醒 warnings', () => {
  const profile = makeBaseProfile({
    targetPositions: ['AI算法工程师'],
    targetCities: [],
    skills: ['Python', 'PyTorch', '大模型', 'RAG']
  });

  // A. exclude.workModes 填「劳务派遣」自动映射至「外包」，精准排除含「外包」与「劳务派遣」岗位
  const dispatchRules = makeBaseRules({ exclude: { workModes: ['劳务派遣'] } });
  const outsourceJob = makeGoodJob({
    title: 'AI算法工程师（项目外包）',
    description: '长期驻场外包项目，负责大模型算法落地与 RAG 系统研发，要求 Python、PyTorch。'
  });
  const dispatchJob = makeGoodJob({
    title: 'AI算法工程师',
    description: '本岗位为第三方劳务派遣形式签约，负责大模型算法研发与 Python/PyTorch 落地。'
  });
  assert.equal(evaluateJob(outsourceJob, profile, dispatchRules, {}).status, JOB_STATUS.EXCLUDED);
  assert.equal(evaluateJob(dispatchJob, profile, dispatchRules, {}).status, JOB_STATUS.EXCLUDED);

  // B. exclude.cities 按省份/大区自动展开（新疆 -> 乌鲁木齐、东北 -> 沈阳/长春/大连、海外 -> 新加坡）
  const regionRules = makeBaseRules({ exclude: { cities: ['新疆', '东北', '海外'] } });
  for (const cityRaw of ['乌鲁木齐·水磨沟区', '沈阳·浑南区', '长春', '大连·高新园区', '新加坡']) {
    const cityJob = makeGoodJob({ cityRaw });
    const evalCity = evaluateJob(cityJob, profile, regionRules, {});
    assert.equal(evalCity.status, JOB_STATUS.EXCLUDED, `城市 ${cityRaw} 应被排除区域覆盖`);
    assert.equal(evalCity.eligibleForAuto, false);
  }
  // 正常非排除城市成都仍可通过
  assert.equal(evaluateJob(makeGoodJob({ cityRaw: '成都·武侯区' }), profile, regionRules, {}).status, JOB_STATUS.READY);

  // validateRulesConflict 检出目标城市被排除区域覆盖的冲突
  const regionConflict = validateRulesConflict(
    makeBaseProfile({ targetCities: ['沈阳'] }),
    makeBaseRules({ exclude: { cities: ['东北'] } })
  );
  assert.equal(regionConflict.valid, false);
  assert.ok(regionConflict.errors.some((e) => e.includes('沈阳') && e.includes('东北')));

  // C. 非阻断配置优化提醒 warnings（valid 仍为 true）
  const warningCheck = validateRulesConflict(
    makeBaseProfile({
      skills: ['Python', 'PyTorch', 'LLM', 'RAG', 'Agent', 'Docker', 'vLLM'] // >= 6 项
    }),
    makeBaseRules({
      thresholds: { candidateMinScore: 55, autoSendMinScore: 75, minCompleteness: 70 },
      exclude: { descriptionKeywords: ['量化', 'GPU'] }
    })
  );
  assert.equal(warningCheck.valid, true, '配置提醒应为非阻断 warnings，不得阻止保存');
  assert.ok(
    warningCheck.warnings.some((w) => w.includes('核心技能较多') && w.includes('75')),
    `应提示核心技能偏多且自动沟通门槛较高，实际：${JSON.stringify(warningCheck.warnings)}`
  );
  assert.ok(
    warningCheck.warnings.some((w) => w.includes('量化') && w.includes('GPU')),
    `应提示排除职责词包含高频通用词，实际：${JSON.stringify(warningCheck.warnings)}`
  );
});

test('60. normalizeCityName 无分隔符连续中文详细地址提取、多字城市优先、省份保留与指纹去重一致性', () => {
  // A. 12/25 真实日志全部连续详细地址精准归整
  assert.equal(normalizeCityName('重庆璧山区重庆日联科技产业园北门'), '重庆');
  assert.equal(normalizeCityName('昆明呈贡区国家管网云南公司1'), '昆明');
  assert.equal(
    normalizeCityName('北京密云区北京鸿锐嘉科技股份有限公司鸿讯基业办公楼二层'),
    '北京'
  );
  assert.equal(normalizeCityName('重庆两江新区两江盛景21楼'), '重庆');
  assert.equal(normalizeCityName('重庆两江新区互联网产业园13栋17楼'), '重庆');
  assert.equal(normalizeCityName('重庆中华'), '重庆');
  assert.equal(normalizeCityName('重庆凉井工业园标准厂房'), '重庆');
  assert.equal(normalizeCityName('重庆两江产运'), '重庆');
  assert.equal(normalizeCityName('北京中关村'), '北京');
  assert.equal(normalizeCityName('上海张江'), '上海');

  // B. 多字城市长度降序优先与带省前缀/未收录兜底
  assert.equal(normalizeCityName('乌鲁木齐新市区科学一街12号'), '乌鲁木齐');
  assert.equal(normalizeCityName('哈尔滨市南岗区学府路52号'), '哈尔滨');
  assert.equal(normalizeCityName('呼和浩特赛罕区呼伦贝尔南路8号'), '呼和浩特');
  assert.equal(normalizeCityName('石家庄裕华区槐安东路100号'), '石家庄');
  assert.equal(normalizeCityName('云南省昆明市呈贡区彩云南路'), '昆明');
  assert.equal(normalizeCityName('某某市某某区科技园3栋'), '某某');

  // C. 自定义城市别名支持连续地址前缀
  assert.equal(normalizeCityName('广佛千灯湖金融高新区', { 广州: ['广佛', '大湾区'] }), '广州');

  // D. 省份与大区名保持原样不被破坏
  for (const region of ['新疆', '广东', '东北', '海外', '港澳台']) {
    assert.equal(normalizeCityName(region), region, `区域名 ${region} 应原样保留`);
  }

  // E. 门牌号写法微差不破坏指纹去重，且精准命中期望/排除城市
  const id1 = buildJobIdentity({
    title: 'AI算法工程师',
    company: '星辰科技',
    cityRaw: '重庆两江新区两江盛景21楼'
  });
  const id2 = buildJobIdentity({
    title: 'AI算法工程师',
    company: '星辰科技',
    cityRaw: '重庆两江新区互联网产业园13栋17楼'
  });
  assert.equal(id1.fingerprint, id2.fingerprint, '同城不同门牌详细地址应归整为相同城市并生成一致指纹');

  const cqProfile = makeBaseProfile({ targetCities: ['重庆'], targetPositions: ['AI算法工程师'] });
  const cqEval = evaluateJob(
    makeGoodJob({ cityRaw: '重庆璧山区重庆日联科技产业园北门' }),
    cqProfile,
    makeBaseRules(),
    {}
  );
  assert.equal(cqEval.city, '重庆');
  assert.equal(cqEval.dimensions.city.rawScore, 100);
  assert.equal(cqEval.status, JOB_STATUS.READY);
});

test('61. 岗位别名扩充与受控插词变体匹配（覆盖 12/25 漏杀样本，严守不误杀泛词红线，关闭开关回退字面）', () => {
  assert.equal(MSG.CMD_DISMISS_BLOCKER, 'CMD_DISMISS_BLOCKER');

  const profile = makeBaseProfile({
    targetPositions: ['算法工程师', 'ai应用工程师'],
    targetCities: [],
    skills: [],
    experienceYears: null,
    education: 'unlimited'
  });
  const rulesOn = makeBaseRules({ enableBuiltinPositionAliases: true });
  const rulesOff = makeBaseRules({ enableBuiltinPositionAliases: false });

  // A. 12/25 真实日志中被漏杀的 9 类核心 AI/算法岗全部命中（90 分，satisfied: true）
  const shouldMatchTitles = [
    'AI应用开发工程师',
    'AI Agent开发工程师',
    '智能体开发工程师',
    '大模型开发工程师',
    '高级算法开发工程师',
    'AI算法部署工程师',
    '图像算法高级工程师',
    '感知算法主任工程师',
    'AI算法负责人'
  ];
  for (const title of shouldMatchTitles) {
    const res = evaluateJob(
      makeGoodJob({
        title,
        description: '负责核心AI算法与大模型应用系统工程落地，要求具备良好编码能力与项目经验。'
      }),
      profile,
      rulesOn,
      {}
    );
    assert.equal(res.dimensions.position.rawScore, 90, `岗位「${title}」应得 90 分`);
    assert.equal(res.dimensions.position.satisfied, true, `岗位「${title}」应满足目标岗位必需项`);
    assert.equal(res.status, JOB_STATUS.READY, `岗位「${title}」应进入可发送态`);
  }

  // B. 通用受控插词变体（自定义目标词「后端工程师」匹配「后端高级研发工程师」）
  const beRes = evaluateJob(
    makeGoodJob({ title: '后端高级研发工程师', description: '负责核心微服务后台架构设计与高并发开发工作。' }),
    makeBaseProfile({
      targetPositions: ['后端工程师'],
      targetCities: [],
      skills: [],
      experienceYears: null,
      education: 'unlimited'
    }),
    rulesOn,
    {}
  );
  assert.equal(beRes.dimensions.position.rawScore, 90);
  assert.equal(beRes.dimensions.position.satisfied, true);

  // C. 严禁误扩大红线：泛词/非目标岗位必须仍为 0 分并被拦截
  const mustRejectTitles = [
    '机器人开发工程师',
    'AI产品经理',
    'ai应用专员',
    '资产规划AI转型分析师',
    '智能办公（AI）应用专员',
    '软件开发工程师'
  ];
  for (const title of mustRejectTitles) {
    const res = evaluateJob(
      makeGoodJob({
        title,
        description: '负责常规业务推进、流程协作与系统日常维护，要求沟通顺畅、执行力强。'
      }),
      profile,
      rulesOn,
      {}
    );
    assert.equal(res.dimensions.position.rawScore, 0, `红线岗位「${title}」必须保持 0 分`);
    assert.equal(res.dimensions.position.satisfied, false);
    assert.equal(res.eligibleForAuto, false);
  }

  // D. 关闭 enableBuiltinPositionAliases 时保持严格字面匹配，不触发插词变体与内置别名
  const strictRes = evaluateJob(
    makeGoodJob({
      title: 'AI应用开发工程师',
      description: '负责企业级大模型应用落地与工作流编排研发。'
    }),
    profile,
    rulesOff,
    {}
  );
  assert.equal(strictRes.dimensions.position.rawScore, 0);
  assert.equal(strictRes.dimensions.position.satisfied, false);
  assert.equal(strictRes.eligibleForAuto, false);
});

test('62. 「已执行紧急停止」红框清理全路径（dismissBlocker / 重开总开关 / 重新扫描）+ stop() 幂等与 sessionId 清理', async () => {
  const job = makeGoodJob({ domJobId: 'em_001', url: 'https://www.zhipin.com/job_detail/em_001.html' });
  const harness = await createExecutorTestHarness({
    batches: [[job]],
    execConfigOverrides: { dailyLimit: 300, minIntervalSec: 40, maxIntervalSec: 80 }
  });

  // A. emergencyStop 设置 blocker 且清空 sessionId -> dismissBlocker 彻底清除
  await harness.executor.emergencyStop('测试触发紧急停止');
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'emergency_stop');
  assert.equal(harness.executor.sessionId, null);

  const dismissRes = harness.executor.dismissBlocker();
  assert.equal(dismissRes.ok, true);
  assert.equal(dismissRes.data.blocker, null);
  assert.equal(harness.executor.getSnapshot().blocker, null);

  // B. 再次 emergencyStop -> 非活跃状态下重新开启总开关自动清残留 emergency_stop blocker
  await harness.executor.emergencyStop('再次紧急停止');
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'emergency_stop');
  await harness.executor.handleConfigUpdated({
    execConfig: { ...(await harness.storage.getExecConfig()), masterEnabled: true },
    invalidateSession: false
  });
  assert.equal(harness.executor.getSnapshot().blocker, null);

  // C. 再次 emergencyStop -> scanCurrentPage 无风控时清旧 blocker；有真实风控时写入新 risk_control blocker
  await harness.executor.emergencyStop('第三次紧急停止');
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'emergency_stop');
  const cleanScan = await harness.executor.scanCurrentPage();
  assert.equal(cleanScan.ok, true);
  assert.equal(harness.executor.getSnapshot().blocker, null);

  await harness.executor.emergencyStop('第四次紧急停止');
  harness.setRisk({ blocked: true, kind: 'risk_control', message: '请完成滑块安全验证' });
  const riskScan = await harness.executor.scanCurrentPage();
  assert.equal(riskScan.ok, true);
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'risk_control');
  harness.setRisk(null);

  // D. stop() 幂等性：先正常启动再并发/重复 stop，仅写 1 条 execution_stopped 日志且 sessionId === null
  await harness.controller.handleMessage(
    createMessage(MSG.SAVE_EXEC_CONFIG, { masterEnabled: true })
  );
  await harness.executor.handleConfigUpdated({
    execConfig: await harness.storage.getExecConfig(),
    invalidateSession: false
  });
  const startRes = await harness.executor.start();
  assert.equal(startRes.ok, true);
  assert.ok(harness.executor.sessionId, '运行中应持有有效 sessionId');

  const [stop1, stop2] = await Promise.all([
    harness.executor.stop('用户手动停止'),
    harness.executor.stop('用户手动停止')
  ]);
  const stop3 = await harness.executor.stop('再次重复停止');
  assert.equal(stop1.ok, true);
  assert.equal(stop2.ok, true);
  assert.equal(stop3.ok, true);
  assert.equal(harness.executor.sessionId, null);
  assert.equal(harness.executor.getSnapshot().blocker, null);

  const logsAfterStop = await harness.storage.getLogs();
  const stopLogs = logsAfterStop.filter((l) => l.event === 'execution_stopped');
  assert.equal(stopLogs.length, 1, `重复/并发 stop() 仅应写入 1 条 execution_stopped，实际 ${stopLogs.length}`);

  // E. 正常完成 (_finishCompleted) 后同样清空 sessionId
  const finHarness = await createExecutorTestHarness({
    batches: [[makeGoodJob({ domJobId: 'fin_001', url: 'https://www.zhipin.com/job_detail/fin_001.html' })]],
    execConfigOverrides: { sessionLimit: 1 }
  });
  await finHarness.executor.start();
  await finHarness.executor.waitForIdle();
  assert.equal(finHarness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  assert.equal(finHarness.executor.sessionId, null);
});

test('63. 猎头/外包代招防串岗校验（双侧同 jobId + 同标题放行；无 jobId 不同公司严拦）', () => {
  // A. 双侧显式 jobId 严格一致且标题一致：客户品牌「滴滴」vs 代招主体「九州瀚诺」放行
  const agencyOk = verifyDetailMatchesCard(
    { jobId: 'job_didi_2026', title: 'AI算法工程师', company: '滴滴' },
    { jobId: 'job_didi_2026', title: 'AI算法工程师', company: '九州瀚诺' }
  );
  assert.equal(agencyOk.matched, true);

  // B. 即使 jobId 一致，若标题不一致仍必须拦截
  const titleBad = verifyDetailMatchesCard(
    { jobId: 'job_didi_2026', title: 'AI算法工程师', company: '滴滴' },
    { jobId: 'job_didi_2026', title: '前端开发工程师', company: '九州瀚诺' }
  );
  assert.equal(titleBad.matched, false);

  // C. 任一侧缺少 jobId 且公司名不同（非匿名代称）：必须严格拦截守住防串岗底线
  const noDetailId = verifyDetailMatchesCard(
    { jobId: 'job_didi_2026', title: 'AI算法工程师', company: '滴滴' },
    { jobId: '', title: 'AI算法工程师', company: '九州瀚诺' }
  );
  assert.equal(noDetailId.matched, false);

  const noCardId = verifyDetailMatchesCard(
    { jobId: '', title: 'AI算法工程师', company: '滴滴' },
    { jobId: 'job_didi_2026', title: 'AI算法工程师', company: '九州瀚诺' }
  );
  assert.equal(noCardId.matched, false);
});

test('64. 详情门牌地址不覆盖卡片短城市 & SELECTORS.detail.city 短标签优先级', async () => {
  // A. 选择器顺序校验：短城市标签 .text-city / .job-area 优先于 .job-address-desc 等长地址
  const citySels = SELECTORS.detail.city;
  const idxTextCity = citySels.findIndex((s) => s.includes('.text-city'));
  const idxJobArea = citySels.findIndex((s) => s.includes('.job-area'));
  const idxAddrDesc = citySels.findIndex((s) => s.includes('.job-address-desc'));
  assert.ok(idxTextCity >= 0 && idxJobArea >= 0 && idxAddrDesc >= 0);
  assert.ok(idxTextCity < idxAddrDesc, '.text-city 必须排在 .job-address-desc 之前');
  assert.ok(idxJobArea < idxAddrDesc, '.job-area 必须排在 .job-address-desc 之前');

  // B. DOM 实测：右侧详情同时存在短城市与长门牌地址时，readRightDetail 优先读取短城市
  const detailBox = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('span', { classes: ['job-name'], text: 'AI算法工程师' }),
      new MiniElement('a', { classes: ['company-name'], text: '长安科技' }),
      new MiniElement('span', { classes: ['text-city'], text: '重庆·两江新区' }),
      new MiniElement('div', { classes: ['job-address-desc'], text: '重庆两江新区重庆长安科技有限责任公司3号楼' }),
      new MiniElement('div', { classes: ['job-sec-text'], text: '负责企业级大模型与智能体系统研发落地，熟练使用Python和PyTorch。' })
    ]
  });
  const domEnv = createMiniDocument({ bodyChildren: [detailBox] });
  const detail = readRightDetail(domEnv.doc, domEnv.win);
  assert.equal(detail.cityRaw, '重庆·两江新区');

  // C. executor 合并校验：右侧返回长门牌地址（含无城市前缀的门牌地址与完整门牌地址）时，均优先保留卡片短城市并规整为「重庆」
  const cqJob = makeGoodJob({
    domJobId: 'cq_short_01',
    url: 'https://www.zhipin.com/job_detail/cq_short_01.html',
    cityRaw: '重庆·两江新区'
  });
  const harness = await createExecutorTestHarness({
    batches: [[cqJob]],
    profileOverrides: { targetCities: ['重庆'] }
  });
  const origRead = harness.executor.adapter.readRightDetail;
  let mockLongDetailCity = '两江新区互联网产业园13栋17楼科技研发中心'; // 故意不含「重庆」，严格验证必须优先取卡片短城市
  harness.executor.adapter.readRightDetail = () => {
    const base = origRead();
    return base ? { ...base, cityRaw: mockLongDetailCity } : base;
  };

  const scanRes = await harness.executor.scanCurrentPage();
  assert.equal(scanRes.ok, true);
  assert.equal(scanRes.data.jobs[0].city, '重庆', '扫描阶段应优先保留卡片短城市并规整为「重庆」');
  assert.equal(scanRes.data.jobs[0].dimensions.city.rawScore, 100);

  // 执行阶段同样测试含城市名的长门牌地址（真实日志样式）
  mockLongDetailCity = '重庆两江新区重庆长安科技有限责任公司';
  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.getCounts().greetClickCount, 1);
  const recs = await harness.storage.getRecordsMap();
  assert.equal(recs['job:cq_short_01']?.city, '重庆');
});

test('65. 同会话重复 jobKey 去重 & required.position 无关完整标题 0 点击前置跳过（省略号截断标题照常点卡）', async () => {
  // A. 单批 DOM 中重复出现相同 jobKey（无论是可发还是跳过），均只处理 1 次
  const dupSkipA = makeGoodJob({
    domJobId: 'dup_skip_01',
    url: 'https://www.zhipin.com/job_detail/dup_skip_01.html',
    title: '行政前台专员',
    description: '负责公司前台接待与日常行政事务管理。'
  });
  const dupSkipB = makeGoodJob({
    domJobId: 'dup_skip_01',
    url: 'https://www.zhipin.com/job_detail/dup_skip_01.html',
    title: '行政前台专员',
    description: '负责公司前台接待与日常行政事务管理。'
  });
  const dupReadyA = makeGoodJob({
    domJobId: 'dup_ready_01',
    url: 'https://www.zhipin.com/job_detail/dup_ready_01.html',
    title: 'AI算法工程师'
  });
  const dupReadyB = makeGoodJob({
    domJobId: 'dup_ready_01',
    url: 'https://www.zhipin.com/job_detail/dup_ready_01.html',
    title: 'AI算法工程师'
  });

  const dupHarness = await createExecutorTestHarness({
    batches: [[dupSkipA, dupSkipB, dupReadyA, dupReadyB]]
  });
  await dupHarness.executor.start();
  await dupHarness.executor.waitForIdle();

  const dupLogs = await dupHarness.storage.getLogs();
  const dupSkipLogs = dupLogs.filter(
    (l) => l.event === 'job_skipped' && l.jobKey === 'job:dup_skip_01'
  );
  assert.equal(dupSkipLogs.length, 1, `重复 jobKey 仅应写 1 条 job_skipped 日志，实际 ${dupSkipLogs.length}`);
  assert.equal(dupHarness.getCounts().greetClickCount, 1, '重复的可发送 jobKey 仅应发送 1 次');

  // B. 无关完整标题（美容养生导师 / 超市营业员）0 次点击前置跳过；省略号截断标题（AI应用开发...）照常点卡加载详情
  const irrel1 = makeGoodJob({
    domJobId: 'irrel_01',
    url: 'https://www.zhipin.com/job_detail/irrel_01.html',
    title: '美容养生导师',
    description: '负责门店美容养生手法培训与客户护理服务。'
  });
  const irrel2 = makeGoodJob({
    domJobId: 'irrel_02',
    url: 'https://www.zhipin.com/job_detail/irrel_02.html',
    title: '超市营业员',
    description: '负责超市货架理货、补货与收银服务工作。'
  });
  const truncJob = makeGoodJob({
    domJobId: 'trunc_01',
    url: 'https://www.zhipin.com/job_detail/trunc_01.html',
    title: 'AI应用开发...',
    description: '负责企业级大语言模型微调与 RAG 知识库问答系统研发，熟练使用 Python、PyTorch、大模型。'
  });

  const preSkipHarness = await createExecutorTestHarness({
    batches: [[irrel1, irrel2, truncJob]],
    profileOverrides: { targetPositions: ['算法工程师', 'ai应用工程师'] },
    rulesOverrides: { required: { position: true } }
  });

  // 模拟截断卡片点击后右侧详情展示完整标题「AI应用开发工程师」
  const origDetail = preSkipHarness.executor.adapter.readRightDetail;
  preSkipHarness.executor.adapter.readRightDetail = () => {
    const d = origDetail();
    if (d && d.jobId === 'trunc_01') {
      return { ...d, title: 'AI应用开发工程师' };
    }
    return d;
  };

  await preSkipHarness.executor.start();
  await preSkipHarness.executor.waitForIdle();

  const timeline = preSkipHarness.eventTimeline;
  assert.equal(
    timeline.includes('click:card:irrel_01'),
    false,
    '无关完整标题「美容养生导师」应 0 次点击前置跳过'
  );
  assert.equal(
    timeline.includes('click:card:irrel_02'),
    false,
    '无关完整标题「超市营业员」应 0 次点击前置跳过'
  );
  assert.equal(
    timeline.includes('click:card:trunc_01'),
    true,
    '省略号截断标题「AI应用开发...」应正常点击加载右侧完整详情'
  );
  assert.equal(preSkipHarness.getCounts().greetClickCount, 1);

  const preSkipLogs = await preSkipHarness.storage.getLogs();
  assert.ok(
    preSkipLogs.some((l) => l.event === 'job_skipped' && l.jobKey === 'job:irrel_01'),
    '前置跳过应记录 job_skipped 日志'
  );
  assert.ok(
    preSkipLogs.some((l) => l.event === 'job_skipped' && l.jobKey === 'job:irrel_02'),
    '前置跳过应记录 job_skipped 日志'
  );
});

test('66. 岗位别名与别名受控变体召回（智能体研发/Agent Engineer/AI开发）与边界防误杀', () => {
  const profile = {
    targetPositions: ['ai算法工程师', 'ai应用工程师'],
    targetCities: [],
    skills: [],
    experienceYears: null,
    education: 'unlimited'
  };
  const rulesOn = {
    enableBuiltinPositionAliases: true,
    required: { position: true }
  };

  // A. 真实 12/28 漏杀案例与别名受控插词变体均应精准召回（90 分，satisfied: true）
  const shouldMatchTitles = [
    '智能体研发工程师（Agent Engineer）',
    'ai开发工程师（大模型方向）',
    'Senior Agent Engineer',
    '智能体架构工程师',
    'RAG高级开发工程师',
    '大模型部署工程师',
    'AI研发工程师'
  ];
  for (const title of shouldMatchTitles) {
    const res = evaluateJob(
      makeGoodJob({
        title,
        description: '负责大语言模型与智能体应用研发落地，熟悉 Python 与 RAG。'
      }),
      profile,
      rulesOn,
      {}
    );
    assert.equal(
      res.dimensions.position.rawScore,
      90,
      `期望「${title}」岗位得分 90，实际 ${res.dimensions.position.rawScore}（${res.dimensions.position.reason}）`
    );
    assert.equal(res.dimensions.position.satisfied, true, `期望「${title}」满足岗位必需项`);
    assert.equal(res.eligibleForAuto, true, `期望「${title}」可自动沟通`);
  }

  // B. 泛化/非研发/跨词边界负例必须严守 0 误杀红线
  const mustRejectTitles = [
    '机器人开发工程师',
    'AI 技术工程师',
    'AI数字化应用工程师',
    'AI产品经理',
    'ai应用专员',
    'AI售前工程师',
    'AI训练师',
    '大模型销售',
    'Reagent开发工程师',
    'Drag研发工程师'
  ];
  for (const title of mustRejectTitles) {
    const res = evaluateJob(
      makeGoodJob({
        title,
        description: '负责日常沟通协调与客户服务支持工作，具备良好的表达能力。'
      }),
      profile,
      rulesOn,
      {}
    );
    assert.equal(
      res.dimensions.position.rawScore,
      0,
      `红线负例「${title}」绝不能命中岗位词，实际 rawScore=${res.dimensions.position.rawScore}（${res.dimensions.position.reason}）`
    );
    assert.equal(res.dimensions.position.satisfied, false);
    assert.equal(res.eligibleForAuto, false);
  }

  // C. 关闭内置岗位同义词展开时，别名与变体均不生效
  const strictRes = evaluateJob(
    makeGoodJob({
      title: '智能体研发工程师（Agent Engineer）',
      description: '负责智能体架构设计。'
    }),
    profile,
    { enableBuiltinPositionAliases: false, required: { position: true } },
    {}
  );
  assert.equal(strictRes.dimensions.position.rawScore, 0);
  assert.equal(strictRes.dimensions.position.satisfied, false);
  assert.equal(strictRes.eligibleForAuto, false);
});

test('67. 后台休眠断连后侧边栏端口重连握手与 resume() 恢复闭环 + panel.js 断线自愈契约校验', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SP_REC_01.html', domJobId: 'SP_REC_01', company: '智算一' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/SP_REC_02.html', domJobId: 'SP_REC_02', company: '智算二' })
  ];

  // A. 先运行到冷却期，模拟标签页切后台暂停
  let hidOnce = false;
  const harness = await createExecutorTestHarness({
    batches: [jobs],
    behavior: {
      timings: { cooldownScale: 0.005 },
      onSnapshot: (snap, ctrls) => {
        if (!hidOnce && snap.status === EXEC_STATUS.COOLDOWN) {
          hidOnce = true;
          ctrls.setDocVisible(false);
          ctrls.executor.handleVisibilityChange(false);
        }
      }
    }
  });
  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'tab_hidden');
  assert.equal(harness.getCounts().greetClickCount, 1);

  // B. 模拟隐藏期间 MV3 Service Worker 休眠重启（内存 sidePanelPorts 丢失）
  const activeStorage = harness.storage;
  const freshController = createBackgroundController({
    storage: activeStorage,
    broadcastToBossTabs: async (type, payload) => {
      if (type === MSG.EVT_SIDEPANEL_STATE) {
        await harness.executor.handleSidePanelState(payload);
      }
    }
  });
  // 将 bridge 切到刚唤醒的新 Service Worker 实例（保留原持久化 storage）
  harness.executor.bridge.getStateSnapshot = () =>
    freshController.handleMessage(createMessage(MSG.GET_STATE_SNAPSHOT));
  harness.executor.bridge.getRecords = () =>
    freshController.handleMessage(createMessage(MSG.GET_RECORDS));
  harness.executor.bridge.upsertRecord = (payload) =>
    freshController.handleMessage(createMessage(MSG.UPSERT_RECORD, payload));
  harness.executor.bridge.appendLog = (entry) =>
    freshController.handleMessage(createMessage(MSG.APPEND_LOG, entry));
  harness.executor.bridge.acquireSessionLock = (payload) =>
    freshController.handleMessage(createMessage(MSG.ACQUIRE_SESSION_LOCK, payload));
  harness.executor.bridge.heartbeatSession = (payload) =>
    freshController.handleMessage(createMessage(MSG.HEARTBEAT_SESSION, payload));
  harness.executor.bridge.releaseSessionLock = (payload) =>
    freshController.handleMessage(createMessage(MSG.RELEASE_SESSION_LOCK, payload));

  harness.setDocVisible(true);

  // 未重连端口前：GET_SIDEPANEL_STATUS 返回 open: false，resume() 被 sidepanel_closed 拒绝
  const beforeStatus = await freshController.handleMessage(createMessage(MSG.GET_SIDEPANEL_STATUS));
  assert.equal(beforeStatus.data.open, false);
  const rejectedResume = await harness.executor.resume();
  assert.equal(rejectedResume.ok, false);
  assert.equal(harness.executor.getSnapshot().blocker?.kind, 'sidepanel_closed');

  // C. 侧边栏切回前台/发指令前重建长连接并发送 PING 报活 -> 后台确认 open: true -> resume() 顺利续跑
  let msgHandler = null;
  const reconnectedPort = {
    onMessage: {
      addListener: (fn) => {
        msgHandler = fn;
      }
    },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {}
  };
  freshController.registerSidePanelPort(reconnectedPort);
  msgHandler?.({ type: 'PING', tabId: 9527 });

  const afterStatus = await freshController.handleMessage(createMessage(MSG.GET_SIDEPANEL_STATUS));
  assert.equal(afterStatus.ok, true);
  assert.equal(afterStatus.data.open, true);
  assert.deepEqual(afterStatus.data.activeTabIds, [9527]);

  const okResume = await harness.executor.resume();
  assert.equal(okResume.ok, true);
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  assert.equal(harness.getCounts().greetClickCount, 2);

  // D. 源码防御契约校验：确保 panel.js 具备 visibilitychange 自愈、pagehide 断连、保活 PING 与指令前握手
  const panelSrc = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelSrc, /ensureLifecyclePortReady/, 'panel.js 必须包含 ensureLifecyclePortReady 握手自愈函数');
  assert.match(panelSrc, /visibilitychange/, 'panel.js 必须监听 visibilitychange 在切回前台时重连');
  assert.match(panelSrc, /pagehide/, 'panel.js 必须监听 pagehide 在侧边栏关闭时停止重连并主动断开');
  assert.match(panelSrc, /GET_SIDEPANEL_STATUS/, 'panel.js 必须在握手确认阶段核验后台 GET_SIDEPANEL_STATUS');
});

test('68. Screen Wake Lock 防息屏控制器（含竞态释放防护）与执行器全生命周期闭环', async () => {
  // A. createScreenWakeLockController 正常申请、防重复申请、系统 release 事件恢复与手动释放
  let requestCalls = 0;
  let releaseCalls = 0;
  let lastListeners = {};
  const makeMockSentinel = () => {
    const listeners = {};
    lastListeners = listeners;
    const s = {
      released: false,
      addEventListener: (ev, fn) => {
        listeners[ev] = fn;
      },
      release: async () => {
        if (!s.released) {
          s.released = true;
          releaseCalls += 1;
          listeners.release?.();
        }
      }
    };
    return s;
  };
  const mockDoc = { visibilityState: 'visible' };
  const ctrl = createScreenWakeLockController({
    nav: {
      wakeLock: {
        request: async (type) => {
          assert.equal(type, 'screen');
          requestCalls += 1;
          return makeMockSentinel();
        }
      }
    },
    doc: mockDoc
  });

  assert.equal(ctrl.isSupported(), true);
  assert.equal(ctrl.isHeld(), false);
  assert.equal(await ctrl.acquire(), true);
  assert.equal(ctrl.isHeld(), true);
  assert.equal(requestCalls, 1);

  // 已持有时重复 acquire 绝不重复调用 request
  assert.equal(await ctrl.acquire(), true);
  assert.equal(requestCalls, 1);

  // 系统主动触发 release 事件后 isHeld 自动置 false，下次 acquire 可重新获取
  lastListeners.release?.();
  assert.equal(ctrl.isHeld(), false);
  assert.equal(await ctrl.acquire(), true);
  assert.equal(requestCalls, 2);

  await ctrl.release();
  assert.equal(ctrl.isHeld(), false);
  assert.equal(releaseCalls, 1);

  // B. 竞态防幽灵锁：request('screen') 尚未返回时就调用 release()，返回后必须立即释放
  let resolvePending = null;
  let raceReleased = false;
  const raceCtrl = createScreenWakeLockController({
    nav: {
      wakeLock: {
        request: () =>
          new Promise((resolve) => {
            resolvePending = () =>
              resolve({
                released: false,
                addEventListener: () => {},
                release: async () => {
                  raceReleased = true;
                }
              });
          })
      }
    },
    doc: { visibilityState: 'visible' }
  });
  const pendingAcquire = raceCtrl.acquire();
  await raceCtrl.release();
  resolvePending();
  assert.equal(await pendingAcquire, false);
  assert.equal(raceReleased, true, '请求未返回前已 release 时，返回后的 sentinel 必须立即释放');
  assert.equal(raceCtrl.isHeld(), false);

  // C. 不支持或被 Permissions-Policy 拒绝时静默降级不抛异常
  const unsupportedCtrl = createScreenWakeLockController({ nav: {}, doc: { visibilityState: 'visible' } });
  assert.equal(unsupportedCtrl.isSupported(), false);
  assert.equal(await unsupportedCtrl.acquire(), false);
  const deniedCtrl = createScreenWakeLockController({
    nav: {
      wakeLock: {
        request: async () => {
          throw new Error('NotAllowedError');
        }
      }
    },
    doc: { visibilityState: 'visible' }
  });
  assert.equal(await deniedCtrl.acquire(), false);

  // D. AutoExecutor 集成：启动申请 → 暂停释放 → 恢复再申请 → 正常完成必释放
  let execWakeAcquire = 0;
  let execWakeRelease = 0;
  let pausedOnce = false;
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/WL_01.html', domJobId: 'WL_01', company: '常亮一' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/WL_02.html', domJobId: 'WL_02', company: '常亮二' })
  ];
  const harness = await createExecutorTestHarness({
    batches: [jobs],
    behavior: {
      timings: { cooldownScale: 0.005 },
      onSnapshot: (snap, ctrls) => {
        if (!pausedOnce && snap.status === EXEC_STATUS.COOLDOWN) {
          pausedOnce = true;
          ctrls.executor.pause('测试暂停释放防息屏锁');
        }
      }
    }
  });
  harness.executor.adapter.acquireScreenWakeLock = async () => {
    execWakeAcquire += 1;
    return true;
  };
  harness.executor.adapter.releaseScreenWakeLock = async () => {
    execWakeRelease += 1;
    return true;
  };

  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  assert.equal(execWakeAcquire, 1, '启动自动执行时应申请防息屏锁');
  assert.ok(execWakeRelease >= 1, '暂停自动执行时必须释放防息屏锁');

  const relBeforeResume = execWakeRelease;
  await harness.executor.resume();
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.COMPLETED);
  assert.equal(execWakeAcquire, 2, '恢复自动执行时应再次申请防息屏锁');
  assert.ok(execWakeRelease > relBeforeResume, '正常完成自动执行后必须释放防息屏锁');

  // E. 源码契约校验：SidePanel 与 PageAdapter 均接入 createScreenWakeLockController
  const panelSrc = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');
  const adapterSrc = readFileSync(new URL('../src/content/page-adapter.js', import.meta.url), 'utf8');
  assert.match(panelSrc, /createScreenWakeLockController/);
  assert.match(panelSrc, /syncExecutionWakeLock/);
  assert.match(adapterSrc, /createScreenWakeLockController/);
  assert.match(adapterSrc, /acquireScreenWakeLock/);
  assert.match(adapterSrc, /releaseScreenWakeLock/);
});

test('69. SidePanel 首次使用必读未完成前全界面按钮与标签页锁定契约校验', () => {
  const panelHtml = readFileSync(new URL('../src/sidepanel/panel.html', import.meta.url), 'utf8');
  const panelCss = readFileSync(new URL('../src/sidepanel/panel.css', import.meta.url), 'utf8');
  const panelJs = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');

  // 1. HTML 结构包含锁定目标容器与确认卡片
  for (const id of [
    'id="sp-app"',
    'id="sp-header-actions"',
    'id="sp-tabs-wrap"',
    'id="sp-main"',
    'id="onboarding-card"',
    'id="btn-confirm-onboarding"'
  ]) {
    assert.ok(panelHtml.includes(id), `panel.html 缺少 ${id}`);
  }

  // 2. CSS 具备完整锁定态样式且严格零硬编码色值
  assert.match(panelCss, /\.sp-app\.is-onboarding-locked\s+\.sp-header-actions/);
  assert.match(panelCss, /\.sp-app\.is-onboarding-locked\s+\.sp-tabs/);
  assert.match(panelCss, /\.sp-app\.is-onboarding-locked\s+\.tab-panel/);
  assert.match(panelCss, /\.sp-app\.is-onboarding-locked\s+\.onboarding-card\.is-attention/);
  assert.equal(
    /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/.test(panelCss),
    false,
    'panel.css 不得引入任何硬编码色值'
  );

  // 3. JS 锁定状态机、inert/disabled 联动与捕获阶段拦截
  assert.match(panelJs, /function syncOnboardingLockState\(/);
  assert.match(panelJs, /els\.app\?\.classList\.toggle\('is-onboarding-locked',\s*locked\)/);
  assert.match(panelJs, /setElementInert\(els\.tabsNav,\s*locked\)/);
  assert.match(panelJs, /setElementInert\(panel,\s*locked\)/);
  assert.match(panelJs, /btn\.setAttribute\('aria-disabled',\s*'true'\)/);
  assert.match(panelJs, /handleLockedZoneClick/);
  assert.match(panelJs, /if \(firstRunGate && !firstRunGate\.isPassed\(\)\) return;/);
  assert.match(panelJs, /els\.toggleMasterSwitch\.disabled = !onboardingReady \|\| state\.savingMaster;/);
  assert.match(panelJs, /els\.btnScanPage\.disabled = !onboardingReady \|\|/);
  assert.match(panelJs, /els\.btnStartExec\.disabled = !onboardingReady \|\|/);
  assert.match(panelJs, /els\.btnEmergencyStop\.disabled = !onboardingReady \|\|/);

  // 4. 所有核心交互入口均包含 requireOnboardingConfirmed() 防御拦截
  const guardedFns = [
    'handleToggleTheme',
    'switchTab',
    'handleMasterSwitchToggle',
    'handleScanPage',
    'executeStartNow',
    'handleStartClick',
    'handlePauseOrResume',
    'handleStopExec',
    'handleEmergencyStop',
    'handleJobCardAction',
    'handleSaveProfile',
    'handleRecordStatusChange',
    'handleCopyLogDetail',
    'handleExportTodayLogs',
    'handleExportLogs',
    'handleClearLogsOnly'
  ];
  for (const fnName of guardedFns) {
    const fnPattern = new RegExp(`function ${fnName}\\([^)]*\\)\\s*\\{[\\s\\S]{0,220}requireOnboardingConfirmed\\(`);
    assert.match(panelJs, fnPattern, `${fnName} 必须在入口调用 requireOnboardingConfirmed() 守卫`);
  }

  // 5. 解锁前不得在 finally 块里无条件重新启用开关或保存按钮
  assert.doesNotMatch(panelJs, /els\.toggleMasterSwitch\.disabled = false;/);
  assert.doesNotMatch(panelJs, /els\.btnSaveProfile\.disabled = false;/);
});

test('70. 首次使用独立视图模式（不嵌在正式窗口内）与 Popup 圆角升级契约校验', async () => {
  const uiKitJs = readFileSync(new URL('../src/shared/ui-kit.js', import.meta.url), 'utf8');
  const themeCss = readFileSync(new URL('../src/shared/theme.css', import.meta.url), 'utf8');
  const popupCss = readFileSync(new URL('../src/popup/popup.css', import.meta.url), 'utf8');
  const panelCss = readFileSync(new URL('../src/sidepanel/panel.css', import.meta.url), 'utf8');
  const optionsCss = readFileSync(new URL('../src/options/options.css', import.meta.url), 'utf8');

  // 1. ui-kit.js 管理 bja-first-run-active 独立态及防闪烁缓存
  assert.match(uiKitJs, /FIRST_RUN_CACHE_KEY\s*=\s*'bja_first_run_passed'/);
  assert.match(uiKitJs, /FIRST_RUN_ACTIVE_CLASS\s*=\s*'bja-first-run-active'/);
  assert.match(uiKitJs, /setFirstRunActiveState\(/);

  // 2. 三端在 bja-first-run-active 期间完全隐藏正式主界面，仅独立展示首次引导/使用说明
  assert.match(popupCss, /:root\.bja-first-run-active\s+\.pop-header,\s*:root\.bja-first-run-active\s+\.pop-main\s*\{\s*display:\s*none\s*!important;/);
  assert.match(panelCss, /:root\.bja-first-run-active\s+\.sp-header,[\s\S]*?:root\.bja-first-run-active\s+\.sp-main\s*\{\s*display:\s*none\s*!important;/);
  assert.match(optionsCss, /:root\.bja-first-run-active\s+\.opt-shell,\s*:root\.bja-first-run-active\s+\.opt-float-bar\s*\{\s*display:\s*none\s*!important;/);

  // 3. Popup 与 SidePanel 首次视图纯画布承载且保持 22px 大圆角卡片（无暗色模糊背板、无直角顶底）
  assert.match(themeCss, /\.first-run-backdrop\.is-compact\s*\{[\s\S]*?padding:\s*8px;[\s\S]*?backdrop-filter:\s*none;/);
  assert.match(themeCss, /\.first-run-backdrop\.is-compact\s+\.first-run-card\s*\{[\s\S]*?border-radius:\s*var\(--radius-xl\);/);
  assert.match(popupCss, /html\.bja-first-run-active,\s*html\.bja-first-run-active\s+body\s*\{[\s\S]*?width:\s*380px;[\s\S]*?height:\s*540px;/);
  assert.match(popupCss, /\.pop-header\s*\{[\s\S]*?border-radius:\s*var\(--radius-lg\);/);
  assert.match(panelCss, /:root\.bja-first-run-active\s+\.first-run-card,[\s\S]*?border-radius:\s*var\(--radius-xl\);/);

  // 4. Popup 卡片圆角升级为更圆润的 var(--radius-lg) 且三端专属 CSS 保持严格零硬编码色值
  assert.match(popupCss, /\.metric-box\s*\{[\s\S]*?border-radius:\s*var\(--radius-lg\);/);
  assert.match(popupCss, /\.pop-toggle-card\s*\{[\s\S]*?border-radius:\s*var\(--radius-lg\);/);
  assert.match(popupCss, /\.pop-live-console\s*\{[\s\S]*?border-radius:\s*var\(--radius-lg\);/);
  for (const [name, css] of [
    ['popup.css', popupCss],
    ['panel.css', panelCss],
    ['options.css', optionsCss]
  ]) {
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(
      /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/.test(cssWithoutComments),
      false,
      `${name} 不得引入任何硬编码色值`
    );
  }
});

test('71. 侧边栏深浅主题全视口切换动画（View Transitions）与底部粘性栏零延迟回归测试', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  const rootClasses = new Set();
  const animateCalls = [];
  let vtCalls = 0;
  let resolveReady;
  let resolveFinished;

  const mockRoot = {
    dataset: { theme: 'light', themePref: 'light' },
    offsetHeight: 720,
    classList: {
      add: (...cls) => cls.forEach((c) => rootClasses.add(c)),
      remove: (...cls) => cls.forEach((c) => rootClasses.delete(c)),
      contains: (c) => rootClasses.has(c)
    },
    animate(keyframes, options) {
      animateCalls.push({ keyframes, options });
      return {};
    }
  };

  globalThis.document = {
    documentElement: mockRoot,
    startViewTransition(cb) {
      vtCalls += 1;
      cb();
      return {
        ready: new Promise((r) => {
          resolveReady = r;
        }),
        finished: new Promise((r) => {
          resolveFinished = r;
        })
      };
    }
  };
  globalThis.window = {
    innerWidth: 400,
    innerHeight: 800,
    matchMedia: () => ({ matches: false })
  };

  try {
    const appliedHistory = [];
    const fakeTriggerBtn = {
      getBoundingClientRect: () => ({ left: 300, top: 10, width: 28, height: 28 })
    };

    // 1. 触发浅 -> 深切换：立即冻结局部过渡类，启动全侧边栏径向扩散 View Transition
    const resolved = applyThemeWithTransition('dark', {
      triggerEl: fakeTriggerBtn,
      animate: true,
      onApplied: (eff) => appliedHistory.push(eff)
    });
    assert.equal(resolved, 'dark');
    assert.equal(vtCalls, 1);
    assert.equal(mockRoot.dataset.theme, 'dark');
    assert.deepEqual(appliedHistory, ['dark']);
    assert.equal(rootClasses.has('is-theme-switching'), true);
    assert.equal(rootClasses.has('is-theme-transitioning'), true);

    // 2. 动画进行中若收到同一目标主题的并发广播，不得重复打断启动第二次动画
    const dupResolved = applyThemeWithTransition('dark', {
      triggerEl: fakeTriggerBtn,
      animate: true
    });
    assert.equal(dupResolved, 'dark');
    assert.equal(vtCalls, 1);

    // 3. ready 后触发覆盖全侧边栏的 clipPath 圆形扩散动画（伪元素 ::view-transition-new(root)）
    resolveReady();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(animateCalls.length, 1);
    assert.equal(animateCalls[0].options.pseudoElement, '::view-transition-new(root)');
    assert.match(animateCalls[0].keyframes.clipPath[0], /^circle\(0px at 314px 24px\)$/);
    const endMatch = animateCalls[0].keyframes.clipPath[1].match(/^circle\(([\d.]+)px at 314px 24px\)$/);
    assert.ok(endMatch && Number(endMatch[1]) > 830, '扩散半径必须覆盖侧边栏最远一角');

    // 4. finished 后自动释放过渡冻结类
    resolveFinished();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(rootClasses.has('is-theme-switching'), false);
    assert.equal(rootClasses.has('is-theme-transitioning'), false);

    // 5. 减弱动态偏好降级：跳过 View Transition 但仍同步无延迟切换主题
    globalThis.window.matchMedia = (q) => ({ matches: q.includes('prefers-reduced-motion') });
    const fallbackResolved = applyThemeWithTransition('light', {
      triggerEl: fakeTriggerBtn,
      animate: true
    });
    assert.equal(fallbackResolved, 'light');
    assert.equal(mockRoot.dataset.theme, 'light');
    assert.equal(vtCalls, 1, 'prefers-reduced-motion 开启时不得触发动画');
    assert.equal(rootClasses.has('is-theme-switching'), false);
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window;
    else globalThis.window = origWin;
  }

  // 6. 源码契约：粘性保存栏移除 background 过渡滞后；theme.css 含冻结类与 View Transition 规则；panel.js 接入动画
  const themeCss = readFileSync(new URL('../src/shared/theme.css', import.meta.url), 'utf8');
  const panelCss = readFileSync(new URL('../src/sidepanel/panel.css', import.meta.url), 'utf8');
  const panelJs = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');

  const stickyBlock = panelCss.match(/\.sticky-save-bar\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.ok(stickyBlock.length > 0, 'panel.css 必须包含 .sticky-save-bar 样式块');
  assert.doesNotMatch(stickyBlock, /transition:[\s\S]*background/, '.sticky-save-bar 不得对 background 做延迟过渡');
  assert.match(themeCss, /:root\.is-theme-switching\s*\*/);
  assert.match(themeCss, /::view-transition-new\(root\)/);
  assert.match(panelJs, /applyThemeWithTransition\(/);
  assert.match(panelJs, /reason === 'ui_theme_changed'/);
});

test('72. 中英文空格双向兼容、Agent应用别名补全与跨换行/词边界防误杀（12/29 日志回归）', () => {
  // 1. matchTermWithBoundary 双向兼容中英文交界处水平空格，且严守英文词边界与不跨换行
  assert.equal(matchTermWithBoundary('AI 应用工程师', 'AI应用工程师'), true);
  assert.equal(matchTermWithBoundary('AI应用工程师', 'AI 应用工程师'), true);
  assert.equal(matchTermWithBoundary('AI 应用开发工程师', 'AI应用开发工程师'), true);
  assert.equal(matchTermWithBoundary('AI 开发工程师', 'AI开发工程师'), true);
  assert.equal(matchTermWithBoundary('AI Agent 工程师', 'AI Agent工程师'), true);
  assert.equal(matchTermWithBoundary('Agent 工程师（CLI 方向）', 'Agent工程师'), true);
  assert.equal(matchTermWithBoundary('C++ 开发工程师', 'C++开发'), true);

  // 红线：不破坏英文词边界，不跨换行拼接两行文本
  assert.equal(matchTermWithBoundary('OpenAI 应用工程师', 'AI应用工程师'), false);
  assert.equal(matchTermWithBoundary('Reagent 工程师', 'Agent工程师'), false);
  assert.equal(matchTermWithBoundary('熟悉 AI\n应用开发经验', 'AI应用开发'), false);
  assert.equal(matchTermWithBoundary('JavaScript 开发', 'Java'), false);
  assert.equal(matchTermWithBoundary('C++ 开发', 'C'), false);

  // 2. 12/29 真实漏投样本全量回归（目标词：AI算法工程师, AI应用工程师）
  const profile = {
    ...DEFAULT_PROFILE,
    targetPositions: ['AI算法工程师', 'AI应用工程师'],
    confirmed: true
  };
  const rules = {
    ...DEFAULT_RULES,
    enableBuiltinPositionAliases: true,
    required: { ...DEFAULT_RULES.required, position: true }
  };

  const makeSample = (id, title) => ({
    url: `https://www.zhipin.com/job_detail/${id}.html`,
    domJobId: id,
    title,
    company: '测试科技',
    cityRaw: '北京',
    experienceRaw: '1-3年',
    educationRaw: '本科',
    description: '负责大模型应用与智能体研发落地，熟悉 Python 与常见工程框架。'
  });

  // 手填词带空格应直接得 100 分（而非降级到 90 分）
  const exactWithSpace1 = evaluateJob(makeSample('SP_01', 'AI 算法工程师'), profile, rules, {});
  assert.equal(exactWithSpace1.dimensions.position.rawScore, 100);
  assert.equal(exactWithSpace1.eligibleForAuto, true);

  const exactWithSpace2 = evaluateJob(makeSample('SP_02', 'AI 应用工程师'), profile, rules, {});
  assert.equal(exactWithSpace2.dimensions.position.rawScore, 100);
  assert.equal(exactWithSpace2.eligibleForAuto, true);

  // 12/29 其余 7 个漏投样本均应达标可发送
  const recallTitles = [
    'AI 应用开发工程师',
    'AI 开发工程师',
    'AI Agent 工程师',
    'Agent 工程师（CLI 方向）',
    'Agent应用工程师',
    'Agent应用开发工程师（武汉）',
    'AI Agent 应用开发工程师'
  ];
  for (let i = 0; i < recallTitles.length; i++) {
    const res = evaluateJob(makeSample(`RC_${i}`, recallTitles[i]), profile, rules, {});
    assert.equal(
      res.eligibleForAuto,
      true,
      `预期应命中可发送：${recallTitles[i]}，实际 status=${res.status}, score=${res.totalScore}`
    );
  }

  // 严格负样本：绝不放行泛词或无关岗位
  const negativeTitles = [
    '机器人应用开发工程师',
    'AI产品经理',
    'AI模型运维-北京',
    'AI测试开发工程师',
    'python后端开发工程师',
    'Reagent开发工程师',
    'Drag研发工程师'
  ];
  for (let i = 0; i < negativeTitles.length; i++) {
    const res = evaluateJob(makeSample(`NEG_${i}`, negativeTitles[i]), profile, rules, {});
    assert.equal(
      res.eligibleForAuto,
      false,
      `负样本严禁误投：${negativeTitles[i]}，实际 status=${res.status}, score=${res.totalScore}`
    );
  }
});

test('73. 冷却中途暂停后立刻恢复必须继承剩余冷却保护窗口，超时恢复则不额外等待', async () => {
  const jobs = [
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/CD_01.html', domJobId: 'CD_01', company: '冷却测试一' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/CD_02.html', domJobId: 'CD_02', company: '冷却测试二' }),
    makeGoodJob({ url: 'https://www.zhipin.com/job_detail/CD_03.html', domJobId: 'CD_03', company: '冷却测试三' })
  ];

  // A. 冷却刚进入即暂停并立刻恢复：两次发送间隔必须 >= 完整缩放冷却窗口（40s * 0.005 = 200ms）
  let pausedOnFirstCooldown = false;
  let resumedCooldownSeen = false;
  const harness = await createExecutorTestHarness({
    batches: [jobs.slice(0, 2)],
    execConfig: {
      minIntervalSec: 40,
      maxIntervalSec: 40
    },
    behavior: {
      timings: { cooldownScale: 0.005, countdownTickMs: 20 },
      onSnapshot: (snap, ctrls) => {
        if (!pausedOnFirstCooldown && snap.status === EXEC_STATUS.COOLDOWN) {
          pausedOnFirstCooldown = true;
          ctrls.executor.pause('模拟冷却开始 10ms 后误触暂停');
        } else if (pausedOnFirstCooldown && snap.status === EXEC_STATUS.COOLDOWN && snap.cooldown?.remainingMs > 0) {
          resumedCooldownSeen = true;
        }
      }
    }
  });

  await harness.executor.start();
  await harness.executor.waitForIdle();
  assert.equal(harness.executor.getSnapshot().status, EXEC_STATUS.PAUSED);
  assert.equal(harness.getCounts().greetClickCount, 1);
  assert.ok(harness.executor.cooldownDeadlineAt > Date.now(), '暂停时必须保留尚未到期的冷却截止时间戳');

  // 立即恢复：绝不能跳过剩余冷却直接发送第 2 个岗位
  const resumeStart = Date.now();
  const resumeRes = await harness.executor.resume();
  assert.equal(resumeRes.ok, true);
  await harness.executor.waitForIdle();

  const logs = await harness.storage.getLogs();
  const sentLogs = logs
    .filter((l) => l.event === 'greet_sent')
    .sort((a, b) => a.timestamp - b.timestamp);
  assert.equal(sentLogs.length, 2);
  const gapMs = sentLogs[1].timestamp - sentLogs[0].timestamp;
  assert.equal(resumedCooldownSeen, true, '恢复后必须继续进入剩余冷却倒计时');
  assert.ok(
    gapMs >= 180,
    `恢复后两次打招呼间隔不得小于剩余冷却保护窗口（实际 ${gapMs}ms，预期 >= 180ms；恢复后耗时 ${Date.now() - resumeStart}ms）`
  );
  assert.equal(harness.executor.cooldownDeadlineAt, 0, '任务完成后应清空待续冷却时间戳');

  // B. 若暂停时长已经超过原冷却截止时间，恢复时应直接续跑而不额外等待
  let pausedOnceB = false;
  const harnessExpired = await createExecutorTestHarness({
    batches: [[jobs[0], jobs[2]]],
    execConfig: { minIntervalSec: 40, maxIntervalSec: 40 },
    behavior: {
      timings: { cooldownScale: 0.005, countdownTickMs: 20 },
      onSnapshot: (snap, ctrls) => {
        if (!pausedOnceB && snap.status === EXEC_STATUS.COOLDOWN) {
          pausedOnceB = true;
          ctrls.executor.pause('模拟长时暂停');
        }
      }
    }
  });
  await harnessExpired.executor.start();
  await harnessExpired.executor.waitForIdle();
  // 人为将截止时间拨至过去，模拟用户已暂停超过冷却时长
  harnessExpired.executor.cooldownDeadlineAt = Date.now() - 5000;
  let extraCooldownOnResume = false;
  const origEmit = harnessExpired.executor._emitUpdate.bind(harnessExpired.executor);
  harnessExpired.executor._emitUpdate = () => {
    if (
      harnessExpired.executor.status === EXEC_STATUS.COOLDOWN &&
      harnessExpired.executor.sessionSentCount === 1
    ) {
      extraCooldownOnResume = true;
    }
    origEmit();
  };
  await harnessExpired.executor.resume();
  await harnessExpired.executor.waitForIdle();
  assert.equal(extraCooldownOnResume, false, '暂停时长已超过冷却截止时间时，恢复不应重复等待');
  assert.equal(harnessExpired.getCounts().greetClickCount, 2);
});

test('74. 仅导出今日日志：后台按本地自然日筛选、全量向后兼容与侧边栏导出契约校验', async () => {
  const storage = createStorageAdapter(createMemoryStorageArea());
  const now = new Date(2026, 11, 30, 15, 30, 0).getTime();
  const yesterday = new Date(2026, 11, 29, 16, 40, 0).getTime();
  const todayEarly = new Date(2026, 11, 30, 9, 15, 0).getTime();
  const todayLate = new Date(2026, 11, 30, 15, 29, 0).getTime();

  await storage.saveLogs([
    { id: 'l1', timestamp: yesterday, level: 'info', event: 'greet_sent', title: '昨日岗位' },
    { id: 'l2', timestamp: todayEarly, level: 'warn', event: 'breaker_tab_hidden', title: '今日告警' },
    { id: 'l3', timestamp: todayLate, level: 'info', event: 'greet_sent', title: '今日岗位' }
  ]);

  const controller = createBackgroundController({ storage, nowFn: () => now });

  // 1. 不传 todayOnly 时保持全量导出向后兼容（倒序）
  const allRes = await controller.handleMessage(createMessage(MSG.GET_LOGS, { level: 'all' }));
  assert.equal(allRes.ok, true);
  assert.equal(allRes.data.total, 3);
  assert.deepEqual(allRes.data.logs.map((item) => item.id), ['l3', 'l2', 'l1']);

  // 2. 传 todayOnly: true 仅返回当日日志，并附带 scope/date/allTotal 元信息
  const todayRes = await controller.handleMessage(
    createMessage(MSG.GET_LOGS, { level: 'all', todayOnly: true })
  );
  assert.equal(todayRes.ok, true);
  assert.equal(todayRes.data.scope, 'today');
  assert.equal(todayRes.data.date, '2026-12-30');
  assert.equal(todayRes.data.total, 2);
  assert.equal(todayRes.data.allTotal, 3);
  assert.deepEqual(todayRes.data.logs.map((item) => item.id), ['l3', 'l2']);

  // 3. todayOnly 与 level / limit 组合筛选正常
  const todayWarnRes = await controller.handleMessage(
    createMessage(MSG.GET_LOGS, { level: 'warn', todayOnly: true })
  );
  assert.equal(todayWarnRes.ok, true);
  assert.equal(todayWarnRes.data.total, 2);
  assert.deepEqual(todayWarnRes.data.logs.map((item) => item.id), ['l2']);

  // 4. 指定 date 无记录时安全返回空列表
  const emptyDayRes = await controller.handleMessage(
    createMessage(MSG.GET_LOGS, { level: 'all', date: '2026-12-31' })
  );
  assert.equal(emptyDayRes.ok, true);
  assert.equal(emptyDayRes.data.total, 0);
  assert.deepEqual(emptyDayRes.data.logs, []);

  // 5. 今日导出文件固定归档至 boss-job-assistant-logs/boss-job-assistant-logs-today-YYYY-MM-DD_HH-mm-ss.json
  const downloadCalls = [];
  const out = await downloadJsonFile({
    data: {
      exportedAt: now,
      scope: 'today',
      date: todayRes.data.date,
      total: todayRes.data.logs.length,
      logs: todayRes.data.logs
    },
    subfolder: 'boss-job-assistant-logs',
    filenamePrefix: 'boss-job-assistant-logs-today',
    now,
    downloadsApi: {
      download: async (opts) => {
        downloadCalls.push(opts);
        return 1;
      }
    }
  });
  assert.equal(out.usedDownloadsApi, true);
  assert.equal(out.filename, 'boss-job-assistant-logs/boss-job-assistant-logs-today-2026-12-30_15-30-00.json');
  assert.equal(downloadCalls.length, 1);

  // 6. 侧边栏 HTML / CSS / JS 结构、首次必读锁定清单与按钮事件契约校验
  const panelHtml = readFileSync(new URL('../src/sidepanel/panel.html', import.meta.url), 'utf8');
  const panelCss = readFileSync(new URL('../src/sidepanel/panel.css', import.meta.url), 'utf8');
  const panelJs = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.ok(panelHtml.includes('id="btn-export-today-logs"'), 'panel.html 必须包含仅导出今日按钮');
  assert.ok(panelHtml.includes('id="btn-export-logs"'), 'panel.html 必须保留导出全部日志按钮');
  assert.match(panelCss, /\.log-export-row\s*\{/);
  assert.match(panelJs, /btnExportTodayLogs:\s*document\.getElementById\('btn-export-today-logs'\)/);
  assert.match(panelJs, /els\.btnExportTodayLogs,/);
  assert.match(panelJs, /filenamePrefix:\s*todayOnly[\s\S]*?'boss-job-assistant-logs-today'/);
  assert.match(panelJs, /els\.btnExportTodayLogs\?\.addEventListener\('click',\s*handleExportTodayLogs\)/);
});

test('75. BOSS 150份上限弹窗、120份剩余额度提醒弹窗/Toast 精准识别与执行器熔断闭环', async () => {
  // A. 复现 150 份真实截图弹窗：自定义类名（不在预设 modal 容器清单中）且页面同时存在正常职位列表与详情
  const jobList = new MiniElement('div', {
    classes: ['rec-job-list'],
    children: [
      new MiniElement('div', { classes: ['job-card-box'], text: 'AI开发工程师 飞络信息' })
    ]
  });
  const detailBox = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('div', {
        classes: ['desc'],
        // 职位描述里故意包含风控/上限字样，验证绝不误报
        text: '负责反作弊系统研发，处理操作过于频繁、安全验证与今日沟通已达上限告警策略。'
      }),
      new MiniElement('div', {
        classes: ['job-detail-op'],
        children: [new MiniElement('a', { classes: ['op-btn', 'op-btn-chat'], text: '立即沟通' })]
      })
    ]
  });
  const normalToast = new MiniElement('div', {
    classes: ['boss-toast'],
    text: '收藏成功'
  });

  // 仅存在职位描述+普通 Toast 时不得误判阻断
  const envClean = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/jobs',
    bodyChildren: [jobList, detailBox, normalToast]
  });
  assert.equal(detectRiskOrBlocker(envClean.doc, envClean.win).blocked, false);

  // 出现 150 份上限零 class 依赖弹窗 -> 精准识别为 communication_limit
  const limitPopup = new MiniElement('div', {
    classes: ['custom-vue-alert-wrap'],
    children: [
      new MiniElement('div', { classes: ['alert-title'], text: '您已达到沟通上限' }),
      new MiniElement('div', {
        classes: ['alert-content'],
        text: '您今天已与150位BOSS沟通，休息一下，明天再来吧~'
      }),
      new MiniElement('button', { classes: ['alert-ok'], text: '确定' })
    ]
  });
  const envLimit = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/jobs',
    bodyChildren: [jobList, detailBox, limitPopup]
  });
  const limitRisk = detectRiskOrBlocker(envLimit.doc, envLimit.win);
  assert.equal(limitRisk.blocked, true);
  assert.equal(limitRisk.kind, 'communication_limit');
  assert.match(limitRisk.detail, /您已达到沟通上限/);

  // B. 120 份节点剩余额度提醒弹窗（自定义类名）-> 精准识别为 communication_quota_warning
  const quotaPopup = new MiniElement('div', {
    classes: ['custom-quota-tip'],
    children: [
      new MiniElement('div', { text: '温馨提示' }),
      new MiniElement('div', { text: '您今天已与120位BOSS沟通，还剩30位BOSS可沟通' }),
      new MiniElement('button', { text: '确定' })
    ]
  });
  const envQuota = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/jobs',
    bodyChildren: [jobList, detailBox, quotaPopup]
  });
  const quotaRisk = detectRiskOrBlocker(envQuota.doc, envQuota.win);
  assert.equal(quotaRisk.blocked, true);
  assert.equal(quotaRisk.kind, 'communication_quota_warning');
  assert.match(quotaRisk.detail, /还剩30位BOSS可沟通/);

  // C. Toast 轻提示形式触发上限 / 额度提醒同样可检出，且诊断快照保留 visibleToastSnippets
  const limitToast = new MiniElement('div', {
    classes: ['boss-toast'],
    text: '今日还剩30次沟通机会，请合理安排'
  });
  const envToast = createMiniDocument({
    url: 'https://www.zhipin.com/web/geek/jobs',
    bodyChildren: [jobList, detailBox, limitToast]
  });
  const toastRisk = detectRiskOrBlocker(envToast.doc, envToast.win);
  assert.equal(toastRisk.blocked, true);
  assert.equal(toastRisk.kind, 'communication_quota_warning');
  const diag = collectDomDiagnostics(envToast.doc, envToast.win);
  assert.ok(Array.isArray(diag.visibleToastSnippets) && diag.visibleToastSnippets.length === 1);

  // D. AutoExecutor 点击「立即沟通」后若出现 150 上限或 120 额度提醒，应精准熔断并标 failed（绝不标 unknown_result）
  const waitForBlocked = async (exec, maxMs = 1500) => {
    const start = Date.now();
    while (exec.status !== EXEC_STATUS.BLOCKED && Date.now() - start < maxMs) {
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  const harnessLimit = await createExecutorTestHarness({
    batches: [
      [
        makeGoodJob({
          url: 'https://www.zhipin.com/job_detail/BOSS_LIMIT_150.html',
          domJobId: 'BOSS_LIMIT_150',
          title: 'AI开发工程师（python）',
          company: '飞络信息',
          cityRaw: '杭州'
        })
      ]
    ],
    behavior: {
      triggerRiskOnGreet: {
        blocked: true,
        kind: 'communication_limit',
        message: '检测到 BOSS 直聘提示「今日沟通已达上限」：您已达到沟通上限',
        detail: '您已达到沟通上限 您今天已与150位BOSS沟通，休息一下，明天再来吧~'
      }
    }
  });

  await harnessLimit.executor.start();
  await waitForBlocked(harnessLimit.executor);
  assert.equal(harnessLimit.executor.status, EXEC_STATUS.BLOCKED);
  assert.equal(harnessLimit.executor.blocker?.kind, 'communication_limit');
  const limitRec = Object.values(await harnessLimit.storage.getRecordsMap())[0];
  assert.equal(limitRec?.status, JOB_STATUS.FAILED);
  const limitLogs = await harnessLimit.storage.getLogs();
  const limitBreakerLog = limitLogs.find((l) => l.event === 'breaker_communication_limit');
  assert.ok(limitBreakerLog, '必须写入 breaker_communication_limit 事件日志');
  assert.match(limitBreakerLog.detail?.blockerText || '', /您今天已与150位BOSS沟通/);

  const harnessQuota = await createExecutorTestHarness({
    batches: [
      [
        makeGoodJob({
          url: 'https://www.zhipin.com/job_detail/BOSS_QUOTA_120.html',
          domJobId: 'BOSS_QUOTA_120',
          title: 'AI开发工程师',
          company: '北京瑞风协同',
          cityRaw: '杭州'
        })
      ]
    ],
    behavior: {
      triggerRiskOnGreet: {
        blocked: true,
        kind: 'communication_quota_warning',
        message: '检测到 BOSS 直聘剩余沟通额度提醒：您今天已与120位BOSS沟通，还剩30位BOSS可沟通',
        detail: '您今天已与120位BOSS沟通，还剩30位BOSS可沟通'
      }
    }
  });

  await harnessQuota.executor.start();
  await waitForBlocked(harnessQuota.executor);
  assert.equal(harnessQuota.executor.status, EXEC_STATUS.BLOCKED);
  assert.equal(harnessQuota.executor.blocker?.kind, 'communication_quota_warning');
  const quotaRec = Object.values(await harnessQuota.storage.getRecordsMap())[0];
  assert.equal(quotaRec?.status, JOB_STATUS.FAILED);
  const quotaLogs = await harnessQuota.storage.getLogs();
  const quotaBreakerLog = quotaLogs.find((l) => l.event === 'breaker_communication_quota_warning');
  assert.ok(quotaBreakerLog, '必须写入 breaker_communication_quota_warning 事件日志');
  assert.equal(quotaBreakerLog.level, 'warn');
});

test('76. inspectActionButton 兼容 is-disabled 禁用态，以及大模型/人工智能岗位别名补全', () => {
  // A. BOSS Vue 禁用类 op-btn op-btn-chat is-disabled 必须判为 disabled
  const disabledDetail = new MiniElement('div', {
    classes: ['job-detail-box'],
    children: [
      new MiniElement('div', {
        classes: ['job-detail-op'],
        children: [
          new MiniElement('a', { classes: ['op-btn', 'op-btn-chat', 'is-disabled'], text: '立即沟通' }),
          new MiniElement('a', { classes: ['op-btn', 'op-btn-like'], text: '收藏' })
        ]
      })
    ]
  });
  const envDisabled = createMiniDocument({ bodyChildren: [disabledDetail] });
  assert.equal(inspectActionButton(envDisabled.doc, envDisabled.win).status, 'disabled');

  // B. 岗位别名补充验证：大模型应用工程师、AI 大模型应用工程师、人工智能开发工程师均命中「大模型工程师」
  const profile = makeBaseProfile({ targetPositions: ['大模型工程师'], targetCities: [] });
  for (const title of ['大模型应用工程师', 'AI 大模型应用工程师', 'AI模型应用工程师', '人工智能开发工程师', '人工智能开发（大模型方向）']) {
    const res = evaluateJob(
      makeGoodJob({ title, cityRaw: '上海', description: '负责大模型应用开发，熟悉 Python 和 RAG' }),
      profile,
      DEFAULT_RULES,
      {}
    );
    assert.equal(res.eligibleForAuto, true, `岗位「${title}」应命中大模型工程师别名并允许自动沟通`);
  }
});

test('77. 导出日志可读时间格式（YYYY-MM-DD HH:mm:ss）、时间解析兼容与前端今日兜底过滤', async () => {
  const sampleMs = new Date(2026, 11, 31, 15, 22, 8).getTime();
  const formatted = formatLocalDateTime(sampleMs);
  assert.equal(formatted, '2026-12-31 15:22:08');

  // 1. parseTimestampMs 同时兼容毫秒数字与本地可读时间字符串，往返一致
  assert.equal(parseTimestampMs(sampleMs), sampleMs);
  assert.equal(parseTimestampMs('2026-12-31 15:22:08'), sampleMs);
  assert.equal(formatLocalDate('2026-12-31 15:22:08'), '2026-12-31');
  assert.equal(formatLocalDateTime('2026-12-31 15:22:08'), '2026-12-31 15:22:08');

  // 2. formatLogEntryForExport 将 timestamp 转为可读时间并置顶，同时保留其余字段且不产生重复 time 键
  const exported = formatLogEntryForExport({
    company: '飞络信息',
    detail: { cardCount: 195 },
    event: 'breaker_communication_limit',
    id: 'log_1',
    jobKey: 'job:abc',
    level: 'error',
    reason: '今日沟通已达上限',
    score: 90,
    sessionId: 'sess_1',
    status: 'blocked',
    timestamp: sampleMs,
    time: 'should_not_duplicate',
    title: 'AI开发工程师'
  });
  assert.equal(Object.keys(exported)[0], 'timestamp');
  assert.equal(exported.timestamp, '2026-12-31 15:22:08');
  assert.equal('time' in exported, false);
  assert.equal(exported.company, '飞络信息');
  assert.deepEqual(exported.detail, { cardCount: 195 });

  // 3. pruneExpiredLogs 兼容可读时间字符串与数字时间戳，不会误删近期日志
  const storage = createStorageAdapter(createMemoryStorageArea());
  const now = Date.now();
  const recentReadable = formatLocalDateTime(now - 3600_000);
  const expiredReadable = formatLocalDateTime(now - 30 * 86400_000);
  await storage.saveLogs([
    { id: 'old_readable', timestamp: expiredReadable, level: 'info', event: 'greet_sent' },
    { id: 'new_readable', timestamp: recentReadable, level: 'info', event: 'greet_sent' },
    { id: 'new_num', timestamp: now - 1000, level: 'info', event: 'greet_sent' }
  ]);
  const kept = await storage.pruneExpiredLogs(14);
  assert.deepEqual(kept.map((x) => x.id), ['new_readable', 'new_num']);

  // 4. panel.js 导出契约：使用 formatLocalDateTime(now) 与 formatLogEntryForExport，且 todayOnly 具备前端二次按日兜底过滤
  const panelJs = readFileSync(new URL('../src/sidepanel/panel.js', import.meta.url), 'utf8');
  assert.match(panelJs, /const scopedLogs = todayOnly\s*\?\s*rawLogs\.filter\(/);
  assert.match(panelJs, /const formattedLogs = scopedLogs\.map\(\(item\) => formatLogEntryForExport\(item\)\);/);
  assert.match(panelJs, /const exportedAtText = formatLocalDateTime\(now\);/);
  assert.match(panelJs, /exportedAt:\s*exportedAtText/);
});
