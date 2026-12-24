import { expect, test } from 'bun:test';

import { ADDITIONS_MAX } from '@repo/types';

import { createAdditions } from './additions.ts';

function setup(request = 'Build a cart') {

    const events: { type: string }[] = [];

    return { events, additions: createAdditions({ request, emit: (event) => events.push(event) }) };
}

test('a new conversation of the same run starts with everything the user added', () => {

    const { additions, events } = setup();

    expect(additions.brief('Build a cart')).toBe('Build a cart');
    additions.add({ id: 'a', text: 'Use steel' });
    additions.read();
    additions.add({ id: 'b', text: 'Add a handle' });

    const brief = additions.brief('Build a cart');

    expect(brief).toStartWith('Build a cart\n');
    expect(brief).toContain('Use steel');
    expect(brief).toContain('Add a handle');
    expect(events.filter((event) => event.type === 'agent.addition.read')).toHaveLength(2);
    // The new conversation knows it all from the start.
    expect(additions.waiting()).toBe(false);
    expect(additions.last()).toBeUndefined();
});

test('the lead is asked again after every new message, and only once', () => {

    const { additions } = setup();

    additions.add({ id: 'a', text: 'Use steel' });
    expect(additions.last()).toContain('Use steel');
    expect(additions.last()).toContain('write only the word DONE');
    additions.add({ id: 'b', text: 'Add a handle' });
    expect(additions.last()).toContain('The user wrote to you');
    expect(additions.last()).toContain('write only the word DONE');
    expect(additions.last()).toBeUndefined();
    expect(additions.add({ id: 'c', text: 'Late' })).toBe(false);
    additions.reopen();
    expect(additions.add({ id: 'c', text: 'For the review' })).toBe(true);
});

test('a very long request is shortened without breaking a character, and a run takes a bounded number', () => {

    const { additions } = setup('x'.repeat(1499) + '😀 and more');

    for (let index = 0; index < ADDITIONS_MAX; index++) expect(additions.add({ id: 'a' + index, text: 'More' })).toBe(true);

    expect(additions.add({ id: 'over', text: 'More' })).toBe(false);

    const news = additions.read()!;

    expect(news.isWellFormed()).toBe(true);
    expect(news).not.toContain('and more');
});

test('only a bare confirmation is kept from the user', () => {

    const { additions } = setup();

    expect(additions.isConfirmation('DONE')).toBe(false);
    additions.add({ id: 'a', text: 'Use steel' });
    additions.read();
    // Not asked yet: this is all the user gets to read.
    expect(additions.isConfirmation('Done.')).toBe(false);
    additions.last();
    expect(additions.isConfirmation('**Done.**')).toBe(true);
    expect(additions.isConfirmation('Done, the cart is steel now.')).toBe(false);
});

test('the lead learns that a new size counts once its design is scored', () => {

    const { additions } = setup();

    additions.add({ id: 'a', text: 'Make it 140 mm tall' });
    expect(additions.read()).toContain('run_simulation still tests the old one until your design is scored');
});
