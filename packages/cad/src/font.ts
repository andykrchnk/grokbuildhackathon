// The classic 5 × 7 ASCII font, one byte per column with the top row in the lowest bit. Codes 32–126.
const GLYPHS = Buffer.from(
    [
        '0000000000',
        '00005f0000',
        '0007000700',
        '147f147f14',
        '242a7f2a12',
        '2313086462',
        '3649562050',
        '0008070300',
        '001c224100',
        '0041221c00',
        '2a1c7f1c2a',
        '08083e0808',
        '0080703000',
        '0808080808',
        '0000606000',
        '2010080402',
        '3e5149453e',
        '00427f4000',
        '7249494946',
        '2141494d33',
        '1814127f10',
        '2745454539',
        '3c4a494931',
        '4121110907',
        '3649494936',
        '464949291e',
        '0000140000',
        '0040340000',
        '0008142241',
        '1414141414',
        '0041221408',
        '0201590906',
        '3e415d594e',
        '7c1211127c',
        '7f49494936',
        '3e41414122',
        '7f4141413e',
        '7f49494941',
        '7f09090901',
        '3e41415173',
        '7f0808087f',
        '00417f4100',
        '2040413f01',
        '7f08142241',
        '7f40404040',
        '7f021c027f',
        '7f0408107f',
        '3e4141413e',
        '7f09090906',
        '3e4151215e',
        '7f09192946',
        '2649494932',
        '03017f0103',
        '3f4040403f',
        '1f2040201f',
        '3f4038403f',
        '6314081463',
        '0304780403',
        '6159494d43',
        '007f414141',
        '0204081020',
        '004141417f',
        '0402010204',
        '4040404040',
        '0003070800',
        '2054547840',
        '7f28444438',
        '3844444428',
        '384444287f',
        '3854545418',
        '00087e0902',
        '18a4a49c78',
        '7f08040478',
        '00447d4000',
        '2040403d00',
        '7f10284400',
        '00417f4000',
        '7c04780478',
        '7c08040478',
        '3844444438',
        'fc18242418',
        '18242418fc',
        '7c08040408',
        '4854545424',
        '04043f4424',
        '3c4040207c',
        '1c2040201c',
        '3c4030403c',
        '4428102844',
        '4c9090907c',
        '4464544c44',
        '0008364100',
        '0000770000',
        '0041360800',
        '0201020402',
    ].join(''),
    'hex',
);

/** Pixels per font dot. */
const SCALE = 2;

const ADVANCE = 6 * SCALE;

export const TEXT_HEIGHT = 7 * SCALE;

export function textWidth(text: string) {

    return Math.max(0, text.length * ADVANCE - SCALE);
}

function dot(code: number, column: number, row: number) {

    if (column < 0 || column > 4 || row < 0 || row > 7) return 0;

    return (GLYPHS[(code - 32) * 5 + column] >> row) & 1;
}

/** Calls paint for every pixel of the text with its coverage from 0 to 1. x and y are the top left corner. */
export function eachTextPixel(text: string, x: number, y: number, paint: (x: number, y: number, coverage: number) => void) {

    for (let i = 0; i < text.length; i++) {

        const code = text.charCodeAt(i);

        // The font covers printable ASCII only.
        const glyph = code >= 32 && code < 127 ? code : 63;

        for (let py = 0; py < 8 * SCALE; py++)
            for (let px = 0; px < 5 * SCALE; px++) {

                const column = Math.floor(px / SCALE),
                    row = Math.floor(py / SCALE);

                // A half tone in the inner corners of a diagonal smooths its steps.
                const corner = dot(glyph, column + (px % SCALE ? 1 : -1), row) && dot(glyph, column, row + (py % SCALE ? 1 : -1));

                const coverage = dot(glyph, column, row) ? 1 : corner ? 0.4 : 0;

                if (coverage) paint(x + i * ADVANCE + px, y + py, coverage);
            }
    }
}
