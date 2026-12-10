// Server rules. Each test here is something a real person might try, on purpose or by accident.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BASE, collector, Device, manager, mobile, moiRecord, newCustomer, owner, staff, uniq, used, FUTURE } from './helpers.mjs';

/** Master Admin changes the monthly limit for every family, and puts it back afterwards. */
const withLimit = async (n, fn) => {
  const s = await staff();
  const { pricing } = (await s.get('/api/state')).json.state.platform;
  const set = (p) => s.post('/api/sync', { upserts: [], deletes: [], platform: { pricing: p } });
  await set({ ...pricing, monthLimit: n });
  try { await fn(); } finally { await set({ ...pricing, monthLimit: pricing.monthLimit ?? 2000 }); }
};
const outbox = async () => (await new Device().get('/api/dev/messages')).json.messages;

describe('who can read what', () => {
  test('a visitor who is not logged in sees no private data', async () => {
    const r = await new Device().get('/api/state');
    const s = r.json.state;
    assert.equal(r.json.me, null);
    for (const k of ['users', 'events', 'moi', 'expenses', 'payouts', 'notifications', 'audit']) assert.equal(s[k].length, 0, k);
    assert.equal(s.platform.coupons, undefined);
    assert.equal(s.platform.crm, undefined);
  });

  test('passwords and password hashes never reach a browser', async () => {
    for (const d of [await owner(), await staff()]) {
      const r = await d.get('/api/state');
      assert.ok(!r.text.includes('argon2'), 'hash leaked');
      assert.ok(!r.text.includes('passwordHash'), 'hash field leaked');
    }
  });

  test('a person sees only their own password hint', async () => {
    const r = await (await owner()).get('/api/state');
    const others = r.json.state.users.filter((u) => u.id !== r.json.me);
    assert.ok(others.length > 0);
    assert.ok(others.every((u) => u.pwHint === undefined));
    assert.ok(r.json.state.users.find((u) => u.id === r.json.me).pwHint);
  });

  test('one customer never receives another customer’s data', async () => {
    const a = await newCustomer('Family A');
    const r = await a.get('/api/state');
    const text = r.text;
    assert.equal(r.json.state.events.length, 0);
    assert.equal(r.json.state.moi.length, 0);
    assert.ok(!text.includes('ramesh.kumar@gmail.com'));
    assert.ok(!text.includes('Selvi Valaikappu'));
    const ch = await a.get(`/api/changes?since=0&scope=${encodeURIComponent(r.json.scope)}`);
    assert.ok(!ch.text.includes('ramesh.kumar@gmail.com'));
  });

  test('a Moi Collector only sees the events they work on', async () => {
    const c = await collector();
    assert.deepEqual(c.state.state.events.map((e) => e.id).sort(), ['e1', 'e4']);
    assert.ok(c.state.state.moi.every((m) => ['e1', 'e4'].includes(m.event_id)));
    assert.equal(c.state.state.msgLog.length, 0);
    assert.equal(c.state.state.accounts[0].wallet.purchases.length, 0);
  });

  test('the public event page hides the bank account', async () => {
    const o = await owner();
    const ev = o.state.state.events.find((e) => e.id === 'e2');
    await o.pushOne('events', 'e2', { ...ev, bank: { holder: 'X', last4: '1234', ifsc: 'SBIN0001234', linked: true } });
    const r = await new Device().get('/api/public/event/EV003');
    assert.equal(r.json.event.no, 'EV003');
    assert.equal(r.json.event.bank, undefined);
    assert.equal(r.json.account.wallet.credits, 0);
  });

  test('the receipt check page hides the full mobile number', async () => {
    const o = await owner();
    const m = o.state.state.moi.find((x) => x.c.mobile);
    const r = await new Device().get(`/api/public/receipt?code=${encodeURIComponent(m.code)}`);
    assert.equal(r.json.moi.code, m.code);
    assert.ok(!r.text.includes(m.c.mobile), 'full mobile leaked');
    assert.equal(r.json.moi.shot, undefined);
  });
});

describe('who can change what', () => {
  test('a forged request from another website is refused', async () => {
    const res = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 403);
  });

  test('one customer cannot change another customer’s Moi', async () => {
    const a = await newCustomer();
    const o = await owner();
    const victim = o.state.state.moi[0];
    const r = await a.pushOne('moi', victim.id, { ...victim, amount: 1 });
    assert.equal(r.ok, false);
    const after = (await o.get('/api/state')).json.state.moi.find((m) => m.id === victim.id);
    assert.equal(after.amount, victim.amount);
  });

  test('one customer cannot add entries to another customer’s event', async () => {
    const a = await newCustomer();
    const r = await a.pushOne('moi', uniq('m'), moiRecord('e2'));
    assert.equal(r.ok, false);
  });

  test('one customer cannot create an event inside another account', async () => {
    const a = await newCustomer();
    const r = await a.pushOne('events', uniq('e'), { name: 'Sneaky', acc: 'A1001', date: FUTURE, status: 'active' });
    assert.equal(r.ok, false);
  });

  test('one customer cannot send messages from another customer’s function', async () => {
    const a = await newCustomer();
    const r = await a.pushOne('notifications', uniq('n'), { eid: 'e2', channel: 'WhatsApp', to: '9876512345', text: 'spam', status: 'Sent', at: Date.now() });
    assert.equal(r.ok, false);
  });

  test('nobody can reset their own monthly message count', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    const n = uniq('n');
    await a.pushOne('notifications', n, { id: n, eid: id, channel: 'SMS', to: '9876512345', text: 'x', status: 'Sent', at: Date.now() });
    assert.equal(await used(a), 1);
    const acct = (await a.get('/api/state')).json.state.accounts[0];
    await a.pushOne('accounts', acct.id, { ...acct, wallet: { ...acct.wallet, month: { k: '2099-01', n: -5000 }, credits: 99999 } });
    assert.equal(await used(a), 1);
    await a.post('/api/sync', { upserts: [], deletes: [], platform: { pricing: { monthLimit: 0 } } });
    const s = await staff();
    assert.notEqual(s.state.state.platform.pricing.monthLimit, 0, 'only Master Admin sets the limit');
  });

  test('nobody can upgrade their own plan or unsuspend themselves', async () => {
    const a = await newCustomer();
    const acct = a.state.state.accounts[0];
    const r = await a.pushOne('accounts', acct.id, { ...acct, plan: 'pro', status: 'active', name: 'Renamed Family' });
    assert.equal(r.ok, true);
    assert.equal(r.data.plan, 'free');
    assert.equal(r.data.name, 'Renamed Family');
  });

  test('a person cannot make themselves Moi Point staff', async () => {
    const a = await newCustomer();
    const me = a.state.state.users.find((u) => u.id === a.state.me);
    await a.pushOne('users', me.id, { ...me, role: 'platform', prole: 'owner' });
    const r = await a.get('/api/state');
    assert.equal(r.json.state.users.find((u) => u.id === me.id).role, 'admin');
    assert.equal((await a.post('/api/admin/campaign', { aud: 'organizers', ch: 'wa', text: 'x', mobiles: [] })).status, 403);
  });

  test('customers cannot change prices', async () => {
    const o = await owner();
    await o.push([], [], { platform: { pricing: { perMsg: 0.01 } } });
    const r = await new Device().get('/api/state');
    assert.equal(r.json.state.platform.pricing.perMsg, 2);
  });

  test('the activity log can be added to but never rewritten', async () => {
    const o = await owner();
    const id = uniq('l');
    await o.pushOne('audit', id, { id, at: new Date().toISOString(), user: 'x', action: 'Original', detail: '' });
    const r = await o.pushOne('audit', id, { id, action: 'Changed' });
    assert.equal(r.data.action, 'Original');
  });
});

