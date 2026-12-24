import { _electron as electron } from 'playwright-core';
import assert from 'node:assert/strict';

export async function launchStudio(env) {
  const hidden = process.env.LT_STUDIO_SHOW_TESTS !== '1';
  const app = await electron.launch({
    args: ['.'],
    env: { ...env, LT_STUDIO_HEADLESS: hidden ? '1' : '0' },
    timeout: 25000,
  });
  try {
    await app.firstWindow({ timeout: 10000 });
    if (hidden) {
      const invisible = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every(
          (w) => !w.isVisible() && !w.isFocused() && (process.platform === 'linux' || !w.isFocusable()),
        ),
      );
      assert.ok(invisible, 'Test windows must stay hidden and unfocusable');
    }
    return app;
  } catch (e) {
    await app.close();
    throw e;
  }
}
