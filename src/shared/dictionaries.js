/**
 * 本地规则词典（纯静态、可解释、零 AI）
 * 覆盖：城市规范化、学历层级、岗位别名、技能别名、工作方式关键词
 */

/** 常见城市规范化映射（去除 市/省/区 后缀并统一别名） */
export const CITY_ALIASES = Object.freeze({
  北京: ['北京市', '帝都'],
  上海: ['上海市', '魔都'],
  深圳: ['深圳市', '鹏城'],
  广州: ['广州市', '羊城'],
  杭州: ['杭州市'],
  成都: ['成都市', '蓉城'],
  南京: ['南京市'],
  武汉: ['武汉市'],
  西安: ['西安市'],
  苏州: ['苏州市'],
  重庆: ['重庆市'],
  天津: ['天津市'],
  郑州: ['郑州市'],
  长沙: ['长沙市'],
  合肥: ['合肥市'],
  厦门: ['厦门市'],
  青岛: ['青岛市'],
  宁波: ['宁波市'],
  无锡: ['无锡市'],
  福州: ['福州市'],
  大连: ['大连市'],
  珠海: ['珠海市'],
  佛山: ['佛山市'],
  东莞: ['东莞市'],
  济南: ['济南市'],
  沈阳: ['沈阳市'],
  昆明: ['昆明市'],
  哈尔滨: ['哈尔滨市'],
  长春: ['长春市'],
  石家庄: ['石家庄市'],
  太原: ['太原市'],
  南昌: ['南昌市'],
  南宁: ['南宁市'],
  贵阳: ['贵阳市'],
  海口: ['海口市'],
  香港: ['香港特别行政区'],
  远程: ['全国', '不限城市', '居家办公', '远程办公', 'Remote']
});

/** 学历文本 -> 标准层级 key（对应 constants.js EDUCATION_LEVELS） */
export const EDUCATION_ALIASES = Object.freeze([
  { key: 'doctor', patterns: ['博士', 'PhD', 'Ph.D', '博士研究生'] },
  { key: 'master', patterns: ['硕士', '研究生', '硕士研究生', 'Master', '研一', '研二'] },
  { key: 'bachelor', patterns: ['本科', '学士', '全日制本科', '统招本科', '一本', '二本', '985', '211'] },
  { key: 'associate', patterns: ['大专', '专科', '高职'] },
  { key: 'technical', patterns: ['中专', '中技', '技校', '职高'] },
  { key: 'high_school', patterns: ['高中'] }
]);

/** 常见岗位别名词典（规范名 -> 别名列表） */
export const POSITION_ALIASES = Object.freeze({
  'AI算法工程师': ['算法工程师', '人工智能算法', '大模型算法', 'LLM算法', '多模态算法', '深度学习算法', '机器学习算法', 'AI研发'],
  '大模型工程师': ['LLM工程师', '大模型应用开发', 'AI应用工程师', 'Agent工程师', 'AIGC工程师', 'RAG工程师'],
  '前端开发工程师': ['前端工程师', 'Web前端', '前端开发', 'Frontend', 'Front-end', 'H5开发'],
  '后端开发工程师': ['后端工程师', '服务端开发', '后台开发', 'Backend', 'Back-end', 'Java开发', 'Go开发', 'Python后端'],
  '全栈工程师': ['全栈开发', 'Fullstack', 'Full-stack'],
  '数据分析师': ['商业分析', '数据运营', 'BI分析师'],
  '数据工程师': ['大数据开发', '数仓工程师', 'ETL开发'],
  '测试工程师': ['软件测试', '测试开发', 'QA工程师', '自动化测试'],
  '运维工程师': ['DevOps', 'SRE', '云原生运维', '系统运维'],
  '产品经理': ['AI产品经理', 'B端产品经理', 'C端产品经理', '策略产品经理', '数据产品经理'],
  'UI设计师': ['交互设计师', 'UX设计师', '视觉设计师', '产品设计师'],
  '嵌入式工程师': ['嵌入式开发', '单片机开发', '固件工程师', '驱动开发'],
  'Android开发': ['安卓开发', 'Android工程师'],
  'iOS开发': ['iOS工程师', '苹果开发'],
  'Java开发工程师': ['Java工程师', 'Java后端', 'Java开发'],
  'Python开发工程师': ['Python工程师', 'Python开发']
});

