
export function buildUploadedPlan(job, base, track) {
  if (!base.ready) throw new Error(base.reason);
  const stop = new Set('with from that this have will your our the and for are was were using into through'.split(' '));
  const tokens = text =>
    new Set((text.toLowerCase().match(/[a-z][a-z0-9+#.-]*/g) || []).filter(t => t.length > 2 && !stop.has(t)));
  const requirements = tokens(`${job.title}\n${job.jd}`);
  const rank = slot => [...tokens(slot.original)].filter(t => requirements.has(t)).length;
  const edits = [];
  for (const group of base.groups || []) {
    const slots = group.map(i => base.slots.find(s => s.paragraph === i));
    const sorted = [...slots].sort((a, b) => rank(b) - rank(a));
    slots.forEach((slot, i) => {
      if (slot.original !== sorted[i].original)
        edits.push({
          paragraph: slot.paragraph,
          original: slot.original,
          text: sorted[i].original,
          source: `上传基准 ${base.version} 内同一经历的原文重排`
        });
    });
  }
  return {
    track,
    template: base.original,
    templateSha256: base.sha256,
    baselinePdf: base.pdf,
    edits,
    fixedText: base.fixedText || [],
    editableSlots: base.slots.map(({ paragraph, label }) => ({ paragraph, label })),
    baseline: { version: base.version, name: base.name, uploadedAt: base.createdAt },
    engine: '上传原稿 · 本地要点重排',
    requirements: { matched: [], gaps: [], checks: [] }
  };
}
