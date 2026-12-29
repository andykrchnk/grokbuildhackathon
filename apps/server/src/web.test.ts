import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { createAuth } from './auth.ts';
import { createHttpHandler, type HttpOptions } from './http.ts';
import { createPlaces } from './places.ts';
import { opensLanding } from './web.ts';

const outside = await mkdtemp(join(tmpdir(), 'web-'));

const webDist = join(outside, 'dist');

await writeFile(join(outside, 'package.json'), '<title>Secret</title>');
await mkdir(join(webDist, 'assets'), { recursive: true });
await mkdir(join(webDist, 'welcome'));
await writeFile(join(webDist, 'index.html'), '<title>App</title><script>start()</script>');
await writeFile(join(webDist, 'welcome/index.html'), '<title>Landing</title><script>look()</script>');
await writeFile(join(webDist, 'welcome/behind.html'), '<title>Behind</title>');
await writeFile(join(webDist, 'assets/index-abc.js'), 'start()');
await writeFile(join(webDist, 'share.jpg'), 'picture');

afterAll(() => rm(outside, { recursive: true, force: true }));

const auth = createAuth({ ALLOWED_USERS: 'ana:' + (await Bun.password.hash('correct horse battery')), SESSION_SECRET: 's'.repeat(40) })!;

const site = (options: Partial<HttpOptions> = {}) =>
    createHttpHandler({
        app: { fetch: () => new Response('api') },
        root: '/nowhere',
        sandbox: {} as HttpOptions['sandbox'],
        places: createPlaces(),
        auth,
        webDist,
        production: true,
        ...options,
    });

const handle = await site();

const get = (path: string, headers: Record<string, string> = {}, from = handle) => from(new Request('https://app.example.com' + path, { headers }));

const titleOf = async (response: Response) => /<title>(.*)<\/title>/.exec(await response.text())?.[1];

async function signIn() {

    const response = await handle(
        new Request('https://app.example.com/auth/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ username: 'ana', password: 'correct horse battery' }),
        }),
    );

    return { cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}

describe('landing page', () => {

    test('is the start page for visitors, and the app is for whoever is signed in', async () => {

        const session = await signIn();

        expect(await titleOf(await get('/'))).toBe('Landing');
        expect(await titleOf(await get('/', session))).toBe('App');
        expect(await titleOf(await get('/', { cookie: session.cookie + 'x' }))).toBe('Landing');

        // One address with two pages, so nothing on the way may keep one of them for everybody.
        for (const headers of [{}, session]) {

            const response = await get('/', headers);

            expect(response.headers.get('vary')).toContain('Cookie');
            expect(response.headers.get('cache-control')).toBe('no-cache');
        }
    });

    test('stays out of the way of every address of the app', async () => {

        for (const path of ['/sign-in', '/privacy', '/?design=one', '/?experiment=one', '/?sign-in=expired&with=google', '/?account=delete', '/?%64esign=one', '/unknown'])
            expect(await titleOf(await get(path))).toBe('App');
    });

    test('also opens from a link that another site has added something to', async () => {

        for (const path of ['/?', '/?utm_source=news', '/?fbclid=abc']) expect(await titleOf(await get(path))).toBe('Landing');

        expect(opensLanding('/?utm_source=news')).toBe(true);
        expect(opensLanding('/?utm_source=news&design=one')).toBe(false);
    });

    test('has an address of its own, also for whoever is signed in', async () => {

        const session = await signIn();

        for (const path of ['/welcome', '/welcome/', '/welcome/index.html']) expect(await titleOf(await get(path, session))).toBe('Landing');

        expect(await titleOf(await get('/welcome/behind.html', session))).toBe('Behind');
    });

    test('does not stand before an app without a sign-in, nor in a build without it', async () => {

        expect(await titleOf(await get('/', {}, await site({ auth: undefined })))).toBe('App');

        const bare = await mkdtemp(join(tmpdir(), 'web-bare-'));

        await writeFile(join(bare, 'index.html'), '<title>App</title>');

        const without = await site({ webDist: bare });

        for (const path of ['/', '/welcome']) expect(await titleOf(await get(path, {}, without))).toBe('App');

        await rm(bare, { recursive: true });
    });

    test('may run its own inline scripts', async () => {

        const policy = (await get('/')).headers.get('content-security-policy')!;

        for (const code of ['start()', 'look()']) expect(policy).toContain(`'sha256-${new Bun.CryptoHasher('sha256').update(code).digest('base64')}'`);
    });
});

