// Preload for browser suites on runners without Google Chrome: the suites ask
// for `channel: "chrome"`; drop the channel so Playwright uses its own Chromium.
import { chromium } from "playwright-core";

const launch = chromium.launch.bind(chromium);
chromium.launch = (options = {}) => {
  const { channel, ...rest } = options;
  return launch(rest);
};
