// End-to-end tests of the database functions through a local PostgREST (see dev/).
// Run: dev/reset-db.sh && node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API || 'http://localhost:8080/rest/v1/rpc/';
async function rpc(fn, args = {}) {
  const r = await fetch(API + fn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const t = await r.text();
  const j = t ? JSON.parse(t) : null;
  if (!r.ok) { const e = new Error(j && j.message); e.code = j && j.message; throw e; }
  return j;
}
const fails = async (p, code) => { await assert.rejects(p, e => e.code === code || (console.error('got', e.code), false)); };
const EA = (a, s) => [...a.map(([y, d]) => ({ kind: 'annual', min_years: y, days: d })), ...s.map(([y, d]) => ({ kind: 'sick', min_years: y, days: d }))];
const IMG = Buffer.from('fake-jpeg-bytes').toString('base64');

let owner, ids = {};
test('first-time setup creates the owner once', async () => {
  assert.equal((await rpc('setup_status')).needs_setup, true);
  owner = (await rpc('setup_first_owner', { p_name: 'Daryl', p_password: 'password123' })).token;
  assert.equal((await rpc('setup_status')).needs_setup, false);
  await fails(rpc('setup_first_owner', { p_name: 'X', p_password: 'password123' }), 'E_ALREADY_SET_UP');
});

test('owner adds people with automatic codes', async () => {
  const add = (p) => rpc('m_staff_save', { p_token: owner, p });
  const a = await add({ name: 'Aminah', company_id: 'neueplas', nationality: 'Malaysian', start_date: '2023-03-01', work_days: [1, 2, 3, 4, 5, 6], secret: '111111', bands: EA([[0, 8], [2, 12], [5, 16]], [[0, 14], [2, 18], [5, 22]]) });
  const r = await add({ name: 'Rafiq', company_id: 'neueplas', nationality: 'Bangladeshi', start_date: '2024-01-10', work_days: [1, 2, 3, 4, 5, 6], secret: '222222', bands: EA([], [[0, 14], [2, 18]]) });
  const j = await add({ name: 'Jun', role: 'manager', company_id: 'unip', nationality: 'Malaysian', start_date: '2024-01-02', secret: 'junpassword', bands: EA([[0, 12]], [[0, 14]]) });
  const s = await add({ name: 'Siti', company_id: 'unip', nationality: 'Malaysian', start_date: '2026-10-01', secret: '333333', bands: EA([[0, 12]], [[0, 14]]) });
  const rh = await add({ name: 'Rahul', role: 'owner', secret: 'rahulpassword' });
  assert.deepEqual([a.code, r.code, j.code, s.code, rh.code], ['NP-001', 'NP-002', 'MG-02', 'UN-001', 'MG-03']);
  Object.assign(ids, { a: a.id, r: r.id, j: j.id, s: s.id });
  await fails(add({ name: 'Bad', company_id: 'unip', secret: '12' }), 'E_PIN_FORMAT');
});

test('holidays and working-day counting skip rest days and holidays', async () => {
  await rpc('m_holiday_save', { p_token: owner, p_id: null, p_day: '2026-12-25', p_name: 'Christmas', p_company: null });
  await rpc('m_holiday_save', { p_token: owner, p_id: null, p_day: '2026-12-24', p_name: 'Unip day', p_company: 'unip' });
  const tok = (await rpc('login', { p_code: 'np-001', p_secret: '111111' })).token;
  // Mon 21 to Thu 31 Dec, 6-day week, Christmas off: 5 + 4
  assert.equal(await rpc('count_days', { p_token: tok, p_start: '2026-12-21', p_end: '2026-12-31', p_half: false }), 9);
  assert.equal(await rpc('count_days', { p_token: tok, p_start: '2026-12-27', p_end: '2026-12-27', p_half: false }), 0);
  assert.equal(await rpc('count_days', { p_token: tok, p_start: '2026-12-21', p_end: '2026-12-21', p_half: true }), 0.5);
  const h = await rpc('holidays', { p_token: tok, p_year: 2026 });
  assert.deepEqual(h.map(x => x.name), ['Christmas']);
});

test('worker applies, balance is reserved, limits enforced', async () => {
  const tok = (await rpc('login', { p_code: 'NP-001', p_secret: '111111' })).token;
  const me = await rpc('me', { p_token: tok });
  assert.equal(me.years, 3);
  assert.equal(me.balances.annual.total, 12);
  const req = await rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-21', p_end: '2026-12-23', p_half: false, p_reason: 'Trip' });
  assert.equal(req.days, 3);
  assert.equal((await rpc('me', { p_token: tok })).balances.annual.left, 9);
  await fails(rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-22', p_end: '2026-12-22', p_half: false, p_reason: '' }), 'E_OVERLAP');
  await fails(rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-01', p_end: '2026-12-16', p_half: false, p_reason: '' }), 'E_NOT_ENOUGH');
  await fails(rpc('apply', { p_token: tok, p_kind: 'sick', p_start: '2026-12-18', p_end: '2026-12-18', p_half: false, p_reason: '' }), 'E_MC_NEEDED');
  await fails(rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-30', p_end: '2027-01-02', p_half: false, p_reason: '' }), 'E_YEAR_SPLIT');
  const sick = await rpc('apply', { p_token: tok, p_kind: 'sick', p_start: '2026-12-17', p_end: '2026-12-18', p_half: false, p_reason: '', p_mc_name: 'mc.jpg', p_mc_mime: 'image/jpeg', p_mc_data: IMG });
  assert.equal(sick.days, 2);
  assert.ok(sick.mc_file_id);
  ids.aReq = req.id; ids.aSick = sick.id;
});

test('non-Malaysian workers can only submit sick days', async () => {
  const tok = (await rpc('login', { p_code: 'NP-002', p_secret: '222222' })).token;
  await fails(rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-21', p_end: '2026-12-21', p_half: false, p_reason: '' }), 'E_SICK_ONLY');
  assert.equal((await rpc('me', { p_token: tok })).balances.annual.total, 0);
});

test('mid-year joiner gets a pro-rated share (Oct start = 3 months)', async () => {
  const tok = (await rpc('login', { p_code: 'UN-001', p_secret: '333333' })).token;
  assert.equal((await rpc('me', { p_token: tok })).balances.annual.total, 3);
  const r = await rpc('apply', { p_token: tok, p_kind: 'annual', p_start: '2026-12-21', p_end: '2026-12-21', p_half: false, p_reason: '' });
  ids.sReq = r.id;
});

test('Unip manager sees only Unip and cannot approve their own leave', async () => {
  const jun = (await rpc('login', { p_code: 'MG-02', p_secret: 'junpassword' })).token;
  const own = await rpc('apply', { p_token: jun, p_kind: 'annual', p_start: '2026-12-28', p_end: '2026-12-28', p_half: false, p_reason: '' });
  const list = await rpc('m_requests', { p_token: jun, p_company: 'all' });
  assert.deepEqual(list.map(x => x.staff.name).sort(), ['Jun', 'Siti']);
  assert.equal(list.find(x => x.staff.name === 'Jun').can_decide, false);
  await fails(rpc('decide', { p_token: jun, p_id: own.id, p_approve: true, p_reason: '' }), 'E_DENIED');
  await fails(rpc('decide', { p_token: jun, p_id: ids.aReq, p_approve: true, p_reason: '' }), 'E_DENIED');
  await fails(rpc('get_file', { p_token: jun, p_id: (await rpc('m_requests', { p_token: owner, p_company: 'neueplas' })).find(x => x.kind === 'sick').mc_file_id }), 'E_DENIED');
  await fails(rpc('m_staff_save', { p_token: jun, p: { name: 'x', company_id: 'unip', secret: '123456' } }), 'E_DENIED');
  await fails(rpc('decide', { p_token: jun, p_id: ids.sReq, p_approve: false, p_reason: '' }), 'E_REASON');
  await rpc('decide', { p_token: jun, p_id: ids.sReq, p_approve: false, p_reason: 'Too many off' });
  const owners = await rpc('m_requests', { p_token: owner, p_company: 'all' });
  assert.ok(owners.find(x => x.staff.name === 'Jun').can_decide);
});

test('owner approves, worker is notified, cancel rules', async () => {
  await rpc('decide', { p_token: owner, p_id: ids.aReq, p_approve: true, p_reason: '' });
  const tok = (await rpc('login', { p_code: 'NP-001', p_secret: '111111' })).token;
  const me = await rpc('me', { p_token: tok });
  assert.equal(me.notices[0].kind, 'approved');
  await rpc('read_notices', { p_token: tok });
  assert.equal((await rpc('me', { p_token: tok })).notices.length, 0);
  await rpc('cancel_request', { p_token: tok, p_id: ids.aReq });
  assert.equal((await rpc('me', { p_token: tok })).balances.annual.left, 12);
  await rpc('decide', { p_token: owner, p_id: ids.aSick, p_approve: true, p_reason: '' });
  await fails(rpc('cancel_request', { p_token: tok, p_id: ids.aSick }), 'E_CANT_CANCEL');
  const cal = await rpc('m_calendar', { p_token: owner, p_from: '2026-12-01', p_to: '2026-12-31', p_company: 'all' });
  assert.ok(cal.holidays.length === 2 && cal.requests.length >= 2);
});

test('wrong PIN five times locks the account; leavers cannot sign in', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await rpc('login', { p_code: 'NP-002', p_secret: '999999' })).error, 'E_LOGIN');
  await fails(rpc('login', { p_code: 'NP-002', p_secret: '222222' }), 'E_LOCKED');
  await rpc('m_reset_secret', { p_token: owner, p_id: ids.r, p_secret: '444444' });
  assert.ok((await rpc('login', { p_code: 'NP-002', p_secret: '444444' })).token);
  await rpc('m_set_left', { p_token: owner, p_id: ids.r, p_left_on: '2026-12-18' });
  await fails(rpc('login', { p_code: 'NP-002', p_secret: '444444' }), 'E_LEFT');
  await rpc('m_set_left', { p_token: owner, p_id: ids.r, p_left_on: null });
  assert.ok((await rpc('login', { p_code: 'NP-002', p_secret: '444444' })).token);
});

test('contracts, staff details and backup', async () => {
  await rpc('m_upload_contract', { p_token: owner, p_id: ids.a, p_name: 'Contract.pdf', p_mime: 'application/pdf', p_data: IMG });
  const d = await rpc('m_staff_get', { p_token: owner, p_id: ids.a });
  assert.equal(d.contracts.length, 1);
  assert.ok(d.history.length >= 3);
  const tok = (await rpc('login', { p_code: 'NP-001', p_secret: '111111' })).token;
  const me = await rpc('me', { p_token: tok });
  assert.equal(me.contract.name, 'Contract.pdf');
  assert.equal((await rpc('get_file', { p_token: tok, p_id: me.contract.id })).mime, 'application/pdf');
  await fails(rpc('m_backup', { p_token: tok }), 'E_DENIED');
  const b = await rpc('m_backup', { p_token: owner });
  assert.equal(b.staff.length, 6);
  assert.ok(!('secret_hash' in b.staff[0]));
  await fails(rpc('me', { p_token: 'nope' }), 'E_SESSION');
});