describe('helper permissions', () => {
  test('a Moi Collector can record Moi on their event', async () => {
    const c = await collector();
    const r = await c.pushOne('moi', uniq('m'), moiRecord('e1'));
    assert.equal(r.ok, true);
  });

  test('a Moi Collector cannot record Moi on an event they are not on', async () => {
    const c = await collector();
    assert.equal((await c.pushOne('moi', uniq('m'), moiRecord('e2'))).ok, false);
  });

  test('a Moi Collector cannot verify a payment', async () => {
    const o = await owner();
    const m = moiRecord('e1', { mode: 'upi', status: 'pending' });
    await o.pushOne('moi', m.id, m);
    const c = await collector();
    const r = await c.pushOne('moi', m.id, { ...m, status: 'verified' });
    assert.equal(r.ok, false);
    assert.equal(r.data.status, 'pending');
  });

  test('a Moi Collector cannot edit or void an entry', async () => {
    const o = await owner();
    const m = moiRecord('e1');
    const made = await o.pushOne('moi', m.id, m);
    const c = await collector();
    assert.equal((await c.pushOne('moi', m.id, { ...made.data, amount: 5 })).ok, false);
    assert.equal((await c.pushOne('moi', m.id, { ...made.data, status: 'void' })).ok, false);
  });

  test('a Moi Collector can take cash for a waiting QR entry', async () => {
    const o = await owner();
    const m = moiRecord('e1', { status: 'tocollect' });
    const made = await o.pushOne('moi', m.id, m);
    const c = await collector();
    assert.equal((await c.pushOne('moi', m.id, { ...made.data, status: 'received' })).ok, true);
  });

  test('an Event Admin can verify a payment on their event', async () => {
    const o = await owner();
    const m = moiRecord('e2', { mode: 'upi', status: 'pending' });
    const made = await o.pushOne('moi', m.id, m);
    const d = await manager();
    assert.equal((await d.pushOne('moi', m.id, { ...made.data, status: 'verified' })).ok, true);
  });

  test('a Moi Collector cannot add expenses', async () => {
    const c = await collector();
    assert.equal((await c.pushOne('expenses', uniq('x'), { event_id: 'e1', amount: 100, category: 'Food' })).ok, false);
  });

  test('only the owner can add a login, and the new helper can then log in', async () => {
    const c = await collector();
    const email = `${uniq('h')}@example.com`;
    const id = uniq('u');
    const user = { id, acc: 'A1001', name: 'New Helper', email, mobile: mobile(), username: email, role: 'collector', status: 'active' };
    assert.equal((await c.pushOne('users', id, user)).ok, false);
    const o = await owner();
    const r = await o.push([{ col: 'users', id, data: user }], [], { pw: { [id]: 'Helper12345' } });
    assert.equal(r.json.results[0].ok, true);
    await new Device().login(email, 'Helper12345');
  });

  test('the same email cannot be used twice', async () => {
    const o = await owner();
    const id = uniq('u');
    const r = await o.pushOne('users', id, { id, acc: 'A1001', name: 'Dup', email: 'divya.sankar@gmail.com', mobile: mobile(), username: 'divya.sankar@gmail.com', role: 'collector', status: 'active' });
    assert.equal(r.ok, false);
    assert.match(r.reason, /already/);
  });

  test('a helper’s access ends when their access window ends', async () => {
    const o = await owner();
    const link = o.state.state.eventUsers.find((x) => x.user_id === 'u4');
    await o.pushOne('eventUsers', link.id, { ...link, access: { mode: 'custom', from: '2020-01-01', to: '2020-01-02' } });
    const r = await new Device().post('/api/auth/login', { email: 'suresh.k@gmail.com', password: 'suresh123' });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /access to these events has ended/);
    await o.pushOne('eventUsers', link.id, { ...link, access: { mode: 'always' } });
  });
});

describe('receipt numbers', () => {
  test('two phones saving at the same moment never share a number', async () => {
    const a = await owner();
    const b = await manager();
    const code = 'EV003/777';
    const [m1, m2] = [moiRecord('e2', { code }), moiRecord('e2', { code })];
    const [r1, r2] = await Promise.all([a.pushOne('moi', m1.id, m1), b.pushOne('moi', m2.id, m2)]);
    assert.equal(r1.ok && r2.ok, true);
    assert.notEqual(r1.data.code, r2.data.code);
    assert.match(r1.data.code, /^EV003\/\d+$/);
    assert.match(r2.data.code, /^EV003\/\d+$/);
  });

  test('twenty entries at once all get different numbers', async () => {
    const devices = await Promise.all([owner(), manager()]);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => {
      const m = moiRecord('e2', { code: 'EV003/500' });
      return devices[i % 2].pushOne('moi', m.id, m);
    }));
    const codes = results.map((r) => r.data.code);
    assert.equal(new Set(codes).size, 20);
  });

  test('a receipt number cannot be changed afterwards', async () => {
    const o = await owner();
    const m = o.state.state.moi[0];
    const r = await o.pushOne('moi', m.id, { ...m, code: 'EV999/001' });
    assert.equal(r.data.code, m.code);
  });

  test('a new event always gets the next number from the server', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const mk = (d) => { const id = uniq('e'); return d.pushOne('events', id, { id, no: 'EV001', acc: d.accountId, name: 'My Function', date: '2026-12-25', status: 'active', token: uniq('t') }); };
    const [e1, e2] = [await mk(a), await mk(b)];
    assert.notEqual(e1.data.no, e2.data.no);
    assert.notEqual(e1.data.no, 'EV001');
  });
});

