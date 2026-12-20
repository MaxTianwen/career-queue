import test from 'node:test';
import assert from 'node:assert/strict';
import { buildResumeProfile, matchJob } from '../src/matching.mjs';
import { portalSummary } from '../src/portal.mjs';

const profile=buildResumeProfile('Built Python applications and SQL reporting dashboards. Power BI (basic).',{track:'cs',version:'v1'});
test('negative, complex and outside-requirements keywords do not claim full qualification', () => {
  const m=matchJob({jd:'Requirements\nPython is not required.\nPython and Java or SQL required.'},profile);
  const rows=m.matched.find(x=>x.name==='Python').jdEvidence;
  assert.ok(rows.every(r=>r.status==='unknown'));assert.match(rows[0].reason,/否定/);
  const outside=matchJob({jd:'Our team uses Python.'},profile);assert.equal(outside.matched[0].jdEvidence[0].kind,'unspecified');assert.equal(outside.score,100);
});

const saved = values => { const job={status:'Queue',fullJd:true,...values};return {...job,portalSummary:portalSummary(job,new Date('2026-10-03T15:00:00Z'))}; };
