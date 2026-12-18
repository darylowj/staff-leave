// Clicks through the app in a phone-sized browser against the local test server.
// Run: dev/reset-db.sh && node tests/ui.mjs   (screenshots go to /tmp/ui)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:8080/';
const OUT = '/tmp/ui'; fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const errors = [];
async function phone() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('dialog', (d) => d.accept());
  return page;
}
const shot = (page, n) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
const toastText = (page) => page.locator('#toast').textContent();

// --- first-time setup and adding people
const m = await phone();
await m.goto(BASE);
await m.getByLabel('Your name').fill('Daryl');
await m.getByLabel('Password (at least 8 characters)').fill('password123');
await m.getByLabel('Type the password again').fill('password123');
await m.getByRole('button', { name: 'Create account' }).click();
await m.getByText('Waiting for you').waitFor();
await shot(m, '01-mgmt-requests-empty');

async function addPerson(page, { role = 'worker', name, company = 'neueplas', nat = 'Malaysian', start = '2023-03-01', days, pin }) {
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.getByRole('button', { name: '+ Add person' }).click();
  await page.locator('[name=role]').selectOption(role);
  await page.getByLabel('Full name').fill(name);
  if (role !== 'owner') {
    await page.locator('[name=company_id]').selectOption(company);
    await page.getByLabel('Nationality').fill(nat);
    await page.getByLabel('Start date').fill(start);
    if (days === 6) await page.locator('.chip', { hasText: 'Sat' }).click();
  }
  await page.locator('[name=secret]').fill(pin);
  await page.locator('.sheet').getByRole('button', { name: 'Add person', exact: true }).click();
  await page.locator('.h1', { hasText: name }).waitFor();
}
await addPerson(m, { name: 'Aminah Yusof', days: 6, pin: '111111' });
await shot(m, '02-staff-detail');
await addPerson(m, { name: 'Rafiq Hossain', nat: 'Bangladeshi', days: 6, pin: '222222', start: '2024-01-10' });
await addPerson(m, { role: 'manager', name: 'Jun Lee', company: 'unip', start: '2024-01-02', pin: 'junpassword' });
await addPerson(m, { name: 'Siti Rahman', company: 'unip', start: '2026-10-01', pin: '333333' });
await m.getByRole('button', { name: 'Holidays', exact: true }).click();
await m.getByRole('button', { name: '+ Add' }).click();
await m.locator('.sheet [name=day]').fill('2026-12-25');
await m.locator('.sheet [name=name]').fill('Christmas');
await m.locator('.sheet').getByRole('button', { name: 'Save' }).click();
await m.getByText('Christmas').waitFor();
await shot(m, '03-holidays');
await m.getByRole('button', { name: 'Workers', exact: true }).click();
await m.locator('.listbtn', { hasText: 'Aminah' }).waitFor();
await shot(m, '04-workers');

// --- worker applies for leave and sick day
const w = await phone();
await w.goto(BASE);
await w.getByLabel('Staff ID').fill('np-001');
await w.getByLabel('6-digit PIN').fill('111111');
await w.getByRole('button', { name: 'Sign in', exact: true }).click();
await w.getByText('Hello, Aminah').waitFor();
await shot(w, '10-worker-home');
await w.getByRole('button', { name: 'Apply for leave' }).click();
await w.getByLabel('From').fill('2026-12-21');
await w.getByLabel('To').fill('2026-12-26');
await w.getByLabel('To').blur();
await w.getByText('working days').waitFor();
const cnt = await w.locator('#dayCount b').textContent();
if (!cnt.startsWith('5 ')) errors.push('expected 5 working days, got ' + cnt);
await w.getByLabel('Reason (optional)').fill('Family trip');
await shot(w, '11-worker-leave-form');
await w.getByRole('button', { name: 'Submit', exact: true }).click();
await w.getByText('Sent!').waitFor();
await w.getByRole('button', { name: 'Sick', exact: true }).click();
await w.locator('input[type=file]').setInputFiles({ name: 'mc.png', mimeType: 'image/png', buffer: fs.readFileSync('icons/icon-512.png') });
await w.locator('.photo img').waitFor();
await shot(w, '12-worker-sick-form');
await w.getByRole('button', { name: 'Submit', exact: true }).click();
await w.getByText('Get well soon').waitFor();
await w.getByRole('button', { name: 'BM' }).click();
await w.locator('nav').getByRole('button', { name: 'Utama' }).click();
await w.getByText('Permohonan saya').waitFor();
await shot(w, '13-worker-home-malay');
await w.getByRole('button', { name: 'বাংলা' }).click();
await shot(w, '14-worker-home-bengali');
await w.getByRole('button', { name: 'မြန်မာ' }).click();
await shot(w, '15-worker-home-burmese');
await w.getByRole('button', { name: 'EN' }).click();

