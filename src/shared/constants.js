/**
 * 全局常量、状态枚举、不可突破硬限制与默认配置
 * 纯原生 ESM，零外部依赖，兼容浏览器扩展与 Node.js 单测环境
 */

export const APP_VERSION = '1.1.0';

/** 允许运行的 BOSS 直聘域名后缀 */
export const ALLOWED_HOST_SUFFIXES = Object.freeze(['zhipin.com', 'boss.cn']);

/** chrome.storage.local 统一键名 */
export const STORAGE_KEYS = Object.freeze({
  PROFILE: 'bja_profile',
  RULES: 'bja_rules',
  EXEC_CONFIG: 'bja_exec_config',
  RECORDS: 'bja_records',
  LOGS: 'bja_logs',
  SESSION: 'bja_session',
  ONBOARDING: 'bja_onboarding'
});

/** 执行状态机 9 态 */
export const EXEC_STATUS = Object.freeze({
  IDLE: 'idle',
  SCANNING: 'scanning',
  RUNNING: 'running',
  COOLDOWN: 'cooldown',
  SCROLLING: 'scrolling',
  PAUSED: 'paused',
  BLOCKED: 'blocked',
  COMPLETED: 'completed',
  STOPPED: 'stopped'
});

export const EXEC_STATUS_LABELS = Object.freeze({
  [EXEC_STATUS.IDLE]: '待命',
  [EXEC_STATUS.SCANNING]: '扫描中',
  [EXEC_STATUS.RUNNING]: '自动执行中',
  [EXEC_STATUS.COOLDOWN]: '随机冷却中',
  [EXEC_STATUS.SCROLLING]: '滚动加载中',
  [EXEC_STATUS.PAUSED]: '已暂停',
  [EXEC_STATUS.BLOCKED]: '异常阻断',
  [EXEC_STATUS.COMPLETED]: '已完成',
  [EXEC_STATUS.STOPPED]: '已停止'
});

/** 职位评估与沟通台账全生命周期状态 */
export const JOB_STATUS = Object.freeze({
  READY: 'ready',
  CANDIDATE: 'candidate',
  NEEDS_CONFIRM: 'needs_confirm',
  SKIPPED: 'skipped',
  EXCLUDED: 'excluded',
  PARSE_FAILED: 'parse_failed',
  SENDING: 'sending',
  SENT: 'sent',
  REPLIED: 'replied',
  INTERVIEW: 'interview',
  REJECTED: 'rejected',
  FAILED: 'failed',
  UNKNOWN_RESULT: 'unknown_result',
  EXTERNAL_PROCESSED: 'external_processed'
});

export const JOB_STATUS_LABELS = Object.freeze({
  [JOB_STATUS.READY]: '可发送',
  [JOB_STATUS.CANDIDATE]: '候选',
  [JOB_STATUS.NEEDS_CONFIRM]: '待确认',
  [JOB_STATUS.SKIPPED]: '已跳过',
  [JOB_STATUS.EXCLUDED]: '已排除',
  [JOB_STATUS.PARSE_FAILED]: '解析失败',
  [JOB_STATUS.SENDING]: '发送中',
  [JOB_STATUS.SENT]: '已发送',
  [JOB_STATUS.REPLIED]: '已回复',
  [JOB_STATUS.INTERVIEW]: '约面试',
  [JOB_STATUS.REJECTED]: '不合适',
  [JOB_STATUS.FAILED]: '发送失败',
  [JOB_STATUS.UNKNOWN_RESULT]: '结果未知',
  [JOB_STATUS.EXTERNAL_PROCESSED]: '外部已处理'
});

/** 去重台账中禁止再次自动发送的阻断状态集合 */
export const BLOCKING_RECORD_STATUSES = Object.freeze([
  JOB_STATUS.SENDING,
  JOB_STATUS.SENT,
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW,
  JOB_STATUS.REJECTED,
  JOB_STATUS.UNKNOWN_RESULT,
  JOB_STATUS.EXTERNAL_PROCESSED
]);

/** 统计口径：有效已沟通基数（不含发送中/失败/结果未知/外部已处理） */
export const GREETED_BASE_STATUSES = Object.freeze([
  JOB_STATUS.SENT,
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW,
  JOB_STATUS.REJECTED
]);

/** 统计口径：计入回复率的状态集合（约面试归入已回复） */
export const REPLIED_STATUSES = Object.freeze([
  JOB_STATUS.REPLIED,
  JOB_STATUS.INTERVIEW
]);

/** BOSS 页面类型 */
export const PAGE_TYPES = Object.freeze({
  JOB_SEARCH: 'job_search',
  JOB_DETAIL: 'job_detail',
  CHAT: 'chat',
  LOGIN: 'login',
  UNSUPPORTED: 'unsupported'
});

/** 学历标准层级数值（用于有序比较，对应 dictionaries.js EDUCATION_ALIASES） */
export const EDUCATION_LEVELS = Object.freeze({
  unlimited: 0,
  high_school: 1,
  technical: 2,
  associate: 3,
  bachelor: 4,
  master: 5,
  doctor: 6
});

export const EDUCATION_LABELS = Object.freeze({
  unlimited: '不限',
  high_school: '高中',
  technical: '中专/中技',
  associate: '大专',
  bachelor: '本科',
  master: '硕士',
  doctor: '博士'
});

