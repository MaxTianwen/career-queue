// Files the browser may load, by address. Anything not listed here is never served.
const pages = [
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']]
];
const modules = [
  'account.js',
  'app.js',
  'application-board.js',
  'application-records.js',
  'application-table.js',
  'application-tracker.js',
  'application.js',
  'discovery.js',
  'dom.js',
  'file-preview.js',
  'files.js',
  'fill-jd.js',
  'jd-text.js',
  'job-detail.js',
  'list-order.js',
  'match.js',
  'onboarding.js',
  'opportunity-view.js',
  'opportunity.js',
  'page-stability.js',
  'paste-jd.js',
  'refresh-controller.js',
  'requirements.js',
  'resume.js',
  'safe-url.js',
  'school-compare.js',
  'school-links.js',
  'school-list.js',
  'school-parts.js',
  'school.js',
  'seen-postings.js',
  'session.js',
  'state.js',
  'submission-editor.js',
  'submission-text.js'
].map(name => ['/' + name, [name, 'text/javascript']]);
// Rules the server and the page share, so both read a posting the same way.
const shared = [
  'deadlines.mjs',
  'duration-facts.mjs',
  'internship-options.mjs',
  'job-category.mjs',
  'job-country.mjs',
  'publication-facts.mjs',
  'resume-track.mjs',
  'start-terms.mjs',
  'toronto-date.mjs'
].map(name => ['/src/' + name, ['../../src/' + name, 'text/javascript']]);
export const assets = new Map([...pages, ...modules, ...shared]);
