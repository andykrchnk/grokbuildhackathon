import { env } from './env.ts';

/**
 * The one address of a page that search engines should list, for `<link rel="canonical">`. It belongs into the page
 * and not into the `head` of its route: the built HTML is the same for every address, and what the start page puts
 * into its `head` ends up there and would hold for all of them.
 */
export const canonical = (path: string) => new URL(path, env.VITE_SITE_URL).href;

// What a chat or social network shows for a shared link. Every address gives the same
// preview: project names stay private, because whoever builds the preview is not signed in.

const title = env.VITE_APP_NAME + ': describe a machine, watch it get built';

const description = 'AI agents model, simulate and refine your mechanical design in 3D, from one sentence to parts you can export.';

/** 1200 x 630, with the name and a headline on its left half. */
export const sharePicture = {
    src: '/share.jpg',
    alt: 'A yellow lattice desk crane with a hand winch and a hook, modeled in ' + env.VITE_APP_NAME,
};

const image = {
    url: new URL(sharePicture.src, env.VITE_SITE_URL).href,
    type: 'image/jpeg',
    width: '1200',
    height: '630',
    alt: sharePicture.alt,
};

export const shareMeta = [
    { name: 'description', content: description },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: env.VITE_APP_NAME },
    { property: 'og:locale', content: 'en_US' },
    { property: 'og:url', content: canonical('/') },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    { property: 'og:image', content: image.url },
    { property: 'og:image:type', content: image.type },
    { property: 'og:image:width', content: image.width },
    { property: 'og:image:height', content: image.height },
    { property: 'og:image:alt', content: image.alt },
    { name: 'twitter:card', content: 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    { name: 'twitter:image', content: image.url },
    { name: 'twitter:image:alt', content: image.alt },
];

/** Tells search engines and AI tools what the site is. `public/llms.txt` says the same in more words. */
export const structuredData = {
    '@context': 'https://schema.org',
    '@graph': [
        { '@type': 'WebSite', name: env.VITE_APP_NAME, url: canonical('/'), description, inLanguage: 'en' },
        {
            '@type': 'WebApplication',
            name: env.VITE_APP_NAME,
            url: canonical('/'),
            description,
            image: image.url,
            applicationCategory: 'DesignApplication',
            operatingSystem: 'Any',
            browserRequirements: 'Requires JavaScript and WebGL',
            creativeWorkStatus: 'Demo',
            dateCreated: '2026-12-18',
            award: '1st place, Grok Build Hackathon Vienna 2026',
            creator: ['Andy Kyrychenko', 'Nestor Mikljan', 'Samuel Uličný'].map((name) => ({ '@type': 'Person', name })),
            sameAs: 'https://github.com/andykrchnk/grokbuildhackathon',
        },
    ],
};
