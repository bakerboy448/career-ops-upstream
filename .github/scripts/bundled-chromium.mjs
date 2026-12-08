// Preload for the web browser suites on a runner without Google Chrome: the
// suites ask for `channel: "chrome"`; drop the channel so Playwright uses its
// own Chromium. fork-ci.yml sets it through NODE_OPTIONS, so npm and other
// helper processes load it too; only the test processes get the patch.
import { createRequire } from 'node:module';

if (/[\\/]web[\\/]tests[\\/]/.test(process.argv.join(' '))) {
  const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core');
  const launch = chromium.launch.bind(chromium);
  chromium.launch = ({ channel, ...rest } = {}) => launch(rest);
}
