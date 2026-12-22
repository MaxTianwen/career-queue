import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
const root = resolve(import.meta.dirname, '..'),
  now = Date.parse('2026-10-17T12:00:00Z'),
  templates = JSON.parse(readFileSync(root + '/test/fixtures/filter-performance.json'));
const jobs = n =>
  Array.from({ length: n }, (_, i) => ({
    ...structuredClone(templates[i % templates.length]),
    id: 'synthetic-' + i,
    hasPublic: templates[i % templates.length].hasPublic ?? true,
    url: 'https://example.test/jobs/' + i,
    jd:
      templates[i % templates.length].jd +
      '\n' +
      'Work with teammates to review requirements and document results. This synthetic description contains no personal information. '.repeat(
        8
      ),
    postedAt: i % 3 === 0 ? '2026-10-17T03:00:00Z' : i % 3 === 1 ? '2026-10-15T01:00:00Z' : '2026-10-17'
  }));
const filters = [
  { year: '2027', country: 'CA' },
  { year: '2027', country: 'all', location: ' toronto ' },
  { year: '2027', country: 'all', season: 'summer', months: '4', unknown: true },
  { year: '2027', country: 'US', publication: '24h', now }
];
const workload = (mod, data) =>
  filters.map(f => {
    const visible = data.filter(j => mod.matchesOpportunity(j, f));
    return {
      ids: visible.map(j => j.id),
      counts: mod.countryCounts(data, f),
      labels: visible.slice(0, 20).map(j => mod.factsLabel(j))
    };
  });
const phase = 'current',
  mod = await import(pathToFileURL(root + '/web/v2/opportunity.js')),
  result = {
    phase,
    node: process.version,
    platform: process.platform,
    now,
    iterations: 9,
    warmup: 3,
    description:
      'Four synchronous filter+country-count+first-20-label passes; synthetic ~1 KiB descriptions; no DOM/network',
    sizes: []
  };
for (const n of [25, 100, 126, 500]) {
  const data = jobs(n);
  for (let i = 0; i < 3; i++) workload(mod, data);
  const samples = [];
  let output;
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    output = workload(mod, data);
    samples.push(performance.now() - start);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  result.sizes.push({ n, medianMs: sorted[4], p95Ms: sorted[8], samples, output });
}
console.log(JSON.stringify(result, null, 2));