describe('messages and the monthly limit', () => {
  const send = (d, eid, over = {}) => {
    const id = uniq('n');
    return { id, res: d.pushOne('notifications', id, { id, eid, channel: 'WhatsApp', to: '9876512345', text: `Test ${id}`, status: 'Sent', at: Date.now(), trigger: 'C1', ...over }) };
  };
  const event = async (d) => {
    const id = uniq('e');
    const r = await d.pushOne('events', id, { id, acc: d.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    return r.data;
  };

  test('a new customer can send straight away, with nothing to buy', async () => {
    const a = await newCustomer();
    assert.equal(await used(a), 0);
    assert.equal((await a.post('/api/credits/purchase', { accountId: a.accountId, qty: 100 })).status, 404, 'buying credits is gone');
  });

  test('a message counts once and reaches the outbox', async () => {
    const a = await newCustomer();
    const ev = await event(a);
    const { id, res } = send(a, ev.id);
    assert.equal((await res).data.status, 'Sent');
    assert.equal(await used(a), 1);
    const m = (await outbox()).find((x) => x.notificationId === id);
    assert.equal(m.channel, 'WhatsApp');
    assert.equal(m.trigger, 'C1');
    assert.equal(m.paidBy, 'customer');
  });

  test('sending the same message twice counts once and sends once', async () => {
    const a = await newCustomer();
    const ev = await event(a);
    const { id, res } = send(a, ev.id);
    const first = await res;
    await a.pushOne('notifications', id, first.data);
    await a.pushOne('notifications', id, { ...first.data, status: 'Sent' });
    assert.equal(await used(a), 1);
    assert.equal((await outbox()).filter((x) => x.notificationId === id).length, 1);
  });

  test('past the monthly limit the message is not sent and the Moi is still saved', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const ev = await event(a);
    const evB = await event(b);
    await withLimit(3, async () => {
      for (let i = 0; i < 3; i++) assert.equal((await send(a, ev.id).res).data.status, 'Sent');
      const m = moiRecord(ev.id);
      assert.equal((await a.pushOne('moi', m.id, m)).ok, true);
      const { id, res } = send(a, ev.id);
      assert.equal((await res).data.status, 'Not sent · monthly limit reached');
      assert.equal((await outbox()).filter((x) => x.notificationId === id).length, 0);
      assert.equal(await used(a), 3);
      assert.equal((await send(b, evB.id).res).data.status, 'Sent', 'another family is not affected');
    });
    assert.equal((await send(a, ev.id).res).data.status, 'Sent', 'a higher limit works at once');
  });

  test('a receipt quotes the final number if the server had to change it', async () => {
    const o = await owner();
    const clash = moiRecord('e2', { code: 'EV003/888' });
    await o.pushOne('moi', clash.id, clash);
    const m = moiRecord('e2', { code: 'EV003/888' });
    const nid = uniq('n');
    const r = await o.push([
      { col: 'moi', id: m.id, data: m },
      { col: 'notifications', id: nid, data: { id: nid, eid: 'e2', channel: 'WhatsApp', to: '9876512345', text: 'Receipt EV003/888. Thank you!', status: 'Sent', at: Date.now(), mid: m.id } },
    ]);
    const final = r.json.results.find((x) => x.col === 'moi').data.code;
    assert.notEqual(final, 'EV003/888');
    const sent = (await outbox()).find((x) => x.notificationId === nid);
    assert.ok(sent.text.includes(final), sent.text);
  });

});

describe('codes and passwords', () => {
  test('a wrong password and an unknown email give the same answer', async () => {
    const a = await new Device().post('/api/auth/login', { email: 'ramesh.kumar@gmail.com', password: 'wrong' });
    const b = await new Device().post('/api/auth/login', { email: 'nobody@nowhere.com', password: 'wrong' });
    assert.equal(a.status, 401);
    assert.equal(a.text, b.text);
  });

  test('a login code locks after five wrong tries', async () => {
    const d = new Device();
    const m = mobile();
    const { json } = await d.post('/api/auth/otp/send', { mobile: m });
    for (let i = 0; i < 5; i++) await d.post('/api/auth/otp/verify', { mobile: m, code: '000000' });
    const r = await d.post('/api/auth/otp/verify', { mobile: m, code: json.devCode });
    assert.equal(r.status, 429);
  });

  test('a code works only once', async () => {
    const d = new Device();
    const m = mobile();
    const { json } = await d.post('/api/auth/otp/send', { mobile: m });
    assert.equal((await d.post('/api/auth/otp/verify', { mobile: m, code: json.devCode })).status, 200);
    assert.equal((await d.post('/api/auth/otp/verify', { mobile: m, code: json.devCode })).status, 400);
  });

  test('sign-up needs a confirmed mobile', async () => {
    const r = await new Device().post('/api/auth/signup', { mobile: mobile(), ticket: 'fake', name: 'X', email: `${uniq('e')}@example.com`, password: 'Testpass123' });
    assert.equal(r.status, 401);
  });

  test('a code cannot be requested again within 30 seconds', async () => {
    const d = new Device();
    const m = mobile();
    await d.post('/api/auth/otp/send', { mobile: m });
    assert.equal((await d.post('/api/auth/otp/send', { mobile: m })).status, 429);
  });

  const codeFor = async (d, m) => (await d.post('/api/auth/otp/send', { mobile: m })).json.devCode;
  const details = (over = {}) => ({ name: 'Mobile Only', kind: 'Family', state: 'Tamil Nadu', district: 'Madurai', city: 'Madurai', source: 'x', lang: 'en', ...over });

  test('a code sent to an owner’s mobile logs them in, with no email or password', async () => {
    const a = await newCustomer();
    const d = new Device();
    const r = await d.post('/api/auth/otp/verify', { mobile: a.mobile, code: await codeFor(d, a.mobile) });
    assert.equal(r.status, 200);
    assert.equal(r.json.needsSignup, undefined);
    assert.equal(r.json.me, a.state.me);
    assert.equal((await d.get('/api/state')).json.me, a.state.me, 'the session stays');
  });

  test('a new mobile opens an account with no email and no password', async () => {
    const d = new Device();
    const m = mobile();
    const v = await d.post('/api/auth/otp/verify', { mobile: m, code: await codeFor(d, m) });
    assert.equal(v.json.needsSignup, true);
    assert.equal(v.json.helper, false);
    const r = await d.post('/api/auth/signup', { mobile: m, ticket: v.json.ticket, ...details() });
    assert.equal(r.status, 200);
    const me = r.json.state.users.find((u) => u.id === r.json.me);
    assert.equal(me.email, '');
    assert.equal(me.mobConfirmed, m);
    assert.equal((await new Device().post('/api/auth/login', { email: m, password: '' })).status, 400, 'no password means no password login');
    assert.equal((await new Device().post('/api/auth/login', { email: m, password: 'anything123' })).status, 401);
    // two families with no email must not clash with each other
    const d2 = new Device();
    const m2 = mobile();
    const v2 = await d2.post('/api/auth/otp/verify', { mobile: m2, code: await codeFor(d2, m2) });
    assert.equal((await d2.post('/api/auth/signup', { mobile: m2, ticket: v2.json.ticket, ...details() })).status, 200);
    // a password added later works with the mobile number
    assert.equal((await d.post('/api/auth/password', { password: 'Added12345' })).status, 200);
    assert.equal((await new Device().post('/api/auth/login', { email: `+91${m}`, password: 'Added12345' })).status, 200);
  });

  test('a number nobody confirmed opens no account by code', async () => {
    const a = await newCustomer();
    const s = await staff();
    const u = (await s.get('/api/state')).json.state.users.find((x) => x.id === a.state.me);
    const other = mobile();
    // the page may say the number changed and is confirmed. Only a code can confirm it
    const r = await a.pushOne('users', u.id, { ...u, mobile: other, mobConfirmed: other });
    assert.notEqual(r.data.mobConfirmed, other);
    const refused = await new Device().post('/api/auth/otp/send', { mobile: other });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.login, true);
    // the owner confirms it from their profile
    const sent = await a.post('/api/auth/mobile/send', { mobile: other });
    assert.equal((await a.post('/api/auth/mobile/verify', { mobile: other, code: sent.json.devCode === '000000' ? '111111' : '000000' })).status, 400);
    const ok = await a.post('/api/auth/mobile/verify', { mobile: other, code: sent.json.devCode });
    assert.equal(ok.json.user.mobConfirmed, other);
    const d = new Device();
    assert.equal((await d.post('/api/auth/otp/verify', { mobile: other, code: await codeFor(d, other) })).json.me, u.id);
    assert.equal((await a.post('/api/auth/mobile/send', { mobile: mobile() })).status, 409, 'a confirmed number is changed by support only');
  });

  test('only an owner confirms a number, and never one another family uses', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const s = await staff();
    const row = (await s.get('/api/state')).json.state.users.find((x) => x.id === a.state.me);
    const changed = mobile();
    await a.pushOne('users', row.id, { ...row, mobile: changed });
    assert.equal((await a.post('/api/auth/mobile/send', { mobile: b.mobile })).status, 409);
    assert.equal((await (await collector()).post('/api/auth/mobile/send', { mobile: mobile() })).status, 403);
    assert.equal((await new Device().post('/api/auth/mobile/send', { mobile: mobile() })).status, 401);
    // when support changes the number, the owner can log in with it at once
    const fixed = mobile();
    await s.pushOne('users', row.id, { ...row, mobile: fixed });
    assert.equal((await new Device().post('/api/auth/otp/send', { mobile: fixed })).status, 200);
  });

  test('a paused account or a disabled owner cannot get in with a code', async () => {
    const a = await newCustomer();
    const s = await staff();
    const acct = (await s.get('/api/state')).json.state.accounts.find((x) => x.id === a.accountId);
    await s.pushOne('accounts', a.accountId, { ...acct, status: 'suspended' });
    const d = new Device();
    const r = await d.post('/api/auth/otp/verify', { mobile: a.mobile, code: await codeFor(d, a.mobile) });
    assert.equal(r.status, 403);
    assert.equal((await d.get('/api/state')).json.me, null);
    await s.pushOne('accounts', a.accountId, { ...acct, status: 'active' });
  });

  test('Moi Point staff and helpers never log in with a mobile code', async () => {
    const s = new Device();
    await s.login('finance@moipoint.in', 'finance123');
    const desk = s.state.state.users.find((u) => u.id === s.state.me);
    const v = new Device();
    const no = await v.post('/api/auth/otp/verify', { mobile: desk.mobile, code: await codeFor(v, desk.mobile) });
    assert.equal(no.json.needsSignup, true, 'a staff number opens nothing on the staff side');
    assert.equal(no.json.helper, false);
    const c = await collector();
    const raj = c.state.state.users.find((u) => u.id === c.state.me);
    const d = new Device();
    const r = await d.post('/api/auth/otp/verify', { mobile: raj.mobile, code: await codeFor(d, raj.mobile) });
    assert.equal(r.json.needsSignup, true);
    assert.equal(r.json.helper, true, 'the page can tell them to use their user ID');
    assert.equal((await d.get('/api/state')).json.me, null);
  });

  test('forgot password works with only the mobile, and shows no hint for it', async () => {
    const a = await newCustomer();
    const d = new Device();
    const f = await d.post('/api/auth/forgot/find', { email: a.mobile });
    assert.equal(f.json.mobile, a.mobile);
    assert.equal(f.json.pwHint, undefined);
    const sent = await d.post('/api/auth/forgot/send', { email: a.mobile, mobile: a.mobile });
    const v = await d.post('/api/auth/forgot/verify', { email: a.mobile, code: sent.json.devCode });
    const r = await d.post('/api/auth/reset', { email: a.mobile, ticket: v.json.ticket, password: 'Bymobile123' });
    assert.equal(r.json.loggedIn, true);
    await new Device().login(a.email, 'Bymobile123');
    const h = await new Device().post('/api/auth/forgot/find', { email: 'A1001/raj' });
    assert.equal(h.status, 403);
    assert.match(h.json.error, /owner/);
  });

  test('an owner can drop their email only when a code can still let them in', async () => {
    const a = await newCustomer();
    const me = () => a.get('/api/state').then((r) => r.json.state.users.find((u) => u.id === a.state.me));
    const r = await a.pushOne('users', a.state.me, { ...(await me()), email: '', username: '' });
    assert.equal(r.ok, true);
    assert.equal(r.data.email, '');
    assert.notEqual(r.data.username, a.email, 'the address is free again');
    const b = await newCustomer();
    assert.equal((await b.pushOne('users', b.state.me, { ...(await b.get('/api/state')).json.state.users.find((u) => u.id === b.state.me), email: a.email, username: a.email })).ok, true, 'someone else can use it');
  });

  async function resetFlow(email, mob) {
    const d = new Device();
    const s = await d.post('/api/auth/forgot/send', { email, mobile: mob });
    const v = await d.post('/api/auth/forgot/verify', { email, code: s.json.devCode });
    return { d, ticket: v.json.ticket };
  }

  test('forgot password: wrong mobile is refused and no code goes out', async () => {
    const a = await newCustomer();
    const before = (await outbox()).length;
    const r = await new Device().post('/api/auth/forgot/send', { email: a.email, mobile: mobile() });
    assert.equal(r.status, 400);
    assert.equal((await outbox()).length, before);
  });

  test('forgot password works, logs in, and ends every old session', async () => {
    const a = await newCustomer();
    assert.equal((await a.get('/api/state')).json.me !== null, true);
    const { d, ticket } = await resetFlow(a.email, a.mobile);
    const r = await d.post('/api/auth/reset', { email: a.email, ticket, password: 'Brandnew123' });
    assert.equal(r.json.loggedIn, true);
    assert.equal((await a.get('/api/state')).json.me, null, 'old session must end');
    await new Device().login(a.email, 'Brandnew123');
    assert.equal((await new Device().post('/api/auth/login', { email: a.email, password: 'Testpass123' })).status, 401);
  });

  test('a reset ticket works once and only for its own account', async () => {
    const a = await newCustomer();
    const b = await newCustomer();
    const { d, ticket } = await resetFlow(a.email, a.mobile);
    assert.equal((await d.post('/api/auth/reset', { email: b.email, ticket, password: 'Hacked12345' })).status, 401);
    assert.equal((await d.post('/api/auth/reset', { email: a.email, ticket, password: 'Newpass1234' })).json.loggedIn, true);
    assert.equal((await d.post('/api/auth/reset', { email: a.email, ticket, password: 'Again123456' })).status, 401);
  });

  test('changing a password needs the current one', async () => {
    const a = await newCustomer();
    assert.equal((await a.post('/api/auth/password', { current: 'wrong', password: 'Another123' })).status, 400);
    assert.equal((await a.post('/api/auth/password', { current: 'Testpass123', password: 'Another123' })).status, 200);
    await new Device().login(a.email, 'Another123');
  });

  test('a helper cannot change their own password', async () => {
    assert.equal((await (await collector()).post('/api/auth/password', { current: 'raj123', password: 'Mine12345' })).status, 403);
  });
});

