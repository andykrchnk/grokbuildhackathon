import { env } from './env.ts';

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
    { property: 'og:url', content: new URL('/', env.VITE_SITE_URL).href },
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