/** 常见技能别名词典（规范名 -> 别名列表，严格配合词边界匹配） */
export const SKILL_ALIASES = Object.freeze({
  JavaScript: ['JS', 'ECMAScript', 'ES6'],
  TypeScript: ['TS'],
  Python: ['Python3'],
  Java: ['JDK', 'JVM'],
  Go: ['Golang'],
  'C++': ['CPP'],
  'C#': ['CSharp'],
  Vue: ['Vue.js', 'Vue2', 'Vue3', 'Vuejs'],
  React: ['React.js', 'ReactJS'],
  'Node.js': ['NodeJS', 'Node'],
  'Next.js': ['NextJS'],
  SpringBoot: ['Spring Boot', 'SpringCloud', 'Spring Cloud'],
  PyTorch: ['Torch'],
  TensorFlow: ['TF'],
  大模型: ['LLM', 'Large Language Model', '大语言模型', 'AIGC'],
  多模态: ['VLM', 'Multimodal', '图文多模态'],
  RAG: ['检索增强', '知识库问答'],
  Agent: ['智能体', 'AI Agent', 'Multi-Agent'],
  LoRA: ['QLoRA', 'PEFT', '模型微调', 'SFT'],
  NLP: ['自然语言处理'],
  CV: ['计算机视觉', '图像算法', '目标检测'],
  Transformers: ['HuggingFace', 'Hugging Face'],
  vLLM: ['TensorRT-LLM', 'SGLang', '推理加速'],
  Docker: ['容器化'],
  Kubernetes: ['K8s', 'K8S'],
  MySQL: ['MariaDB'],
  PostgreSQL: ['Postgres', 'PG'],
  Redis: ['缓存'],
  Linux: ['Ubuntu', 'CentOS', 'Shell'],
  Git: ['GitHub', 'GitLab'],
  SQL: ['MySQL', 'PostgreSQL', 'HiveSQL']
});

/** 常见工作方式/雇佣类型关键词 */
export const WORK_MODE_KEYWORDS = Object.freeze({
  实习: ['实习', '实习生', '在校生', '暑期实习', '日常实习'],
  兼职: ['兼职', '小时工', '日结', '灵活就业'],
  外包: ['外包', '驻场', 'OD', '人力外包', '项目外包', '外派'],
  远程: ['远程', '居家办公', 'Remote', '线上办公', '全远程']
});

/** 合并内置别名与用户自定义别名，返回标准名 -> 去重扩展词数组 */
export function buildAliasLookup(builtinMap, customMap = {}) {
  const merged = {};
  for (const [canonical, aliases] of Object.entries(builtinMap || {})) {
    merged[canonical] = [...new Set([canonical, ...(aliases || [])])];
  }
  for (const [canonical, aliases] of Object.entries(customMap || {})) {
    const cleanCanonical = String(canonical || '').trim();
    if (!cleanCanonical) continue;
    const existing = merged[cleanCanonical] || [cleanCanonical];
    const extra = Array.isArray(aliases) ? aliases : String(aliases || '').split(/[,，、;]+/);
    merged[cleanCanonical] = [...new Set([...existing, cleanCanonical, ...extra.map((s) => s.trim()).filter(Boolean)])];
  }
  return merged;
}

/** 将单个术语展开为包含规范名和所有别名的数组 */
export function expandTermWithAliases(term, aliasLookup) {
  const clean = String(term || '').trim();
  if (!clean) return [];
  const lower = clean.toLowerCase();
  const result = new Set([clean]);

  for (const [canonical, variants] of Object.entries(aliasLookup || {})) {
    const hit =
      canonical.toLowerCase() === lower ||
      variants.some((v) => v.toLowerCase() === lower);
    if (hit) {
      result.add(canonical);
      for (const v of variants) result.add(v);
    }
  }
  return [...result];
}

/** 将原始城市字符串规整为标准城市名（如 "成都·武侯区·桂溪" -> "成都"） */
export function normalizeCityName(rawCity, customCityAliases = {}) {
  if (!rawCity) return '';
  const cleaned = String(rawCity).trim();
  if (!cleaned) return '';

  // 先取第一段（处理 "成都·武侯区·桂溪" / "北京-朝阳区" / "上海 浦东新区"）
  const primary = cleaned.split(/[·\-/\s,，]+/)[0].replace(/市$/, '').trim();
  const lookup = buildAliasLookup(CITY_ALIASES, customCityAliases);
  const lowerPrimary = primary.toLowerCase();
  const lowerFull = cleaned.toLowerCase();

  for (const [canonical, variants] of Object.entries(lookup)) {
    if (
      canonical.toLowerCase() === lowerPrimary ||
      variants.some((v) => v.toLowerCase() === lowerPrimary || v.toLowerCase() === lowerFull)
    ) {
      return canonical;
    }
  }
  return primary || cleaned;
}