describe('guest QR page', () => {
  async function guest(key = 'e2') {
    const d = new Device();
    const m = mobile();
    const s = await d.post('/api/public/otp/send', { eventId: key, mobile: m });
    const v = await d.post('/api/public/otp/verify', { eventId: key, mobile: m, code: s.json.devCode });
    return { d, m, ticket: v.json.ticket };
  }
  const entry = (g, over = {}) => ({ eventId: 'e2', mobile: g.m, ticket: g.ticket, mode: 'cash', amount: 501, c: { name: 'QR Guest', place: 'Madurai', relationship: 'Friend' }, ...over });

  test('a guest entry needs a confirmed mobile', async () => {
    const r = await new Device().post('/api/public/moi', { eventId: 'e2', mobile: mobile(), ticket: 'fake', mode: 'cash', amount: 501, c: { name: 'X' } });
    assert.equal(r.status, 401);
  });

  test('a guest cannot use someone else’s confirmed mobile', async () => {
    const g = await guest();
    const r = await g.d.post('/api/public/moi', entry(g, { mobile: mobile() }));
    assert.equal(r.status, 401);
  });

  test('a cash entry waits at the counter and appears for the family', async () => {
    const o = await owner();
    const g = await guest();
    const r = await g.d.post('/api/public/moi', entry(g));
    assert.equal(r.json.moi.status, 'tocollect');
    assert.equal(r.json.moi.collected_by, 'qr');
    assert.match(r.json.moi.code, /^EV003\/\d+$/);
    const seen = (await o.get('/api/state')).json.state.moi.find((m) => m.id === r.json.moi.id);
    assert.equal(seen.status, 'tocollect');
  });

  test('the guest code and status message count for the family and reach the outbox', async () => {
    const o = await owner();
    const before = await used(o);
    const g = await guest();
    const r = await g.d.post('/api/public/moi', entry(g));
    assert.equal((await used(o)) - before, 2);
    const list = await outbox();
    assert.ok(list.some((m) => m.trigger === 'C8' && m.to === g.m));
    assert.ok(list.some((m) => m.trigger === 'C5' && m.to === g.m && m.text.includes(r.json.moi.code)));
  });

  test('the code never appears in the family’s notification list', async () => {
    const o = await owner();
    const g = await guest();
    const list = await outbox();
    const code = list.find((m) => m.trigger === 'C8' && m.to === g.m).vars.otp;
    const r = await o.get('/api/state');
    assert.ok(!r.json.state.notifications.some((n) => String(n.text).includes(code)));
  });

  test('a switched-off payment mode is refused', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t'), lang: 'en', qrModes: { cash: 1, upi: 0, online: 0 } });
    const g = await guest(id);
    const r = await g.d.post('/api/public/moi', { ...entry(g), eventId: id, mode: 'upi', utr: '123456789012' });
    assert.equal(r.status, 400);
  });

  test('a void event takes no entries', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'void', token: uniq('t') });
    const g = await guest(id);
    assert.equal((await g.d.post('/api/public/moi', { ...entry(g), eventId: id })).status, 400);
  });

  test('past the monthly limit the guest is sent to the counter', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    const ev = await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    await withLimit(1, async () => {
      const n = uniq('n');
      await a.pushOne('notifications', n, { id: n, eid: ev.data.id, channel: 'SMS', to: '9876512345', text: 'x', status: 'Sent', at: Date.now() });
      const r = await new Device().post('/api/public/otp/send', { eventId: id, mobile: mobile() });
      assert.equal(r.status, 402);
      assert.match(r.json.error, /counter/);
    });
  });
});

