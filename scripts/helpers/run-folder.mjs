import { rm } from 'node:fs/promises';

// Call at the end of a UI script that passed: its screenshots and browser profile are no longer needed.
// A failed run stops earlier and keeps its folder; CQ_KEEP_TEST_ARTIFACTS=1 always keeps it.
export async function removeRunFolder(folder) {
  if (process.env.CQ_KEEP_TEST_ARTIFACTS === '1') return;
  try {
    // The browser may need a moment to let go of its files.
    await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (error) {
    console.error('未能清理测试文件夹 ' + folder + '：' + error.message);
  }
}
