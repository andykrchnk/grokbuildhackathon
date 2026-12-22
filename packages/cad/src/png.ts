import { deflateSync } from 'node:zlib';

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {

    let c = n;

    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;

    return c;
});

function chunk(type: string, data: Uint8Array) {

    const bytes = new Uint8Array(12 + data.length);

    const view = new DataView(bytes.buffer);

    view.setUint32(0, data.length);
    bytes.set(new TextEncoder().encode(type), 4);
    bytes.set(data, 8);

    let crc = 0xffffffff;

    for (let i = 4; i < 8 + data.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);

    view.setUint32(8 + data.length, ~crc >>> 0);

    return bytes;
}

/** Encodes 8-bit RGB rows as a PNG. */
export function encodePNG(rgb: Uint8Array, width: number, height: number): Uint8Array {

    const stride = width * 3;

    const rows = new Uint8Array((stride + 1) * height);

    // "Up" stores the difference to the row above: flat areas and vertical edges become zeros.
    for (let y = 0; y < height; y++) {

        const at = y * (stride + 1);

        rows[at] = 2;

        for (let x = 0; x < stride; x++) rows[at + 1 + x] = rgb[y * stride + x] - (y ? rgb[(y - 1) * stride + x] : 0);
    }

    const header = new Uint8Array(13);

    const view = new DataView(header.buffer);

    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 2, 0, 0, 0], 8);

    return new Uint8Array(Buffer.concat([Uint8Array.from(SIGNATURE), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 6 })), chunk('IEND', new Uint8Array(0))]));
}