// --- non-Malaysian worker sees sick days only
const r = await phone();
await r.goto(BASE);
await r.getByLabel('Staff ID').fill('NP-002'); await r.getByLabel('6-digit PIN').fill('222222');
await r.getByRole('button', { name: 'Sign in', exact: true }).click();
await r.getByText('Hello, Rafiq').waitFor();
if (await r.getByRole('button', { name: 'Apply for leave' }).count()) errors.push('non-Malaysian sees Apply for leave');
await shot(r, '16-worker-foreign');

// --- management approves and rejects
await m.getByRole('button', { name: 'Requests', exact: true }).click();
await m.getByText('Family trip').waitFor();
await shot(m, '20-mgmt-requests');
await m.locator('.card', { hasText: 'Family trip' }).getByRole('button', { name: 'Approve' }).click();
await m.waitForFunction(() => !document.body.textContent.includes('Family trip'));
await m.locator('.card', { hasText: 'Sick day' }).getByRole('button', { name: 'View MC photo' }).click();
await m.locator('.sheet img').waitFor();
await shot(m, '21-mgmt-mc');
await m.getByRole('button', { name: 'Close' }).first().click();
await m.locator('.card', { hasText: 'Sick day' }).getByRole('button', { name: 'Reject' }).click();
await m.getByLabel('Reason for the worker').fill('Please bring the original MC to the office.');
await m.getByRole('button', { name: 'Send rejection' }).click();
await m.getByText('Nothing waiting').waitFor();
await m.getByRole('button', { name: 'Calendar', exact: true }).click();
await m.locator('.calgrid').waitFor();
await m.locator('.day', { hasText: /^22/ }).click();
await shot(m, '22-mgmt-calendar');
await m.getByRole('button', { name: '+ For a worker' }).count();

// worker sees the answers
await w.reload();
await w.getByText('Approved: Annual leave').waitFor();
await shot(w, '17-worker-notices');

// --- Jun (Unip manager) only sees Unip
const j = await phone();
await j.goto(BASE);
await j.getByRole('button', { name: 'Management sign in ›' }).click();
await j.getByLabel('Management ID').fill('MG-02'); await j.getByLabel('Password').fill('junpassword');
await j.getByRole('button', { name: 'Sign in to management' }).click();
await j.getByText('Unip manager').waitFor();
await j.getByRole('button', { name: 'Workers', exact: true }).click();
await j.locator('.listbtn').first().waitFor();
const names = await j.locator('.listbtn b').allTextContents();
if (names.some((n) => n.includes('Aminah'))) errors.push('Jun can see Neueplas workers');
await shot(j, '30-jun-workers');
await j.getByRole('button', { name: 'My leave' }).click();
await j.getByText('Hello, Jun').waitFor();
await shot(j, '31-jun-my-leave');

// --- contract upload from photos
await m.getByRole('button', { name: 'Workers', exact: true }).click();
await m.locator('.listbtn', { hasText: 'Aminah' }).click();
await m.locator('.h1', { hasText: 'Aminah' }).waitFor();
await m.locator('[data-change=contractPhotos]').setInputFiles([{ name: 'p1.png', mimeType: 'image/png', buffer: fs.readFileSync('icons/icon-512.png') }, { name: 'p2.png', mimeType: 'image/png', buffer: fs.readFileSync('icons/icon-192.png') }]);
await m.getByText('Current ·').waitFor();
await shot(m, '05-staff-contract');

console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'UI run clean');
await browser.close();
