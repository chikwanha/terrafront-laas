/**
 * P434: third-person ADS as a right-click TOGGLE (default), with the F1
 * checkbox restoring the old hold-to-aim behaviour.
 *
 *   1. default ON: right click once -> aiming latched ON (survives mouseup)
 *      right click again -> aiming OFF
 *   2. blur while latched -> ADS survives (it is a mode, not a hold)
 *   3. F1 checkbox -> hold mode: press-and-hold aims, release drops it
 *   4. F1 checkbox back ON -> click toggle works again
 *
 * Usage: node tools/run-probe.mjs 180 node tools/probe-ads-toggle.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: false,
  args: [
    '--no-sandbox', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

let fails = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) fails++;
};

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  // ?td=0: force THIRD person — top-down (P392) is default ON and its right
  // button was already a click-toggle (P393h); this probe tests P434's
  // third-person path, so the mode must be off.
  await page.goto(`${BASE}/?td=0&v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => Boolean(window.__laas?.ready), null, { timeout: 300000 });
  await page.evaluate(() => document.getElementById('play')?.click());
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.terrafront.freezeTruth(true));

  const aim = () => page.evaluate(() => window.terrafront.controls.aiming);
  const dump = async (tag) => {
    const s = await page.evaluate(() => {
      const c = window.terrafront.controls;
      return {
        aiming: c.aiming, mouseAim: c.mouseAim, latch: c.adsClickLatch,
        adsToggle: c.adsToggle, intentWinner: c.intentWinner,
        locked: document.pointerLockElement != null,
      };
    }).catch(() => null);
    console.log(`[dump ${tag}]`, JSON.stringify(s));
  };
  const canvas = page.locator('canvas').first();

  // 1. default ON: click toggle
  await canvas.click({ button: 'right' });
  await page.waitForTimeout(250);
  check('right click once -> ADS on (latched)', await aim() === true);
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(250);
  check('mouseup does not drop latched ADS', await aim() === true);

  // 2. blur while latched: mode survives
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(150);
  check('blur keeps click-latched ADS', await aim() === true);

  await canvas.click({ button: 'right' });
  await page.waitForTimeout(250);
  check('second right click -> ADS off', await aim() === false);

  // 3. F1 checkbox -> hold mode
  await page.evaluate(() => {
    const box = document.querySelector('#qa-ads-toggle');
    box.checked = false;
    box.dispatchEvent(new Event('change'));
  });
  await page.mouse.move(480, 270);
  await page.mouse.down({ button: 'right' });
  await page.waitForTimeout(250);
  check('hold mode: button down -> ADS on', await aim() === true);
  await dump('hold-down');
  await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(250);
  check('hold mode: button up -> ADS off', await aim() === false);
  await dump('hold-up');

  // 4. F1 checkbox back ON -> toggle again
  await page.evaluate(() => {
    const box = document.querySelector('#qa-ads-toggle');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  });
  await canvas.click({ button: 'right' });
  await page.waitForTimeout(250);
  check('re-enabled: click -> ADS on', await aim() === true);
  await canvas.click({ button: 'right' });
  await page.waitForTimeout(250);
  check('re-enabled: click -> ADS off', await aim() === false);

  // checkbox reflect defaults
  const sync = await page.evaluate(() => {
    const box = document.querySelector('#qa-ads-toggle');
    return { checked: box.checked, adsToggle: window.terrafront.controls.adsToggle };
  });
  check('F1 checkbox mirrors controls.adsToggle', sync.checked === sync.adsToggle,
    `checked=${sync.checked} adsToggle=${sync.adsToggle}`);

  console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
} catch (e) {
  console.log('PROBE ERR', e.message);
  fails++;
} finally {
  await browser.close();
  process.exit(fails === 0 ? 0 : 1);
}