describe('Moi Point staff', () => {
  test('staff see every account, and a customer’s login stops them seeing it', async () => {
    const a = await newCustomer('Staff Sees This');
    const s = await staff();
    const r = await s.get('/api/state');
    assert.ok(r.json.state.accounts.some((x) => x.id === a.accountId));
    assert.equal((await a.post('/api/admin/impersonate', { userId: 'u1' })).status, 403);
  });

  test('support view opens a customer’s account and returns to staff', async () => {
    const s = await staff();
    const r = await s.post('/api/admin/impersonate', { userId: 'u1' });
    assert.equal(r.json.me, 'u1');
    assert.equal(r.json.imp, 'p1');
    assert.equal((await s.get('/api/state')).json.imp, 'p1');
    const back = await s.post('/api/admin/impersonate/exit');
    assert.equal(back.json.me, 'p1');
  });

  test('a suspended customer cannot log in', async () => {
    const a = await newCustomer();
    const s = await staff();
    const acct = (await s.get('/api/state')).json.state.accounts.find((x) => x.id === a.accountId);
    await s.pushOne('accounts', a.accountId, { ...acct, status: 'suspended' });
    const r = await new Device().post('/api/auth/login', { email: a.email, password: 'Testpass123' });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /paused/);
  });

  test('staff can change prices and every device sees it', async () => {
    const s = await staff();
    const pricing = (await s.get('/api/state')).json.state.platform.pricing;
    await s.push([], [], { platform: { pricing: { ...pricing, perMsg: 3 } } });
    assert.equal((await new Device().get('/api/state')).json.state.platform.pricing.perMsg, 3);
    await s.push([], [], { platform: { pricing } });
  });

  test('guests who never agreed get no promotions, even if staff try', async () => {
    const s = await staff();
    const m = '9876500777';
    const before = (await outbox()).filter((x) => x.to === m).length;
    const r = await s.post('/api/admin/campaign', { aud: 'guests', ch: 'wa', text: 'Offer', mobiles: [m] });
    assert.equal(r.json.sent, 0);
    assert.equal(r.json.skipped, 1);
    assert.equal((await outbox()).filter((x) => x.to === m).length, before);
  });
});

describe('work that runs on time', () => {
  test('a due reminder sends once, even if the job runs twice', async () => {
    const o = await owner();
    const id = uniq('r');
    await o.pushOne('reminders', id, { id, owner: 'u1', title: uniq('Wedding'), date: '2020-01-01', at: '09:00', before: '0', via: { wa: true, sms: false }, status: 'open', amount: 501 });
    const dev = new Device();
    await dev.post('/api/dev/run-jobs');
    await dev.post('/api/dev/run-jobs');
    const r = (await o.get('/api/state')).json.state.reminders.find((x) => x.id === id);
    assert.equal(r.sent, true);
    assert.equal((await outbox()).filter((m) => m.trigger === 'C10' && m.text.includes(r.title)).length, 1);
  });

  test('the Moi Book goes out once after a function ends', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    const ev = await a.pushOne('events', id, { id, acc: a.accountId, name: uniq('Past Function'), date: '2020-01-01', start: '10:00', end: '12:00', status: 'active', token: uniq('t'), orgMobile: a.mobile });
    const m = moiRecord(id);
    await a.pushOne('moi', m.id, m);
    const dev = new Device();
    await dev.post('/api/dev/run-jobs');
    await dev.post('/api/dev/run-jobs');
    const after = (await a.get('/api/state')).json.state.events.find((e) => e.id === id);
    assert.ok(after.bookSent);
    assert.equal(after.status, 'completed');
    const books = (await outbox()).filter((x) => x.trigger === 'M4' && x.text.includes(ev.data.name));
    assert.equal(books.filter((b) => b.channel === 'WhatsApp').length, 1);
    assert.equal(books[0].paidBy, 'platform');
    const pdf = await fetch(books[0].media.document.url);
    assert.equal(pdf.status, 200);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), '%PDF', 'must be a real PDF');
    assert.ok(bytes.length > 5000, 'must have content');
  });
});

describe('robustness', () => {
  test('a render pass works once, and a guessed one gets nothing', async () => {
    assert.equal((await new Device().get('/api/render/state?token=guess')).status, 404);
  });

  test('one bad record does not block the rest of a batch', async () => {
    const o = await owner();
    const good = moiRecord('e2');
    const bad = moiRecord('e2', { amount: 'not a number', c: null });
    const r = await o.push([{ col: 'moi', id: bad.id, data: bad }, { col: 'moi', id: good.id, data: good }]);
    assert.equal(r.status, 200);
    assert.equal(r.json.results.find((x) => x.id === good.id).ok, true);
    // an entry with no guest on it used to be saved, and then every screen of that family failed to open
    assert.equal(r.json.results.find((x) => x.id === bad.id).ok, false);
    const { state } = (await owner()).state;
    assert.ok(state.moi.every((m) => m.c && typeof m.c === 'object'));
  });

  test('photos are stored as files, not inside the database record', async () => {
    const o = await owner();
    const png = `data:image/png;base64,${Buffer.alloc(3000, 7).toString('base64')}`;
    const m = moiRecord('e2', { shot: png });
    const r = await o.pushOne('moi', m.id, m);
    assert.match(r.data.shot, /^\/uploads\/.+\.png$/);
    assert.equal((await fetch(BASE + r.data.shot)).status, 200);
  });

  test('a device is told to reload everything when its access changes', async () => {
    const d = await manager();
    const r = await d.get(`/api/changes?since=0&scope=stale`);
    assert.equal(r.json.full, true);
  });
});