describe('pages in the repository', () => {

    // Nothing builds them, so nothing else notices a wrong address.
    test('name only files that exist and pages of the app', async () => {

        const folder = join(import.meta.dir, '../../web/public');

        const read = (name: string) => readFile(join(folder, name), 'utf8');

        const styles = [...(await read('welcome/css/site.css')).matchAll(/url\("([^"]*)"\)/g)].map((match) => new URL(match[1]!, 'http://localhost/welcome/css/').pathname);

        expect(styles).toEqual(['/welcome/fonts/plus-jakarta-sans.woff2']);

        for (const page of ['welcome/index.html', 'welcome/behind.html']) {

            // The preview of a shared link and the search engines need the whole address.
            const html = (await read(page)).replaceAll('"https://tendon.oryks.org/', '"/');

            const addresses = [...html.matchAll(/"([^"\s]*)"/g)].map((match) => match[1]!).filter((address) => address.startsWith('/'));

            expect(addresses).toContain('/welcome/stills/share.png');

            for (const address of [...addresses, ...styles]) {

                const path = address.split('#')[0]!;

                if (!['/', '/sign-in', '/privacy', '/welcome'].includes(path)) expect([address, await Bun.file(join(folder, path)).exists()]).toEqual([address, true]);
            }

            expect(html).not.toMatch(/\b(?:src|srcset|href|data-still|data-tall)="(?!\/|#|https:)/);
        }
    });

    test('of the app name only icons and fonts that exist', async () => {

        const folder = join(import.meta.dir, '../../web');

        const files = await Promise.all(['src/routes/__root.tsx', 'src/shared/theme.css', 'public/site.webmanifest'].map((name) => readFile(join(folder, name), 'utf8')));

        const addresses = files.flatMap((text) => [...text.matchAll(/["'](\/[^"'\s]+\.\w+)["']/g)].map((match) => match[1]!));

        for (const icon of ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/site.webmanifest', '/maskable-512.png']) expect(addresses).toContain(icon);

        for (const address of addresses) expect([address, await Bun.file(join(folder, 'public', address)).exists()]).toEqual([address, true]);
    });
});

describe('web files', () => {

    test('are kept for good only when their name changes with them', async () => {

        expect((await get('/assets/index-abc.js')).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

        // The page of the app answers for a file of an older build, and must not be kept in its place.
        for (const path of ['/assets/index-old.js', '/share.jpg', '/welcome/index.html', '/privacy']) expect((await get(path)).headers.get('cache-control')).toBe('no-cache');
    });

    test('are not sent again while they are the same', async () => {

        const session = await signIn();

        const tag = (await get('/')).headers.get('etag')!;

        const again = await get('/', { 'if-none-match': tag });

        expect(again.status).toBe(304);
        expect(await again.text()).toBe('');
        expect(again.headers.get('vary')).toContain('Cookie');

        // After a sign-in the same address has another page.
        expect(await titleOf(await get('/', { ...session, 'if-none-match': tag }))).toBe('App');
    });

    test('are sent again when their text changes, and not when only their time does', async () => {

        const folder = await mkdtemp(join(tmpdir(), 'web-new-'));

        const page = join(folder, 'index.html');

        const from = await site({ webDist: folder });

        await writeFile(page, '<title>8.53 m</title>');

        const tag = (await get('/', {}, from)).headers.get('etag')!;

        // A build copies every file, also those that nobody has changed.
        await utimes(page, new Date(), new Date(2030, 0, 1));
        expect((await get('/', { 'if-none-match': tag }, from)).status).toBe(304);

        await writeFile(page, '<title>8.63 m</title>');
        await utimes(page, new Date(), new Date(2031, 0, 1));
        expect(await titleOf(await get('/', { 'if-none-match': tag }, from))).toBe('8.63 m');

        await rm(folder, { recursive: true });
    });

    test('come from this folder only', async () => {

        for (const path of ['/../package.json', '/%2e%2e%2fpackage.json', '/assets/..%2f..%2fpackage.json', '/assets', '//', '///', '//?a=b', '//privacy', '//etc/hosts'])
            expect(await titleOf(await get(path))).toBe('App');

        expect(await (await get('//share.jpg')).text()).toBe('picture');

        expect((await get('/%00')).status).toBe(400);
        expect((await get('/%zz')).status).toBe(400);
        expect((await get('/' + 'a'.repeat(501))).status).toBe(400);
    });
});
