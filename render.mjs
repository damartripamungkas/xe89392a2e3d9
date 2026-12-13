import { chromium } from 'playwright';
import { writeFileSync, readFile } from 'node:fs';
import { createServer } from 'node:http';

// Serve cwd so studio.html/scene.html load over http on any OS.
createServer((req, res) => {
  const p = '.' + decodeURIComponent(req.url.split('?')[0]);
  readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': p.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
    res.end(data);
  });
}).listen(8000);

const t0 = Date.now();
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ acceptDownloads: true });
page.on('dialog', d => d.accept());
page.on('console', m => { if (m.type() === 'error') console.log('[console]', m.text()); });
page.on('pageerror', e => console.log('[pageerror]', e.message));

await page.goto('http://127.0.0.1:8000/studio.html', { waitUntil: 'domcontentloaded' });
// Tamiya scene is a separate file; the studio's built-in Demo is Pelton, NOT Tamiya.
await page.setInputFiles('#file-html-upload', 'scene.html');
await page.waitForFunction(() => !document.getElementById('btn-export-mp4').disabled, null, { timeout: 180000 });
console.log('scene mounted, export enabled');

// Defaults in the HTML are 30fps / 8Mbps, so set every value explicitly.
// After Tamiya scene mount the export panel re-renders and Playwright's
// selectOption stability check times out; set via DOM + change event instead.
await page.evaluate(() => {
  const set = (id, v) => {
    const el = document.getElementById(id);
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  set('export-codec', 'vp9');
  set('export-fps', '60');
  set('export-res', '1080x1920');
  set('export-bitrate', '14000000');
});
const settings = await page.evaluate(() => ({
  codec: document.getElementById('export-codec').value,
  fps: document.getElementById('export-fps').value,
  res: document.getElementById('export-res').value,
  bitrate: document.getElementById('export-bitrate').value,
}));
console.log('settings', JSON.stringify(settings));

const downloadPromise = page.waitForEvent('download', { timeout: 5 * 60 * 60 * 1000 }).catch(() => null);
// Latest studio UI may keep the button animating/covered after scene mount;
// Playwright's stability check timed out, so scroll + force click, DOM click as fallback.
await page.evaluate(() => document.getElementById('btn-export-mp4').scrollIntoView({ block: 'center' }));
try {
  await page.click('#btn-export-mp4', { force: true, timeout: 15000 });
} catch {
  await page.evaluate(() => document.getElementById('btn-export-mp4').click());
}
console.log('export clicked');

let last = '';
const poll = setInterval(async () => {
  try {
    const s = await page.evaluate(() => ({
      frames: document.getElementById('stat-frames')?.textContent,
      fps: document.getElementById('stat-fps')?.textContent,
      eta: document.getElementById('stat-eta')?.textContent,
      status: document.getElementById('export-status-title')?.textContent,
      desc: document.getElementById('export-status-desc')?.textContent,
    }));
    const line = JSON.stringify(s);
    if (line !== last) { last = line; console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, line); }
    if (s.status && /gagal|error|failed/i.test(s.status)) {
      console.log('EXPORT FAILED, exiting early');
      writeFileSync('result.json', JSON.stringify({ settings, ...s, file: null, elapsedSec: Math.round((Date.now() - t0) / 1000) }, null, 2));
      process.exit(1);
    }
  } catch {}
}, 10000);

const download = await downloadPromise;
clearInterval(poll);
const finalState = await page.evaluate(() => ({
  frames: document.getElementById('stat-frames')?.textContent,
  fps: document.getElementById('stat-fps')?.textContent,
  eta: document.getElementById('stat-eta')?.textContent,
  status: document.getElementById('export-status-title')?.textContent,
  desc: document.getElementById('export-status-desc')?.textContent,
})).catch(() => ({}));
let file = null;
if (download) { file = 'out.mp4'; await download.saveAs(file); }
const result = { settings, ...finalState, file, elapsedSec: Math.round((Date.now() - t0) / 1000) };
writeFileSync('result.json', JSON.stringify(result, null, 2));
console.log('RESULT', JSON.stringify(result));
await browser.close();
if (!download) process.exit(1);
