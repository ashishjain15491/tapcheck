import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';
import { signIn, stillIn } from '../src/auth.ts';
import { closeBrowser, context, guard, open, PageFrozen, SessionExpired, type Run } from '../src/browser.ts';
import { check } from '../src/config.ts';

test('sign-in: a failed sign-in or an ended session names the page without its query, so a password or token sent there stays out', async () => {
    const tmp = mkdtempSync(`${tmpdir()}/tapcheck-signin-`);
    // A form with no method sends by GET, as one does before its script loads: the password lands in the address.
    const server = createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="en"><title>t</title><body><form action="/login"><input name="email"><input name="password" type="password"><button type="submit">Sign in</button></form></body></html>');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    after(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cfg = check({ baseUrl: base, out: tmp, sides: { member: { login: { form: { url: '/login', fields: { email: 'a@example.test', password: 'Secret P@ss' } } } } } }, tmp);
    await assert.rejects(signIn(cfg, cfg.sides[0]), (e: Error) => e.message.includes(`left the browser on ${base}/login (`) && !/password|Secret|P%40ss/.test(e.message));

    // A saved manual session that gets sent to the sign-in page has expired.
    const manual = check({ baseUrl: base, out: tmp, sides: { member: { login: 'manual' } } }, tmp);
    writeFileSync(`${tmp}/auth-member.json`, JSON.stringify({ cookies: [], origins: [] }));
    const redirect = createServer((_req, res) => res.writeHead(302, { location: `${base}/login` }).end());
    await new Promise<void>((done) => redirect.listen(0, '127.0.0.1', done));
    after(() => redirect.close());
    const there = `http://127.0.0.1:${(redirect.address() as AddressInfo).port}`;
    assert.equal(await stillIn(manual, { ...manual.sides[0], baseUrl: there }, `${tmp}/auth-member.json`), false);

    const r = { cfg, side: cfg.sides[0] } as Run;
    assert.throws(() => guard(r, '/orders', `${base}/login?token=abc123`), (e: Error) => e instanceof SessionExpired && e.message.includes(`${base}/login:`) && !e.message.includes('abc123'));
});

test('session: signedIn catches a sign-in form shown in place, and each context saves the session it ends with', async () => {
    const tmp = mkdtempSync(`${tmpdir()}/tapcheck-session-`);
    // Signed in, the app shows its account menu and hands out a new token on every request (as rotating refresh tokens
    // do); signed out it shows its sign-in form at the same address, with no redirect.
    let n = 0;
    const server = createServer((req, res) => {
        const ok = /sid=ok/.test(req.headers.cookie ?? '');
        // /hang: a page whose script never lets go once loaded, before it draws its account menu.
        if (req.url === '/hang') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="en"><title>t</title><body><script>addEventListener("load", () => setTimeout(() => { for (;;); }, 100))</script></body></html>');
        res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ok ? `sid=ok${++n}; Path=/` : 'seen=1; Path=/' })
            .end(`<!doctype html><html lang="en"><title>t</title><body>${ok ? '<nav id="account">Me</nav>' : '<form><input type="password" aria-label="Password"></form>'}</body></html>`);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    after(async () => { await closeBrowser(); server.close(); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cfg = check({ baseUrl: base, sides: { member: { login: 'manual', signedIn: '#account' } }, viewports: [{ name: 'desktop', width: 800, height: 600 }] }, tmp);
    const file = `${tmp}/auth-member.json`;
    const state = (sid: string) => writeFileSync(file, JSON.stringify({ cookies: [{ name: 'sid', value: sid, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    const r: Run = { cfg, side: cfg.sides[0], dir: tmp, auth: file, record: () => {}, crawl: { pages: [], hits: [], done: false } };

    state('ok0');
    let ctx = await context(r, cfg.viewports[0]);
    await open(r, await ctx.newPage(), '/#orders');
    await ctx.close();
    assert.match(readFileSync(file, 'utf8'), /"value": "ok[1-9]/); // the token it was handed, for the next context

    // Local storage: a token the page renews is saved, a filter the run changed is not, and one the user chose at sign-in stays.
    const origin = { origin: base, localStorage: [{ name: 'sb-app-auth-token', value: 't0' }, { name: 'filters', value: 'etfs=on' }] };
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), origins: [origin] }));
    ctx = await context(r, cfg.viewports[0]);
    const page = await ctx.newPage();
    await open(r, page, '/#orders');
    await page.evaluate(() => { localStorage.setItem('sb-app-auth-token', 't1'); localStorage.setItem('filters', 'etfs=off'); localStorage.setItem('tab', 'saved'); });
    await ctx.close();
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).origins, [{ origin: base, localStorage: [{ name: 'sb-app-auth-token', value: 't1' }, { name: 'filters', value: 'etfs=on' }] }]);

    // Before a run: a saved session that still shows the account menu is kept; one that shows the form in place is not.
    state('ok0');
    assert.equal(await stillIn(cfg, cfg.sides[0], file), true);
    assert.match(readFileSync(file, 'utf8'), /"value": "ok[1-9]/); // the token renewed on that visit is kept
    state('gone');
    assert.equal(await stillIn(cfg, cfg.sides[0], file), false);

    ctx = await context(r, cfg.viewports[0]);
    await assert.rejects(open(r, await ctx.newPage(), '/#orders'), (e: Error) => e instanceof SessionExpired && /#account/.test(e.message) && /LOGIN=1/.test(e.message));
    await ctx.close();
    assert.doesNotMatch(readFileSync(file, 'utf8'), /seen/); // an ended session isn't saved over the last copy

    // A page that hangs isn't a sign-out: it stops the part as PageFrozen, which says so, and not as a plain SessionExpired.
    state('ok0');
    ctx = await context(r, cfg.viewports[0]);
    await assert.rejects(open(r, await ctx.newPage(), '/hang'), (e: Error) => e instanceof PageFrozen && /stopped responding/.test(e.message) && !/LOGIN=1/.test(e.message));
    await ctx.close();

    // A context without the session (a signed-out check) is neither checked nor saved.
    ctx = await context(r, cfg.viewports[0], false);
    await open(r, await ctx.newPage(), '/');
    await ctx.close();
    assert.doesNotMatch(readFileSync(file, 'utf8'), /seen/);
});