/** 不可突破的系统安全硬限制 */
export const HARD_LIMITS = Object.freeze({
  MIN_DAILY_LIMIT: 1,
  MAX_DAILY_LIMIT: 300,
  MIN_SESSION_LIMIT: 1,
  MAX_SESSION_LIMIT: 150,
  MIN_COOLDOWN_FLOOR_SEC: 20,
  MAX_COOLDOWN_CEIL_SEC: 300,
  MIN_EMPTY_SCROLLS: 1,
  MAX_EMPTY_SCROLLS: 15,
  MIN_PARSE_FAILURES: 2,
  MAX_PARSE_FAILURES: 15,
  MIN_CARD_SWITCH_DELAY_SEC: 0.5,
  MAX_CARD_SWITCH_DELAY_SEC: 10.0,
  MIN_DETAIL_SYNC_TIMEOUT_SEC: 3.0,
  MAX_DETAIL_SYNC_TIMEOUT_SEC: 20.0,
  MIN_MODAL_CONFIRM_TIMEOUT_SEC: 4.0,
  MAX_MODAL_CONFIRM_TIMEOUT_SEC: 20.0,
  MIN_SCROLL_WAIT_TIMEOUT_SEC: 2.0,
  MAX_SCROLL_WAIT_TIMEOUT_SEC: 15.0,
  MAX_CONSECUTIVE_EMPTY_SCROLLS: 5,
  MAX_CONSECUTIVE_PARSE_FAILURES: 5,
  MODAL_CONFIRM_TIMEOUT_MS: 6000,
  MODAL_CLOSE_TIMEOUT_MS: 3000,
  DETAIL_SYNC_TIMEOUT_MS: 5000,
  SCROLL_WAIT_TIMEOUT_MS: 4500,
  CARD_SWITCH_DELAY_MS: 800,
  URL_POLL_INTERVAL_MS: 800,
  SESSION_HEARTBEAT_MS: 15000,
  MAX_LOGS_COUNT: 1000,
  SESSION_LOCK_TTL_MS: 120000
});

/** 按钮语义黑名单：命中即绝对禁止自动点击 */
export const FORBIDDEN_ACTION_KEYWORDS = Object.freeze([
  '投递简历',
  '投递',
  '发送简历',
  '发简历',
  '申请职位',
  '立即申请',
  '申请',
  '上传简历',
  '上传附件',
  '附件简历',
  '修改简历',
  '编辑简历',
  '更新简历',
  '完善简历'
]);

/** 风控、验证码、沟通上限、登录失效等熔断关键词 */
export const RISK_CONTROL_KEYWORDS = Object.freeze([
  '安全验证',
  '行为验证',
  '滑块验证',
  '滑动验证',
  '拖动滑块',
  '点击验证',
  '人机验证',
  '验证码',
  '异常访问',
  '操作过于频繁',
  '操作频繁',
  '账号异常',
  '风险提示',
  '沟通已达上限',
  '今日沟通次数已达上限',
  '今日沟通已达上限',
  '沟通次数已用完',
  '开聊次数已达上限',
  '请先登录',
  '登录已过期',
  '登录失效',
  '扫码登录',
  '手机号登录',
  '完善在线简历',
  '请先完善简历'
]);

/** 默认求职条件 */
export const DEFAULT_PROFILE = Object.freeze({
  targetPositions: Object.freeze([]),
  targetCities: Object.freeze([]),
  allowRemote: false,
  minSalaryK: 0,
  maxSalaryK: 0,
  skills: Object.freeze([]),
  experienceYears: null,
  education: 'unlimited',
  notes: '',
  confirmed: false,
  version: 0,
  updatedAt: null
});

/** 默认匹配规则（6 维权重自动归一化，双阈值 55/70，完整度 70%） */
export const DEFAULT_RULES = Object.freeze({
  enableBuiltinPositionAliases: true,
  weights: Object.freeze({
    position: 20,
    city: 10,
    salary: 15,
    skills: 30,
    experience: 15,
    education: 10
  }),
  required: Object.freeze({
    position: true,
    city: false,
    salary: false,
    experience: false,
    education: false,
    skills: Object.freeze([]),
    strictMissing: true
  }),
  exclude: Object.freeze({
    titleKeywords: Object.freeze([]),
    companyKeywords: Object.freeze([]),
    descriptionKeywords: Object.freeze([]),
    cities: Object.freeze([]),
    workModes: Object.freeze(['兼职', '实习', '外包']),
    manualJobIds: Object.freeze([]),
    minSalaryFloorK: 0
  }),
  thresholds: Object.freeze({
    candidateMinScore: 55,
    autoSendMinScore: 70,
    minCompleteness: 70
  }),
  customAliases: Object.freeze({
    positions: Object.freeze({}),
    skills: Object.freeze({}),
    cities: Object.freeze({})
  })
});

/** 允许的界面主题偏好 */
export const UI_THEMES = Object.freeze(['light', 'dark', 'system']);

/** 默认执行配置（保守默认关闭总开关） */
export const DEFAULT_EXEC_CONFIG = Object.freeze({
  masterEnabled: false,
  riskAcknowledged: false,
  bossGreetingConfirmed: false,
  dailyLimit: 300,
  sessionLimit: 150,
  minIntervalSec: 40,
  maxIntervalSec: 80,
  maxEmptyScrolls: 5,
  cardSwitchDelaySec: 0.8,
  detailSyncTimeoutSec: 5.0,
  modalConfirmTimeoutSec: 6.0,
  scrollWaitTimeoutSec: 4.5,
  maxConsecutiveParseFailures: 5,
  onlyCompleteJobs: true,
  stopOnFailure: true,
  showPageBadges: true,
  confirmBeforeStart: true,
  autoDetectRepliesOnChat: true,
  logRetentionDays: 14,
  accountNote: '',
  uiTheme: 'light'
});
