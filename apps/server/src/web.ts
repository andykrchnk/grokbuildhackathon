import { normalize, resolve, sep } from 'node:path';

// The built web app: one page that the browser fills for every address, and next to it the landing page, which is
// made of plain files. Both come from the folder WEB_DIST.

const APP = 'index.html';

const LANDING = 'welcome/index.html';

/** What the app itself writes into the address of the start page. Other sites add names of their own to a link. */
const APP_QUERY = ['design', 'experiment', 'sign-in', 'account'];

/** Whether somebody who is not signed in gets the landing page at this address, a path with its query. */
export function opensLanding(address: string) {

    const { pathname, searchParams } = new URL('http://localhost' + address);

    return pathname === '/' && !APP_QUERY.some((name) => searchParams.has(name));
}

export function createWeb(webDist: string) {

    const tags = new Map<string, Promise<string>>();

    /** Changes with the content only, because every build gives all files a new time. */
    function tagOf(name: string) {

        const file = Bun.file(resolve(webDist, name));

        const version = [name, file.size, file.lastModified].join(':');

        const known = tags.get(version);

        if (known) return known;

        const tag = file.bytes().then((bytes) => `W/"${Bun.hash(bytes).toString(36)}"`);

        tags.set(version, tag);
        // A file that could not be read once gets another try.
        tag.catch(() => tags.delete(version));

        return tag;
    }

    /** The name of the file behind a path, if there is one. */
    async function find(path: string) {

        const target = resolve(webDist, normalize(path).replace(/^[/\\]+/, ''));

        if (!target.startsWith(webDist + sep) || !(await Bun.file(target).exists())) return undefined;

        return target.slice(webDist.length + 1);
    }

    /** Answers with a file, or tells the browser that the one it has kept is still the same. */
    async function send(request: Request, name: string) {

        const file = Bun.file(resolve(webDist, name));

        const headers = new Headers({ 'content-type': file.type });

        // The build puts a new name on everything in this folder that changes.
        if (name.startsWith('assets/')) {

            headers.set('cache-control', 'public, max-age=31536000, immutable');

            return new Response(file, { headers });
        }

        const tag = await tagOf(name);

        headers.set('cache-control', 'no-cache');
        headers.set('etag', tag);

        return request.headers.get('if-none-match')?.includes(tag) ? new Response(null, { status: 304, headers }) : new Response(file, { headers });
    }

    /** `visitor`: nobody is signed in, on a server where people sign in. */
    async function serve(request: Request, { visitor }: { visitor: boolean }) {

        const { pathname, search } = new URL(request.url);

        let path: string;

        try {

            path = decodeURIComponent(pathname);
        } catch {

            return new Response('Bad request', { status: 400 });
        }

        // The system refuses to look for a file with a name that long.
        if (path.includes('\0') || path.length > 500) return new Response('Bad request', { status: 400 });

        const start = opensLanding(pathname + search);

        const landing = /^\/welcome\/?$/.test(path) || (start && visitor);

        const response = await send(request, (await find(landing ? LANDING : path)) ?? APP);

        // The same address shows the app to somebody else.
        if (start) response.headers.set('vary', 'Cookie');

        return response;
    }

    /**
     * Both pages carry small inline scripts. Those of the app change with every build, so the hashes are
     * read from the pages at startup instead of allowing inline scripts.
     */
    async function scriptHashes() {

        const pages = await Promise.all(
            [APP, LANDING].map((name) =>
                Bun.file(resolve(webDist, name))
                    .text()
                    .catch(() => ''),
            ),
        );

        return [...pages.join('\n').matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
            .map((match) => `'sha256-${new Bun.CryptoHasher('sha256').update(match[1] ?? '').digest('base64')}'`)
            .join(' ');
    }

    return { serve, scriptHashes };
}
