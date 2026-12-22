import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appendDictation, locateMentions, pickVoice, sentenceAt, sentencesOf, withoutEcho } from './words.ts';

const said = 'Frame just finished the mast, and Drive is fitting the four wheels. Should we make the wheels bigger?';

test('the app does not take its own voice for the user', () => {

    assert.equal(withoutEcho('frame just finished the mast and drive is', said), '');
    // Starts in the middle, with a misheard word.
    assert.equal(withoutEcho('drive is fitting the for wheels', said), '');
    assert.equal(withoutEcho('', said), '');
});

test('what the user says over it is kept without the echo before it', () => {

    assert.equal(withoutEcho('frame just finished the mast and what does it weigh now', said), 'what does it weigh now');
    assert.equal(withoutEcho('no make it out of steel', said), 'no make it out of steel');
    assert.equal(withoutEcho('frame just finished stop', said), 'stop');
    assert.equal(withoutEcho('rameno je hotové počkaj', 'Rameno je hotové a skúšame ho.'), 'počkaj');
});

test('without anything being said all words are the user’s', () => {

    assert.equal(withoutEcho(' yes ', ''), 'yes');
});

test('sentences keep their place in the text, and numbers do not end one', () => {

    const text = 'It weighs 2.5 kilograms. The mast is steel.';

    assert.deepEqual(
        sentencesOf(text, 'en').map((sentence) => [sentence.text, text.slice(sentence.start, sentence.start + sentence.text.length)]),
        [
            ['It weighs 2.5 kilograms.', 'It weighs 2.5 kilograms.'],
            ['The mast is steel.', 'The mast is steel.'],
        ],
    );
    assert.equal(sentenceAt(text, 30, 'en').text, 'The mast is steel.');
    assert.equal(sentenceAt('', 0).text, '');
});

test('mentions are found in reading order, also when a word comes twice', () => {

    const text = 'The wheel holds. Another wheel slips on the rear axle.';

    const found = locateMentions(text, [
        { text: 'rear axle', kind: 'part', name: 'axle-2' },
        { text: 'wheel', kind: 'part', name: 'wheel-1' },
        { text: 'wheel', kind: 'part', name: 'wheel-2' },
        { text: 'mast', kind: 'part', name: 'mast' },
    ]);

    assert.deepEqual(
        found.map(({ name, start, end }) => [name, text.slice(start, end), start]),
        [
            ['wheel-1', 'wheel', 4],
            ['wheel-2', 'wheel', 25],
            ['axle-2', 'rear axle', 44],
        ],
    );
});

test('the most natural voice of the language reads', () => {

    const voice = (name: string, lang: string, preferred = false) => ({ name, lang, default: preferred });

    const voices = [voice('Albert', 'en-US', true), voice('Samantha', 'en-US'), voice('Google UK English', 'en-GB'), voice('Laura', 'sk-SK'), voice('Ava (Premium)', 'en-US')];

    assert.equal(pickVoice(voices, 'en-US')?.name, 'Ava (Premium)');
    assert.equal(pickVoice(voices.slice(0, 2), 'en-US')?.name, 'Samantha');
    assert.equal(pickVoice(voices, 'sk')?.name, 'Laura');
    assert.equal(pickVoice([voice('Laura', 'sk_SK')], 'sk-SK')?.name, 'Laura');
    assert.equal(pickVoice(voices, 'hu-HU'), undefined);
});

test('dictated words follow what is written', () => {

    assert.equal(appendDictation('', 'make the mast taller'), 'Make the mast taller');
    assert.equal(appendDictation('Make it', 'taller'), 'Make it taller');
    assert.equal(appendDictation('Done.', 'now paint it'), 'Done. Now paint it');
    assert.equal(appendDictation('Make it ', ' '), 'Make it ');
});
