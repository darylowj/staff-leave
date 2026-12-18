// Android Share menu: a PDF + a photo shared into the app become one contract for the chosen person.
// Uses a fake hostname so the service worker really runs. Run: dev/reset-db.sh && node tests/share.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
const HOST = 'http://leave.test:8080/';
const browser = await chromium.launch({ channel: 'chromium', args: ['--host-resolver-rules=MAP leave.test 127.0.0.1', '--unsafely-treat-insecure-origin-as-secure=http://leave.test:8080'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
await ctx.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "window.LEAVE_CONFIG = { url: location.origin, key: 'local' };" }));
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(e.message));
await p.goto(HOST);
await p.getByLabel('Your name').fill('Daryl');
await p.getByLabel('Password (at least 8 characters)').fill('password123');
await p.getByLabel('Type the password again').fill('password123');
await p.getByRole('button', { name: 'Create account' }).click();
await p.getByText('Waiting for you').waitFor();
await p.getByRole('button', { name: 'Workers', exact: true }).click();
await p.getByRole('button', { name: '+ Add person' }).click();
await p.getByLabel('Full name').fill('Aminah Yusof');
await p.getByLabel('Nationality').fill('Malaysian');
await p.getByLabel('Start date').fill('2023-03-01');
await p.locator('[name=secret]').fill('111111');
await p.locator('.sheet').getByRole('button', { name: 'Add person', exact: true }).click();
await p.locator('.h1', { hasText: 'Aminah' }).waitFor();
await p.evaluate(() => navigator.serviceWorker.ready);
await p.reload(); await p.evaluate(() => navigator.serviceWorker.ready);
console.log('sw controlling:', await p.evaluate(() => !!navigator.serviceWorker.controller));

// what Android does: POST the files to the share target as a page navigation
const pdf = fs.readFileSync('/tmp/share-test.pdf').toString('base64');
const png = fs.readFileSync('icons/icon-512.png').toString('base64');
await p.evaluate(({ pdf, png }) => {
  const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([bytes(pdf)], 'Aminah contract.pdf', { type: 'application/pdf' }));
  dt.items.add(new File([bytes(png)], 'page2.png', { type: 'image/png' }));
  const f = document.createElement('form'); f.method = 'post'; f.enctype = 'multipart/form-data'; f.action = 'share-target';
  const i = document.createElement('input'); i.type = 'file'; i.name = 'files'; i.multiple = true; i.files = dt.files; f.appendChild(i);
  document.body.appendChild(f); f.submit();
}, { pdf, png });
await p.getByText('Save as a contract').waitFor({ timeout: 15000 });
console.log('url after share:', p.url());
await p.screenshot({ path: '/tmp/ui/40-share-sheet.png', fullPage: true });
await p.locator('.sheet [name=staff]').selectOption({ label: 'Aminah Yusof · NP-001' });
await p.locator('.sheet').getByRole('button', { name: 'Save contract' }).click();
await p.locator('.filerow.cur', { hasText: 'Aminah contract.pdf' }).waitFor({ timeout: 15000 });
await p.screenshot({ path: '/tmp/ui/41-share-saved.png', fullPage: true });
console.log('toast:', await p.locator('#toast').textContent(), '| url now:', p.url());
console.log('share cache left:', await p.evaluate(async () => (await caches.keys()).includes('staff-leave-share')));
// reopening the app must not ask again
await p.goto(HOST); await p.getByText('Waiting for you').waitFor();
console.log('sheet again?', await p.locator('.sheet').count());
// a worker who shares something is told only owners can
const w = await ctx.newPage();
await w.goto(HOST); await w.evaluate(() => localStorage.clear());
await w.reload();
await w.locator('[name=code]').fill('NP-001'); await w.locator('[name=secret]').fill('111111');
await w.locator('form').getByRole('button').last().click();
await w.getByText('Hello, Aminah').waitFor();
await w.evaluate(async (pdf) => { const c = await caches.open('staff-leave-share'); await c.put('./shared/0', new Response(Uint8Array.from(atob(pdf), (x) => x.charCodeAt(0)), { headers: { 'Content-Type': 'application/pdf', 'X-Name': 'x.pdf' } })); }, pdf);
await w.goto(HOST + '?shared=1');
await w.getByText('Hello, Aminah').waitFor();
await w.waitForTimeout(800);
console.log('worker toast:', await w.locator('#toast').textContent());
console.log(errors.length ? 'ERRORS ' + errors.join(' | ') : 'share run clean');
await browser.close();
