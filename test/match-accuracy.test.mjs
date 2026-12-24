import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResumeProfile, matchJob } from '../src/matching.mjs';
import { orderPostings } from '../web/v2/list-order.js';

const profile = buildResumeProfile(
  'Built Python and C++ applications. Wrote SQL reports in Microsoft Excel. Used Git.'
);
const match = jd => matchJob({ jd }, profile),
  names = rows => rows.map(row => row.name);

test('one of several listed skills is enough; the other options are not gaps', () => {
  for (const jd of [
    'Experience with at least one language such as Java, Python, C++, C#, Go, Rust, or TypeScript.',
    'Proficiency in Java, Python, or C++.',
    'Experience in one, or more, of the following: Python, Java, TypeScript.',
    'Strong skills in Python, C#, Java, or similar languages.',
    'Experience in one, or more, of the following: Python, digital logic, FPGAs, Verilog, or similar.'
  ]) {
    const m = match(jd);
    assert.equal(m.score, 100, jd);
    assert.deepEqual(m.gaps, [], jd);
    assert.match(m.matched[0].name, /Python.*会其一即可/);
  }
  const none = match('At least one of Java, Kotlin or TypeScript. Git required.');
  assert.deepEqual(names(none.gaps), ['Java / TypeScript（会其一即可）']);
  assert.equal(none.score, 65);
});

test('skills that are all required still count one by one', () => {
  assert.deepEqual(names(match('Python, Java and AWS required.').gaps), ['Java', 'AWS']);
  assert.deepEqual(names(match('Languages: Java, Python, TypeScript').gaps), ['Java', 'TypeScript']);
  // Java is asked for on its own elsewhere, so the choice does not hide it.
  assert.deepEqual(names(match('Python or Java. Our services are written in Java.').gaps), ['Java']);
  // Python alone meets the choice; C++ is still credited and Java is no gap.
  const met = match('Python required. Coding in Python, C++ or Java.');
  assert.deepEqual(names(met.matched), ['Python', 'C++']);
  assert.deepEqual(met.gaps, []);
});

test('ordinary words are not read as skills', () => {
  const found = jd => {
    const m = match(jd);
    return names([...(m.matched || []), ...(m.gaps || [])]);
  };
  for (const jd of [
    'Students who excel in this position enjoy Git.',
    'Our values: Innovate, Engage, Deliver, Excel, and Win. Git.',
    'Excel in a fast-paced team. Git.',
    'c’est une place réelle. Git.',
    'Washington, D.C. office, Series C startup, C-level contact. Git.'
  ])
    assert.deepEqual(found(jd), ['Git', '测试与版本协作'], jd);
  for (const jd of ['Microsoft Excel', 'Proficiency in Excel.', 'excel, SQL', 'Word and excel'])
    assert.ok(found(jd).includes('Excel'), jd);
  assert.deepEqual(found('Programming in C.'), ['C']);
  assert.ok(!found('Git. Two reporting segments, reporting to a manager.').includes('业务报表与看板'));
  assert.ok(!found('Git. Digital front-end integration.').includes('Web 应用项目'));
});

test('hardware skills count as requirements', () => {
  const m = match('Python scripting. SystemVerilog and UVM verification. Analog circuit design with Cadence.');
  assert.deepEqual(names(m.gaps), ['Verilog', 'UVM', '模拟/混合信号电路', '电路仿真工具']);
  assert.equal(m.score, 20);
});

test('too little to go on is marked and sorted after reliable scores; a missing JD is named', () => {
  const thin = match('Collaborate with stakeholders. Python.'),
    solid = match('Python, SQL and Java required.');
  assert.equal(thin.limited, true);
  assert.equal(solid.limited, false);
  const missing = match('');
  assert.equal(missing.score, null);
  assert.equal(missing.missingJd, true);
  const jobs = [missing, thin, solid].map((m, i) => ({ id: String(i), title: 'x', match: m }));
  assert.deepEqual(
    orderPostings(jobs, 'score').map(job => job.id),
    ['2', '1', '0']
  );
});

test('a plus counts half; the section it is in decides when the line does not say', () => {
  const required = match('Python required.\nJava required.'),
    plus = match('Python required.\nJava is a plus.');
  assert.equal(required.score, 50);
  assert.equal(plus.score, 67);
  assert.equal(plus.gaps[0].optional, true);
  assert.equal(plus.matched[0].optional, false);
  for (const jd of [
    'Requirements\nPython\nPreferred qualifications:\n- Java\n- AWS',
    'We need Python. Preferred Qualifications: Familiarity with Java. Exposure to AWS.'
  ])
    assert.deepEqual(
      match(jd).gaps.map(row => row.optional),
      [true, true],
      jd
    );
  // A later heading ends the optional section, and one firm mention outweighs an optional one.
  assert.equal(match('Nice to have:\nPython\nResponsibilities:\nBuild Java services').gaps[0].optional, false);
  assert.equal(match('Java is a plus.\nYou will write Java and Python.').gaps[0].optional, false);
  assert.equal(match('Proficiency in C (preferred) or C++.').matched[0].optional, false);
});

test('things taught on the job and advertising are not requirements', () => {
  for (const line of [
    'Learn and build AWS cloud infrastructure on the job.',
    'You may get an opportunity to learn about machine learning.',
    "Whether you're optimizing machine learning models or building products, you will matter.",
    'Do you want to experiment with machine learning and AWS?',
    'Publish at top machine learning conferences.'
  ])
    assert.deepEqual(match('Python and SQL required.\n' + line).gaps, [], line);
  // A page that runs its sections together keeps its tech stack.
  const runTogether = 'Python, SQL, TypeScript and JUnit are our stack, ' + 'and we build things, '.repeat(15);
  assert.equal(match(runTogether + 'learn AWS on the job').gaps.length, 3);
});
