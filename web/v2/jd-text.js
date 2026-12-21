// Some postings reach LinkedIn as raw HTML source. Pasting that into the JD keeps only the text.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const TAG = /<\/?(?:p|br|span|div|li|ul|ol|b|strong|i|em|u|h[1-6]|font|table|tr|td)\b[^>]*>/i;

export function jdText(text) {
  if (!TAG.test(text)) return text;
  return text
    .replace(/<(?:br)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/(?:p|div|li|ul|ol|h[1-6]|tr|table)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, code) =>
      code[0] === '#'
        ? String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)))
        : (ENTITIES[code.toLowerCase()] ?? whole)
    )
    .split('\n')
    .map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
