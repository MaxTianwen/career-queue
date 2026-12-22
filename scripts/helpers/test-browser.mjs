// Browser for local UI scripts; set CQ_TEST_BROWSER to use another Chromium-based executable.
export const testBrowser =
  process.env.CQ_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
