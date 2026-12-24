// Local keyword evidence coverage, not an ATS score or a hiring probability.
// Read only the supported skill rows in knowledge-base section 5, never its search terms or prohibitions.
import { excludeReturnArrangements, assessEligibility } from './eligibility.mjs';
// Company values and "you will excel" are not the spreadsheet program.
const EXCEL = new RegExp(
  [
    '\\b(?:Microsoft|MS)\\s+(?:Office\\s+)?(?:Excel|EXCEL|excel)\\b',
    '(?<!\\b(?:Deliver|Engage|Innovate|Grow|Learn|Lead|Inspire|Achieve|Collaborate),?\\s+(?:and\\s+)?)\\b(?:Excel|EXCEL)\\b(?!\\s+(?:in|at|as)\\s+(?:an?|the|this|your|our|all|every)\\b)',
    '\\bexcel(?=\\s*(?:[,/]|\\band\\b|\\bor\\b)\\s*(?:[Pp]ower|[Ww]ord|SQL|sql|VBA|vba|[Tt]ableau|[Aa]ccess|[Pp]ython|[Mm]acros)\\b)',
    '(?<=\\b(?:SQL|sql|[Pp]ython|[Tt]ableau|[Pp]ower\\s?[Pp]oint|[Pp]ower\\s?BI|[Ww]ord)\\s*(?:[,/]|\\band\\b|\\bor\\b)\\s*)excel\\b'
  ].join('|')
);
const skills = [
  ['Python', /\bpython\b/i],
  ['SQL', /\bsql\b/i],
  ['MySQL', /\bmysql\b/i],
  ['PostgreSQL', /\bpostgres(?:ql)?\b/i],
  ['Excel', EXCEL],
  ['Tableau', /\btableau\b/i],
  ['Power BI', /\bpower\s*bi\b/i],
  ['pandas', /\bpandas\b/i],
  ['NumPy', /\bnumpy\b/i],
  ['C++', /\bc\+\+(?!\w)/i],
  ['C', /(?<![.'’&°-]|\b(?:Series|Class|Level|Grade|Section|Schedule)\s)\bC\b(?![+#'’&]|-(?:level|suite)\b)/],
  ['JavaScript', /\bjavascript\b/i],
  ['Node.js', /\bnode(?:\.js|js)?\b/i],
  ['Express', /\bexpress(?:\.js|js)?\b/i],
  ['EJS', /\bejs\b/i],
  ['HTML', /\bhtml5?\b/i],
  ['CSS', /\bcss3?\b/i],
  ['Git', /\bgit\b/i],
  ['Jira', /\bjira\b/i],
  ['React', /\breact(?:\.js|js)?\b/i],
  ['FastAPI', /\bfastapi\b/i],
  ['MongoDB', /\bmongodb\b/i],
  ['Java', /\bjava\b/i],
  ['TypeScript', /\btypescript\b/i],
  ['C#', /\bc#(?!\w)/i],
  ['Go', /\b(?:golang|go programming|go language)\b|\bGo(?=\s*[,/])/],
  ['AWS', /\baws\b|amazon web services/i],
  ['Azure', /\bazure\b/i],
  ['GCP', /\bgcp\b|google cloud/i],
  ['Docker', /\bdocker\b/i],
  ['Kubernetes', /\bkubernetes\b|\bk8s\b/i],
  ['Linux', /\blinux\b/i],
  ['CI/CD', /\bci\s*\/\s*cd\b|continuous (?:integration|delivery)/i],
  ['Spark', /\b(?:apache )?spark\b/i],
  ['Snowflake', /\bsnowflake\b/i],
  ['TensorFlow', /\btensorflow\b/i],
  ['PyTorch', /\bpytorch\b/i],
  ['R', /\bR(?=\s*[,/])|\bR programming\b/],
  ['SAS', /\bsas\b/i],
  ['Power Query', /\bpower query\b/i],
  ['VBA', /\bvba\b/i],
  ['SQL Server', /\bsql server\b|\bmssql\b/i],
  ['Spring', /\bspring (?:mvc|boot|security|framework)\b/i],
  ['Hibernate', /\bhibernate\b/i],
  ['JUnit', /\bjunit\b/i],
  ['Confluence', /\bconfluence\b/i],
  ['OAuth', /\boauth\b/i],
  ['J2EE/JEE', /\bj2ee\b|\bjee\b/i],
  ['Power Platform', /\bpower (?:platform|apps|automate)\b/i],
  ['REST API', /\brest(?:ful)? api/i],
  ['LLM', /\bllms?\b|large language model/i],
  ['LangChain', /\blangchain\b/i],
  ['RAG', /\brag\b|retrieval.augmented generation/i],
  ['Verilog', /\b(?:system)?verilog\b/i],
  ['VHDL', /\bvhdl\b/i],
  ['RTL 设计', /\brtl\b/i],
  ['FPGA', /\bfpgas?\b/i],
  ['UVM', /\buvm\b/i],
  [
    '模拟/混合信号电路',
    /\banalog(?:\/| and | or |-)?\s*(?:mixed[- ]signal|circuits?|design|layout|ic\b)|\bmixed[- ]signal\b|\bcircuit (?:design|analysis|theory)\b/i
  ],
  ['电路仿真工具', /\b(?:h|p|lt)?spice\b|\bcadence\b|\bvirtuoso\b|\bsynopsys\b/i],
  ['物理设计与时序', /\bphysical design\b|\bplace[- ]and[- ]route\b|\bstatic timing\b|\btiming closure\b/i],
  ['信号完整性与射频', /\bsignal integrity\b|\brf (?:design|engineering|circuits?|systems?|test\w*)\b/i],
  ['PCB 设计', /\bpcbs?\b|\baltium\b|\bschematic (?:design|capture)\b/i],
  ['实验室仪器', /\boscilloscopes?\b|\blogic analy[sz]ers?\b|\bspectrum analy[sz]ers?\b/i],
  ['RTOS', /\brtos\b/i],
  ['MATLAB', /\bmatlab\b|\bsimulink\b/i],
  ['CAD 制图', /\bautocad\b|\bsolidworks\b/i]
];
const experiences = [
  ['数据分析', /data analy(?:sis|tics)|business analy(?:sis|tics)|数据分析|销售\/KPI 分析/i, /工作数据分析/],
  ['数据清洗与标准化', /data (?:cleaning|cleansing|preparation|quality)|数据标准化|清洗/i, /工作数据分析|工作技术/],
  [
    '业务报表与看板',
    /dashboard|(?<!communication,?\s)reporting(?!\s+(?:to|segments?|lines?|structure|manager|relationships?)\b|,?\s+(?:and|or)\s+(?:communication|presentation))|business intelligence|数据看板|报告/i,
    /工作数据分析|工作技术/
  ],
  ['市场与业务分析', /market research|competitive analysis|market analysis|市场研究|竞争对手分析/i, /工作数据分析/],
  ['跨团队协作', /cross.functional|stakeholder|collaborat|跨部门沟通/i, /工作数据分析|测试与协作/],
  [
    'Web 应用项目',
    /web (?:application|development)|full.stack|(?:back|front).end(?!\s+(?:integration|design|rtl|asic|verification|module|physical))|web 项目|crud/i,
    /Web 项目/
  ],
  ['C/C++ 与面向对象项目', /object.oriented|\boop\b|\bstl\b|memory management|面向对象|资源管理/i, /C\/C\+\+/],
  ['测试与版本协作', /unit test|regression test|software test|version control|测试|\bgit\b/i, /测试与协作|当前 CMS/],
  ['机器学习研发', /machine learning|model training|deep learning|机器学习研发/i, /无已确认行/],
  ['云平台运维', /site reliability|production incident|cloud infrastructure/i, /无已确认行/]
];

export function buildResumeProfile(text = '', source = {}) {
  const lines = text
    .split(/\n|[;；]/)
    .map(s => s.trim())
    .filter(Boolean);
  const evidenceFor = pattern =>
    lines.find(line => {
      const hit = line.match(pattern);
      if (!hit) return false;
      const before = line.slice(Math.max(0, hit.index - 65), hit.index);
      return !/(?:\bno\b|\bwithout\b|\bnot\b|未掌握|无经验)[^,.;:]{0,60}$/i.test(before);
    });
  return {
    available: text.replace(/\s/g, '').length >= 40,
    source,
    fromResume: true,
    reason: '当前简历没有足够可提取文字，暂不评分；请上传文字版 PDF 或 Word。',
    technical: skills.map(([name, pattern]) => {
      const evidence = evidenceFor(pattern),
        hit = evidence?.match(pattern);
      const after = evidence?.slice((hit?.index || 0) + (hit?.[0]?.length || 0));
      const basic =
        evidence &&
        (/^\s*\(?(?:basic|beginner|introductory|基础|入门)\b/i.test(after) ||
          /^\s*(?:basic|beginner|基础|入门)\s*[:：]/i.test(evidence));
      return {
        name,
        pattern,
        level: evidence ? (basic ? 0.5 : 1) : 0,
        evidence: evidence?.slice(0, 450),
        unverified: false
      };
    }),
    experience: experiences.map(([name, pattern]) => {
      const evidence = evidenceFor(pattern);
      return { name, pattern, level: evidence ? 1 : 0, evidence: evidence?.slice(0, 450) };
    })
  };
}

const OPTIONAL_HEADING =
  /^[\s#*•-]*(?:preferred|desired|bonus|nice[- ]to[- ]haves?|additional (?:skills|qualifications))\b[^.:]{0,45}(?::|$)/i;
const HEADING =
  /^[\s#*]*(?=[A-Z])(?=.*(?:responsibilit|qualification|requirement|skill|experience|what |who |about|benefit|compensation|offer|why |how |education|details|salary|program|stack|duties|perks|equal|job type))[^.!?;:]{3,60}(?::|$)/i;
const optional =
  /\b(?:preferred|desirable|nice[- ]to[- ]have|a (?:big |huge |strong )?plus|bonus|(?:an?|strong|definite|valuable) asset|not (?:strictly )?(?:required|mandatory|necessary))\b/i;
// What the intern will learn there, and advertising, ask for nothing.
const notAsked =
  /\b(?:opportunity to learn|(?:begin|start) learning|you(?:['’]ll| will) learn|learn\b.*\bon the job|whether you(?:['’]re| are)|a (?:global |world )?leader in|top\b.*\bconferences?)\b|\?$/i;
const OPTIONAL_WEIGHT = 0.5,
  LONGEST_SENTENCE = 300;
// The sentences that ask for something, each with its weight: 1, or less when it is only a plus.
function askedSentences(text) {
  let section = 1;
  return text
    .split(
      /\n|(?<=[.!?;])\s+(?=[A-Z•*-])|\s+(?=(?:Preferred|Desired|Bonus|Minimum|Required|Basic) (?:Qualifications?|Skills|Experience|Requirements)\b)/
    )
    .map(part => part.trim())
    .filter(Boolean)
    .flatMap(part => {
      if (OPTIONAL_HEADING.test(part)) section = OPTIONAL_WEIGHT;
      else if (HEADING.test(part)) section = 1;
      // Some pages run whole sections together; one phrase must not decide for all of it.
      if (part.length > LONGEST_SENTENCE) return [{ text: part, weight: section }];
      if (notAsked.test(part)) return [];
      // "C (preferred) or C++" still requires one of them.
      const extra = optional.test(part.replace(/\((?:strongly )?preferred\)(?=\s+or\b)/i, ''));
      return [{ text: part, weight: extra ? OPTIONAL_WEIGHT : section }];
    });
}
const oneOf =
  /\b(?:at least|minimum(?: of)?)\s+(?:one|1)\b|\bone,?\s+or\s+more\b|\b(?:one|any|either)\s+of\b|\beither\b/i;
// Skills listed as alternatives ("Java, Python, or C++", "at least one of ..."): knowing one is enough.
// Returns groups of skill names. A skill also asked for on its own somewhere else stays out of the groups.
function alternativeGroups(sentences, rows) {
  const alone = new Set();
  let groups = [];
  for (const sentence of sentences) {
    const hits = rows
      .flatMap(row => {
        const global = new RegExp(row.pattern.source, row.pattern.flags.replace('g', '') + 'g');
        return [...sentence.matchAll(global)].map(m => ({
          name: row.name,
          start: m.index,
          end: m.index + m[0].length
        }));
      })
      .sort((a, b) => a.start - b.start || b.end - a.end);
    const trigger = sentence.match(oneOf);
    let run = [],
      isChoice = false,
      triggerUsed = false;
    const close = () => {
      const names = [...new Set(run.map(hit => hit.name))];
      if (isChoice && names.length > 1) groups.push(new Set(names));
      else names.forEach(name => alone.add(name));
      run = [];
      isChoice = false;
    };
    for (const hit of hits) {
      const gap = run.length ? sentence.slice(run.at(-1).end, Math.max(run.at(-1).end, hit.start)) : null;
      // Only separators and other capitalised names (Rust, Kotlin) may stand between two items of one list;
      // after "one of the following" also a short phrase of its own (", digital logic,").
      const plain =
        isChoice && triggerUsed && /\bof the following\b/i.test(sentence)
          ? gap?.replace(/,\s*[a-z][\w-]*(?:\s+[\w-]+){0,2}\s*(?=,)/g, '')
          : gap;
      const listed = gap !== null && /^(?:[\s,;/()]|\b(?:and\/or|and|or)\b|\b[A-Z][\w+#.]*)*$/.test(plain);
      const joinedByAnd = listed && /\band\b(?!\/)/.test(gap);
      if (run.length && (!listed || (joinedByAnd && !(isChoice && triggerUsed)))) close();
      if (!run.length && trigger && !triggerUsed && trigger.index < hit.start) isChoice = triggerUsed = true;
      else if (run.length && /\bor\b/.test(gap)) isChoice = true;
      run.push(hit);
    }
    // "Python, C# or similar": the named ones are examples.
    if (
      run.length &&
      /^[\s,)]*(?:etc\b|or\s+(?:an?\s+)?(?:similar|other|another|equivalent|comparable)\b)/i.test(
        sentence.slice(run.at(-1).end)
      )
    )
      isChoice = true;
    close();
  }
  // Lists that share a skill describe the same choice.
  groups = groups.reduce((merged, group) => {
    const same = merged.filter(other => [...group].some(name => other.has(name)));
    return [
      ...merged.filter(other => !same.includes(other)),
      new Set([...same.flatMap(other => [...other]), ...group])
    ];
  }, []);
  const level = name => rows.find(row => row.name === name).level;
  return groups
    .filter(group => ![...group].some(name => alone.has(name) && level(name) > 0))
    .map(group => [...group].filter(name => !alone.has(name)))
    .filter(names => names.length > 1)
    .concat(
      // The choice is already met by a skill counted on its own: options not known are no gap.
      groups
        .filter(group => [...group].some(name => alone.has(name) && level(name) > 0))
        .map(group =>
          Object.assign(
            [...group].filter(name => !alone.has(name) && !level(name)),
            { met: true }
          )
        )
    );
}
// One row per requirement: a group of alternatives counts once, at its best level.
function countedSkills(sentences, rows) {
  const groups = alternativeGroups(sentences, rows),
    grouped = new Set(groups.flat());
  return [
    ...rows.filter(row => !grouped.has(row.name)),
    ...groups
      .filter(names => !names.met)
      .map(names => {
        const members = rows.filter(row => names.includes(row.name)).sort((a, b) => b.level - a.level);
        return {
          ...members[0],
          name: members.map(row => row.name).join(' / ') + '（会其一即可）',
          pattern: new RegExp(members.map(row => `(?:${row.pattern.source})`).join('|'), 'i')
        };
      })
  ];
}
// Nearly every posting mentions teamwork, so it does not count towards having enough to go on.
const GENERIC = '跨团队协作',
  ENOUGH = 2;

export function matchJob(job, profile) {
  if (!job.jd?.trim() || job.fullJd === false) return { score: null, missingJd: true, reason: '缺 JD，补上后才能评分' };
  if (!profile.available) return { score: null, reason: profile.reason || '知识库技能证据不可用，暂不评分' };
  const qualifications = job.jd.match(
    /^(?:[\s#*-]*)(?:qualifications|requirements|what you (?:bring|need)|who you are|about you|let['’]s talk about you)[!:\s]*$([\s\S]*)/im
  )?.[1];
  const comparedText = qualifications
    ? qualifications.split(/\n(?:what we offer|benefits|compensation|equity, diversity|equal opportunity)/i)[0]
    : job.jd;
  const quotes = comparedText
    .split(/\n|(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(Boolean);
  const asked = askedSentences(comparedText),
    mentioned = row => asked.some(sentence => row.pattern.test(sentence.text)),
    weighted = row => ({
      ...row,
      weight: Math.max(...asked.filter(sentence => row.pattern.test(sentence.text)).map(sentence => sentence.weight))
    });
  const technical = countedSkills(
    asked.map(sentence => sentence.text),
    profile.technical.filter(mentioned)
  ).map(weighted);
  const experience = profile.experience.filter(mentioned).map(weighted);
  const parts = [
    { name: '技能覆盖', weight: 70, rows: technical },
    { name: '经历主题覆盖', weight: 30, rows: experience }
  ].filter(p => p.rows.length);
  if (!parts.length) return { score: null, reason: '未识别到可计分要求，请阅读 JD 核实' };
  const weight = parts.reduce((n, p) => n + p.weight, 0);
  const score = Math.round(
    (parts.reduce(
      (n, p) =>
        n +
        (p.weight * p.rows.reduce((sum, r) => sum + r.level * r.weight, 0)) /
          p.rows.reduce((sum, r) => sum + r.weight, 0),
      0
    ) /
      weight) *
      100
  );
  const requirements = assessEligibility(job, profile).requirements;
  const evidence = [
    ...technical.map(item => ({ ...item, kind: 'skill' })),
    ...experience.map(item => ({ ...item, kind: 'experience' }))
  ].map(({ name, level, weight, evidence, unverified, kind, pattern }) => ({
    name,
    level,
    optional: weight < 1,
    evidence: evidence || null,
    unverified: Boolean(unverified),
    kind,
    jdEvidence: [...new Set(quotes.filter(quote => pattern.test(quote)))].slice(0, 3).map(quote => {
      const requirement = requirements.find(r => r.quote === quote || quote.replace(/^[-*•]\s*/, '') === r.quote);
      return {
        quote,
        kind: requirement?.kind || 'unspecified',
        mode: requirement?.mode || 'unknown',
        status: requirement?.status || 'unknown',
        reason: requirement?.reason || '此处为计分关键词上下文，尚不能判断为必需或加分条件。'
      };
    })
  }));
  const checks = job.jd
    .split(/\n|(?<=[.!?])\s+/)
    .flatMap(excludeReturnArrangements)
    .filter(l =>
      /\b(?:\d+\+?\s*(?:years?|yrs?)|citizen|citizenship|security clearance|enroll\w*|degree|graduat\w*)\b/i.test(l)
    )
    .slice(0, 6)
    .map(l => l.trim().slice(0, 350));
  return {
    score,
    limited: evidence.filter(x => x.name !== GENERIC).length < ENOUGH,
    version: '本地规则 v3',
    evidenceCount: evidence.length,
    comparedSection: qualifications ? 'JD 资格要求段落' : 'JD 全文（未识别独立资格段落）',
    components: parts.map(p => ({
      name: p.name,
      weight: Math.round((p.weight / weight) * 100),
      matched: p.rows.reduce((n, r) => n + r.level, 0),
      total: p.rows.length
    })),
    matched: evidence.filter(x => x.level > 0),
    gaps: evidence.filter(x => x.level === 0),
    checks,
    note: profile.fromResume
      ? '按当前简历中提及的技能与经历主题计算 JD 覆盖度；明确基础接触计半项。引用简历原文，不代表事实核验、熟练度或 ATS / 录取概率；识别出的加分项按一半计算。'
      : '按 JD 提及的技能与经历主题计算覆盖度；基础接触计半项，仅简历列出计待核实。未全面区分必需/加分/任选条件；不表示熟练度、专业年限或录取概率。'
  };
}

// Full-text annotations are independent of the score's comparison section.
