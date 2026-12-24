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
  外包: ['外包', '驻场', 'OD', '人力外包', '项目外包', '外派', '劳务派遣', '派遣'],
  远程: ['远程', '居家办公', 'Remote', '线上办公', '全远程']
});

/** 常见省份 / 大区 / 海外 -> 代表城市展开映射（用于排除城市按大区/省份自动命中） */
export const REGION_CITY_EXPANSION = Object.freeze({
  新疆: ['新疆', '乌鲁木齐', '克拉玛依', '吐鲁番', '哈密', '昌吉', '库尔勒', '阿克苏', '喀什', '伊宁', '石河子'],
  西藏: ['西藏', '拉萨', '日喀则', '林芝', '昌都', '山南', '那曲'],
  青海: ['青海', '西宁', '海东', '格尔木', '德令哈'],
  甘肃: ['甘肃', '兰州', '天水', '白银', '酒泉', '嘉峪关', '张掖', '武威', '庆阳', '平凉', '定西'],
  宁夏: ['宁夏', '银川', '石嘴山', '吴忠', '固原', '中卫'],
  内蒙古: ['内蒙古', '呼和浩特', '包头', '鄂尔多斯', '赤峰', '通辽', '呼伦贝尔', '乌海'],
  东北: ['东北', '沈阳', '大连', '鞍山', '抚顺', '本溪', '丹东', '锦州', '长春', '吉林', '四平', '延吉', '哈尔滨', '齐齐哈尔', '大庆', '牡丹江', '佳木斯'],
  黑龙江: ['黑龙江', '哈尔滨', '齐齐哈尔', '大庆', '牡丹江', '佳木斯', '绥化', '鸡西', '鹤岗'],
  吉林: ['吉林', '长春', '四平', '通化', '白城', '松原', '延吉', '延边'],
  辽宁: ['辽宁', '沈阳', '大连', '鞍山', '抚顺', '本溪', '丹东', '锦州', '营口', '盘锦', '葫芦岛'],
  河北: ['河北', '石家庄', '唐山', '秦皇岛', '邯郸', '邢台', '保定', '张家口', '承德', '沧州', '廊坊', '衡水'],
  山西: ['山西', '太原', '大同', '阳泉', '长治', '晋城', '运城', '临汾', '吕梁', '晋中'],
  陕西: ['陕西', '西安', '咸阳', '宝鸡', '渭南', '延安', '汉中', '榆林', '安康'],
  河南: ['河南', '郑州', '洛阳', '开封', '新乡', '安阳', '焦作', '南阳', '商丘', '许昌', '平顶山', '信阳'],
  山东: ['山东', '济南', '青岛', '烟台', '潍坊', '淄博', '临沂', '济宁', '威海', '泰安', '德州', '聊城', '滨州', '东营', '枣庄', '日照', '菏泽'],
  江苏: ['江苏', '南京', '苏州', '无锡', '常州', '南通', '扬州', '徐州', '镇江', '泰州', '盐城', '连云港', '淮安', '宿迁', '昆山'],
  浙江: ['浙江', '杭州', '宁波', '温州', '嘉兴', '湖州', '绍兴', '金华', '义乌', '台州', '衢州', '舟山', '丽水'],
  安徽: ['安徽', '合肥', '芜湖', '蚌埠', '淮南', '马鞍山', '安庆', '滁州', '阜阳', '宿州', '六安', '亳州', '宣城', '黄山'],
  福建: ['福建', '福州', '厦门', '泉州', '漳州', '莆田', '宁德', '龙岩', '三明', '南平'],
  江西: ['江西', '南昌', '赣州', '九江', '上饶', '宜春', '吉安', '抚州', '景德镇', '萍乡', '新余'],
  湖北: ['湖北', '武汉', '宜昌', '襄阳', '荆州', '黄石', '十堰', '孝感', '黄冈', '荆门', '咸宁', '恩施'],
  湖南: ['湖南', '长沙', '株洲', '湘潭', '衡阳', '岳阳', '常德', '郴州', '邵阳', '益阳', '永州', '怀化', '张家界'],
  广东: ['广东', '广州', '深圳', '佛山', '东莞', '珠海', '中山', '惠州', '江门', '湛江', '汕头', '肇庆', '清远', '揭阳', '茂名', '韶关', '梅州'],
  广西: ['广西', '南宁', '柳州', '桂林', '北海', '玉林', '百色', '钦州', '贵港', '梧州'],
  海南: ['海南', '海口', '三亚', '儋州', '琼海', '文昌'],
  四川: ['四川', '成都', '绵阳', '德阳', '宜宾', '泸州', '南充', '乐山', '达州', '眉山', '内江', '自贡', '攀枝花'],
  贵州: ['贵州', '贵阳', '遵义', '六盘水', '安顺', '毕节', '铜仁', '凯里'],
  云南: ['云南', '昆明', '曲靖', '玉溪', '大理', '丽江', '保山', '昭通', '西双版纳'],
  港澳台: ['香港', '澳门', '台湾', '台北', '高雄', '台中', '新竹'],
  海外: ['海外', '国外', '境外', '新加坡', '日本', '东京', '大阪', '韩国', '首尔', '美国', '旧金山', '硅谷', '纽约', '西雅图', '英国', '伦敦', '德国', '柏林', '法国', '巴黎', '澳大利亚', '悉尼', '墨尔本', '加拿大', '多伦多', '温哥华', '迪拜', '阿联酋', '马来西亚', '吉隆坡', '越南', '泰国', '曼谷', '印尼', '雅加达', '菲律宾', '欧美', '东南亚', '中东', '非洲']
});

/** 将工作方式输入词（如「劳务派遣」「驻场」「居家办公」）规整为标准工作方式键（如「外包」「远程」） */
export function resolveWorkModeCanonical(rawMode) {
  const cleaned = String(rawMode || '').trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  for (const [canonical, keywords] of Object.entries(WORK_MODE_KEYWORDS)) {
    if (canonical.toLowerCase() === lower || keywords.some((kw) => kw.toLowerCase() === lower)) {
      return canonical;
    }
  }
  return cleaned;
}

/** 展开排除城市列表（含省份/大区代表城市），返回 Map<标准城市名, 触发来源标签> */
export function expandExcludedCitiesMap(rawCities = [], customCityAliases = {}) {
  const result = new Map();
  const list = Array.isArray(rawCities) ? rawCities : [];
  for (const raw of list) {
    const cleaned = String(raw || '').trim();
    if (!cleaned) continue;
    const regionKey = cleaned
      .replace(/(?:维吾尔自治区|回族自治区|壮族自治区|自治区|特别行政区|省|地区)$/, '')
      .trim();
    const regionCities = REGION_CITY_EXPANSION[cleaned] || REGION_CITY_EXPANSION[regionKey];
    if (regionCities) {
      for (const c of regionCities) {
        const normC = normalizeCityName(c, customCityAliases);
        if (normC && !result.has(normC)) {
          result.set(normC, cleaned);
        }
      }
    }
    const normSingle = normalizeCityName(cleaned, customCityAliases);
    if (normSingle && !result.has(normSingle)) {
      result.set(normSingle, cleaned);
    }
  }
  return result;
}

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