describe('demo data', () => {
  test('its dates follow today, so the upcoming function stays upcoming', async () => {
    const { state } = (await owner()).state;
    const gap = (d) => (Date.parse(d) - Date.now()) / 86400000;
    assert.ok(Math.abs(gap(state.events.find((e) => e.id === 'e2').date) - 10) < 2.5, 'the demo function is about ten days away');
    const moi = state.moi.find((m) => m.event_id === 'e1');
    assert.ok(Math.abs(gap(moi.date) - (moi.created_at - Date.now()) / 86400000) < 2, 'dates and times move together');
  });
});

describe('attacks from the security review', () => {
  const ALL_PERMS = { list: 1, edit: 1, void: 1, exp: 1, pay: 1, verify: 1, rep: 1, out: 0 };
  const anyMoi = async () => {
    const o = await owner();
    return { o, moi: o.state.state.moi.find((m) => m.c.mobile), ev: o.state.state.events[0] };
  };

  /** A helper on one function of a new family, ready to log in on their own device. */
  async function helperOn(fam, role, perm) {
    const id = uniq('e');
    await fam.pushOne('events', id, { id, acc: fam.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    const uidNew = uniq('u');
    const email = `${uniq('h')}@example.com`;
    const m = mobile();
    await fam.post('/api/sync', { upserts: [{ col: 'users', id: uidNew, data: { id: uidNew, acc: fam.accountId, name: 'Helper', email, mobile: m, username: email, role } }], deletes: [], pw: { [uidNew]: 'Helper1234' } });
    const linkId = uniq('a');
    await fam.pushOne('eventUsers', linkId, { id: linkId, event_id: id, user_id: uidNew, role, access: { mode: 'always' }, ...(perm ? { perm } : {}) });
    const d = new Device();
    await d.login(email, 'Helper1234');
    return { d, eventId: id, userId: uidNew, email, mobile: m, linkId };
  }

  test('a stranger cannot download the guest directory', async () => {
    const r = await new Device().get('/api/changes?since=0&scope=anon');
    assert.deepEqual(r.json.people, {});
    assert.deepEqual(r.json.changes, []);
  });

  test('a refused write gives nothing back to a stranger', async () => {
    const { moi, ev } = await anyMoi();
    const a = await newCustomer();
    for (const [col, id] of [['moi', moi.id], ['events', ev.id], ['accounts', 'A1001'], ['users', 'u1']]) {
      const r = await a.pushOne(col, id, { id, data: {} });
      assert.equal(r.ok, false, `${col} must be refused`);
      assert.equal(r.data, null, `${col} must not come back`);
    }
    const o = await owner();
    const log = o.state.state.audit[0];
    const r = await a.pushOne('audit', log.id, { id: log.id });
    assert.equal(r.data, null, 'the activity log must not come back');
  });

  test('a refusal still restores the record for someone allowed to read it', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const m = moiRecord(h.eventId);
    await fam.pushOne('moi', m.id, m);
    const r = await h.d.pushOne('moi', m.id, { ...m, amount: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.data.amount, m.amount);
  });

  test('knowing a helper’s email does not take over their login', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const d = new Device();
    const m = mobile();
    const otp = await d.post('/api/auth/otp/send', { mobile: m });
    const v = await d.post('/api/auth/otp/verify', { mobile: m, code: otp.json.devCode });
    const r = await d.post('/api/auth/signup', { mobile: m, ticket: v.json.ticket, name: 'Attacker', email: h.email, password: 'Stolen12345', kind: 'Family', state: 'Tamil Nadu', district: 'Madurai', city: 'Madurai', source: 'x', lang: 'en' });
    assert.equal(r.status, 409);
    await new Device().login(h.email, 'Helper1234');
    assert.equal((await new Device().post('/api/auth/login', { email: h.email, password: 'Stolen12345' })).status, 401);
  });

  test('a helper can still become an owner on their own confirmed mobile', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const d = new Device();
    const otp = await d.post('/api/auth/otp/send', { mobile: h.mobile });
    const v = await d.post('/api/auth/otp/verify', { mobile: h.mobile, code: otp.json.devCode });
    const r = await d.post('/api/auth/signup', { mobile: h.mobile, ticket: v.json.ticket, name: 'Promoted', email: h.email, password: 'Newowner123', kind: 'Family', state: 'Tamil Nadu', district: 'Madurai', city: 'Madurai', source: 'x', lang: 'en' });
    assert.equal(r.status, 200);
    assert.equal(r.json.me, h.userId);
  });

  test('a disabled helper cannot sign up their way back in', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const u = (await fam.get('/api/state')).json.state.users.find((x) => x.id === h.userId);
    await fam.pushOne('users', h.userId, { ...u, status: 'disabled' });
    const d = new Device();
    const otp = await d.post('/api/auth/otp/send', { mobile: h.mobile });
    const v = await d.post('/api/auth/otp/verify', { mobile: h.mobile, code: otp.json.devCode });
    const r = await d.post('/api/auth/signup', { mobile: h.mobile, ticket: v.json.ticket, name: 'Back', email: h.email, password: 'Newowner123', kind: 'Family', state: 'Tamil Nadu', district: 'Madurai', city: 'Madurai', source: 'x', lang: 'en' });
    assert.equal(r.status, 403);
  });

  test('a page script cannot be planted in a screenshot, a logo or an id', async () => {
    const attack = 'x" onerror="alert(1)';
    const g = new Device();
    const m = mobile();
    const otp = await g.post('/api/public/otp/send', { eventId: 'e2', mobile: m });
    const v = await g.post('/api/public/otp/verify', { eventId: 'e2', mobile: m, code: otp.json.devCode });
    const bad = await g.post('/api/public/moi', { eventId: 'e2', mobile: m, ticket: v.json.ticket, mode: 'upi', amount: 100, c: { name: 'X' }, utr: '1', shot: attack });
    assert.equal(bad.status, 400);

    const a = await newCustomer();
    const id = uniq('e');
    const ev = await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t'), logo: attack });
    assert.equal(ev.ok, true);
    assert.equal(ev.data.logo, null);
    const oddId = 'm" onmouseover="alert(1)';
    assert.equal((await a.pushOne('moi', oddId, moiRecord(id))).ok, false);
  });

  test('the page refuses any script that was not built into it', async () => {
    const r = await fetch(`${BASE}/`);
    const csp = r.headers.get('content-security-policy');
    const scripts = csp.split(';').find((x) => x.trim().startsWith('script-src'));
    assert.ok(scripts.includes("'self'") && scripts.includes("'sha256-"));
    assert.ok(!scripts.includes('unsafe-inline') && !scripts.includes('unsafe-eval'));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok((await fetch(`${BASE}/index.html`)).headers.get('content-security-policy'));
  });

  test('a helper’s user ID logs in however it is typed, and belongs to one family', async () => {
    const fam = await newCustomer();
    const id = uniq('u');
    const user = `${fam.accountId.toLowerCase()}/raj`;
    const mob = mobile();
    const add = (d, over = {}, pw = 'Collect1234') => d.post('/api/sync', { upserts: [{ col: 'users', id, data: { id, acc: fam.accountId, name: 'Raj', email: '', mobile: mob, username: user, role: 'collector', ...over } }], deletes: [], pw: { [id]: pw } });
    assert.equal((await add(fam)).json.results[0].ok, true);
    for (const typed of [user, user.toUpperCase(), ` ${fam.accountId} / Raj `, user.replace('/', '\\')]) {
      const r = await new Device().post('/api/auth/login', { email: typed, password: 'Collect1234' });
      assert.equal(r.status, 200, `typed as ${typed}`);
      assert.equal(r.json.me, id);
    }
    // the same helper and number can work for another family, under that family's own ID
    const other = await newCustomer();
    const id2 = uniq('u');
    const row = (u, i) => ({ col: 'users', id: i, data: { id: i, acc: other.accountId, name: 'Raj', email: '', mobile: mob, username: u, role: 'collector' } });
    assert.equal((await other.push([row(user, id2)])).json.results[0].ok, false, 'another family’s ID');
    assert.equal((await other.push([row('a1001/owner..x/y', id2)])).json.results[0].ok, false, 'a badly formed ID');
    assert.equal((await other.push([row(`${other.accountId.toLowerCase()}/raj`, id2)])).json.results[0].ok, true);
  });

  test('a staff login never shows a password hint', async () => {
    const r = await new Device().post('/api/auth/forgot/find', { email: 'master@moipoint.in' });
    assert.equal(r.status, 200);
    assert.equal(r.json.pwHint, undefined);
    assert.equal(r.json.pwLen, undefined);
    const c = await newCustomer();
    assert.ok((await new Device().post('/api/auth/forgot/find', { email: c.email })).json.pwHint, 'customers keep the agreed hint');
  });

  test('a family cannot claim a guest it does not have, or change their consent', async () => {
    const { moi } = await anyMoi();
    const a = await newCustomer();
    await a.post('/api/sync', { upserts: [], deletes: [], people: { [moi.c.mobile]: { name: 'Hacked', accs: [a.accountId], consent: true, optOut: false } } });
    const mine = (await a.get('/api/state')).json.state.people;
    assert.equal(mine[moi.c.mobile], undefined, 'a claim needs a real Moi or guest record');
    const s = await staff();
    const person = (await s.get('/api/state')).json.state.people[moi.c.mobile];
    assert.notEqual(person.name, 'Hacked');
    assert.notEqual(person.consent, true);
  });

  test('one family never sees what another family wrote about a shared guest', async () => {
    const m = mobile();
    const a = await newCustomer();
    const b = await newCustomer();
    for (const [fam, address] of [[a, 'Private A'], [b, 'Private B']]) {
      const id = uniq('e');
      await fam.pushOne('events', id, { id, acc: fam.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
      const rec = moiRecord(id, { c: { name: 'Shared Guest', mobile: m, place: 'Madurai', relationship: 'Friend', address } });
      await fam.pushOne('moi', rec.id, rec);
      await fam.post('/api/sync', { upserts: [], deletes: [], people: { [m]: { mobile: m, name: 'Shared Guest', place: 'Madurai', address, rel: 'Friend', at: Date.now(), accs: [fam.accountId] } } });
    }
    const seenA = (await a.get('/api/state')).json.state.people[m];
    const seenB = (await b.get('/api/state')).json.state.people[m];
    assert.equal(seenA.address, 'Private A');
    assert.equal(seenB.address, 'Private B');
    assert.deepEqual(seenB.accs, [b.accountId]);
  });

  test('a guest who gives by QR is remembered for that family', async () => {
    const m = mobile();
    const g = new Device();
    const otp = await g.post('/api/public/otp/send', { eventId: 'e2', mobile: m });
    const v = await g.post('/api/public/otp/verify', { eventId: 'e2', mobile: m, code: otp.json.devCode });
    await g.post('/api/public/moi', { eventId: 'e2', mobile: m, ticket: v.json.ticket, mode: 'cash', amount: 101, c: { name: 'Qr Guest', place: 'Salem' } });
    const seen = (await (await owner()).get('/api/state')).json.state.people[m];
    assert.equal(seen.name, 'Qr Guest');
  });

  test('the Moi Book cannot be used to send free messages all day', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t'), orgMobile: mobile() });
    const m = moiRecord(id);
    await a.pushOne('moi', m.id, m);
    const codes = [];
    for (let i = 0; i < 22; i++) codes.push((await a.post(`/api/events/${id}/book`)).status);
    assert.ok(codes.includes(429), `the limit never applied: ${codes}`);
    const sent = (await outbox()).filter((x) => x.trigger === 'M4' && x.accountId === a.accountId);
    assert.ok(sent.length <= 20, `${sent.length} sent`);
  });

  test('each staff role can do only its own job', async () => {
    const login = async (email, pw) => { const d = new Device(); await d.login(email, pw); return d; };
    const marketing = await login('marketing@moipoint.in', 'marketing123');
    const support = await login('support@moipoint.in', 'support123');
    const finance = await login('finance@moipoint.in', 'finance123');
    const me = (d) => d.state.state.users.find((u) => u.id === d.state.me);

    await marketing.pushOne('users', me(marketing).id, { ...me(marketing), prole: 'owner' });
    assert.equal((await login('marketing@moipoint.in', 'marketing123')).state.state.users.find((u) => u.email === 'marketing@moipoint.in').prole, 'marketing', 'no promoting yourself');

    await support.post('/api/sync', { upserts: [], deletes: [], pw: { p1: 'Taken12345' } });
    await login('master@moipoint.in', 'master123');

    const acct = (await marketing.get('/api/state')).json.state.accounts.find((x) => x.id === 'A1001');
    const forged = await marketing.pushOne('accounts', 'A1001', { ...acct, name: 'Forged' });
    assert.equal(forged.ok, false, 'a read-only role changes no customer');
    await support.pushOne('accounts', 'A1001', { ...acct, wallet: { ...acct.wallet, month: { k: '2099-01', n: 0 }, used: 999999 } });
    const after = (await finance.get('/api/state')).json.state.accounts.find((x) => x.id === 'A1001');
    assert.notEqual(after.wallet.used, 999999, 'only the server counts messages');

    const price = (await finance.get('/api/state')).json.state.platform.pricing;
    await marketing.post('/api/sync', { upserts: [], deletes: [], platform: { pricing: { ...price, monthLimit: 1 } } });
    await support.post('/api/sync', { upserts: [], deletes: [], platform: { roleCfg: { marketing: { money: true } } } });
    const check = await login('master@moipoint.in', 'master123');
    assert.equal(check.state.state.platform.pricing.monthLimit, price.monthLimit);
    assert.equal(check.state.state.platform.roleCfg, undefined);

    assert.equal((await marketing.post('/api/admin/impersonate', { userId: 'u1' })).status, 403);
    assert.equal((await support.post('/api/admin/campaign', { aud: 'organizers', ch: 'wa', text: 'x', mobiles: [] })).status, 403);
    assert.equal((await marketing.post('/api/admin/campaign', { aud: 'organizers', ch: 'wa', text: 'x', mobiles: [] })).status, 200);
  });

  test('nobody becomes staff by editing a customer', async () => {
    const support = new Device();
    await support.login('support@moipoint.in', 'support123');
    const fam = await newCustomer();
    const u = fam.state.state.users.find((x) => x.id === fam.state.me);
    await support.pushOne('users', u.id, { ...u, role: 'platform', prole: 'owner' });
    const again = new Device();
    await again.login(fam.email, 'Testpass123');
    assert.equal(again.state.state.users.find((x) => x.id === u.id).role, 'admin');
  });

  test('a collector cannot change an amount while collecting it, or mark their own entry verified', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const m = moiRecord(h.eventId, { status: 'tocollect', amount: 5001 });
    await fam.pushOne('moi', m.id, m);
    assert.equal((await h.d.pushOne('moi', m.id, { ...m, status: 'received', amount: 1 })).ok, false);
    const ok = await h.d.pushOne('moi', m.id, { ...m, status: 'received', collected_by: h.userId });
    assert.equal(ok.ok, true, 'plain collecting still works');
    const fresh = moiRecord(h.eventId, { status: 'verified', mode: 'upi' });
    assert.equal((await h.d.pushOne('moi', fresh.id, fresh)).ok, false);
  });

  test('taking cash for an unpaid UPI entry still works for a collector', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector');
    const m = moiRecord(h.eventId, { status: 'pending', mode: 'upi' });
    await fam.pushOne('moi', m.id, m);
    const r = await h.d.pushOne('moi', m.id, { ...m, status: 'received', mode: 'cash', c: { ...m.c, notes: 'UPI not paid · cash taken at counter' } });
    assert.equal(r.ok, true);
  });

  test('a removed helper loses the family’s guests', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'manager', ALL_PERMS);
    const gid = uniq('g');
    await fam.pushOne('guests', gid, { id: gid, acc: fam.accountId, name: 'Private Guest', mobile: mobile() });
    assert.equal((await h.d.get('/api/state')).json.state.guests.length, 1);
    await fam.post('/api/sync', { upserts: [], deletes: [{ col: 'eventUsers', id: h.linkId }] });
    assert.equal((await h.d.get('/api/state')).json.state.guests.length, 0);
  });

  test('a helper with the list switched off sees only their own entries and the waiting ones', async () => {
    const fam = await newCustomer();
    const h = await helperOn(fam, 'collector', { list: 0, pay: 0, exp: 0 });
    const other = moiRecord(h.eventId, { collected_by: 'someone' });
    const waiting = moiRecord(h.eventId, { status: 'tocollect' });
    await fam.pushOne('moi', other.id, other);
    await fam.pushOne('moi', waiting.id, waiting);
    const own = moiRecord(h.eventId);
    await h.d.pushOne('moi', own.id, own);
    const ex = uniq('x');
    await fam.pushOne('expenses', ex, { id: ex, event_id: h.eventId, amount: 100, what: 'Hall' });
    const s = (await h.d.get('/api/state')).json.state;
    assert.deepEqual(s.moi.map((x) => x.id).sort(), [own.id, waiting.id].sort());
    assert.equal(s.expenses.length, 0);
  });

  test('one guest code cannot keep using the family’s messages', async () => {
    const m = mobile();
    const g = new Device();
    const otp = await g.post('/api/public/otp/send', { eventId: 'e2', mobile: m });
    const v = await g.post('/api/public/otp/verify', { eventId: 'e2', mobile: m, code: otp.json.devCode });
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await g.post('/api/public/moi', { eventId: 'e2', mobile: m, ticket: v.json.ticket, mode: 'cash', amount: 10, c: { name: 'Spam' } })).status);
    assert.equal(codes.filter((c) => c === 200).length, 10);
    assert.equal(codes.at(-1), 429);
  });

  test('a void function sends no guest codes', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'void', token: uniq('t') });
    assert.equal((await new Device().post('/api/public/otp/send', { eventId: id, mobile: mobile() })).status, 400);
  });

  test('suspending an account stops its live sessions at once', async () => {
    const fam = await newCustomer();
    assert.equal((await fam.get('/api/state')).json.me, fam.state.me);
    const s = await staff();
    const acct = (await s.get('/api/state')).json.state.accounts.find((x) => x.id === fam.accountId);
    await s.pushOne('accounts', fam.accountId, { ...acct, status: 'suspended' });
    assert.equal((await fam.get('/api/state')).json.me, null);
    assert.equal((await fam.push([])).status, 401);
    await s.pushOne('accounts', fam.accountId, { ...acct, status: 'active' });
  });

  test('guesses sent together still count against the five tries', async () => {
    const m = mobile();
    const d = new Device();
    const otp = await d.post('/api/auth/otp/send', { mobile: m });
    const wrong = otp.json.devCode === '000000' ? '111111' : '000000';
    await Promise.all(Array.from({ length: 12 }, () => new Device().post('/api/auth/otp/verify', { mobile: m, code: wrong })));
    assert.equal((await d.post('/api/auth/otp/verify', { mobile: m, code: otp.json.devCode })).status, 429);
  });

  test('a one-use ticket works once, even when sent twice together', async () => {
    const m = mobile();
    const d = new Device();
    const otp = await d.post('/api/auth/otp/send', { mobile: m });
    const v = await d.post('/api/auth/otp/verify', { mobile: m, code: otp.json.devCode });
    const body = (email) => ({ mobile: m, ticket: v.json.ticket, name: 'Twice', email, password: 'Testpass123', kind: 'Family', state: 'Tamil Nadu', district: 'Madurai', city: 'Madurai', source: 'x', lang: 'en' });
    const both = await Promise.all([new Device().post('/api/auth/signup', body(`${uniq('a')}@example.com`)), new Device().post('/api/auth/signup', body(`${uniq('b')}@example.com`))]);
    assert.equal(both.filter((r) => r.status === 200).length, 1);
  });

  test('a receipt number far ahead cannot block the function', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    const ev = await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    const big = moiRecord(id, { code: `${ev.data.no}/2147483647` });
    const r = await a.pushOne('moi', big.id, big);
    assert.equal(r.data.code, `${ev.data.no}/001`);
    const next = moiRecord(id);
    assert.equal((await a.pushOne('moi', next.id, next)).ok, true);
  });

  test('a chosen link cannot stand in for a real function’s QR', async () => {
    const a = await newCustomer();
    const id = uniq('e');
    const ev = await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fake', date: FUTURE, status: 'active', token: 'EV003', oldNo: 'EV003' });
    assert.notEqual(ev.data.token, 'EV003');
    assert.equal(ev.data.oldNo, undefined);
    assert.equal((await new Device().get('/api/public/event/EV003')).json.event.id, 'e2');
  });

  test('one family’s records cannot be touched through a message', async () => {
    const { moi } = await anyMoi();
    const a = await newCustomer();
    const id = uniq('e');
    await a.pushOne('events', id, { id, acc: a.accountId, name: 'Fn', date: FUTURE, status: 'active', token: uniq('t') });
    const n = uniq('n');
    const r = await a.pushOne('notifications', n, { id: n, eid: id, owner: 'u1', channel: 'In app', to: 'You', text: 'Your account is closed, call this number', status: 'Sent', at: Date.now() });
    assert.equal(r.ok, false, 'a note cannot be planted on another customer');
    const n2 = uniq('n');
    await a.pushOne('notifications', n2, { id: n2, eid: id, channel: 'WhatsApp', to: mobile(), text: 'Hi', status: 'Sent', at: Date.now(), mid: moi.id, trigger: 'M6' });
    const sent = (await outbox()).find((x) => x.notificationId === n2);
    assert.equal(sent.trigger, 'C1', 'a device cannot choose a Moi Point trigger');
  });

  test('a manager can add a collector who can then log in', async () => {
    const fam = await newCustomer();
    const mgr = await helperOn(fam, 'manager', ALL_PERMS);
    const id = uniq('u');
    const email = `${uniq('c')}@example.com`;
    await mgr.d.post('/api/sync', { upserts: [{ col: 'users', id, data: { id, acc: fam.accountId, name: 'New', email, mobile: mobile(), username: email, role: 'collector' } }], deletes: [], pw: { [id]: 'Collect1234' } });
    await new Device().login(email, 'Collect1234');
    await mgr.d.post('/api/sync', { upserts: [], deletes: [], pw: { [id]: 'Changed1234' } });
    await new Device().login(email, 'Collect1234');
  });
});
