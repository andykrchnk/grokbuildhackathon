import assert from 'node:assert/strict';
import { test } from 'node:test';

import { placeCallouts, type Box, type Callout } from './callouts.ts';

const frame: Box = { left: 12, top: 60, right: 1188, bottom: 788 };

const model: Box = { left: 400, top: 250, right: 800, bottom: 600 };

const tag = (key: string, x: number, y: number, extra: Partial<Callout> = {}): Callout => ({ key, x, y, width: 160, height: 24, ...extra });

const boxes = (callouts: Callout[], places: Map<string, { x: number; y: number }>) =>
    callouts.map(({ key, width, height }) => {

        const { x, y } = places.get(key)!;

        return { left: x, top: y, right: x + width, bottom: y + height };
    });

const touch = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test('seven tags on one part neither overlap nor cover the model', () => {

    const callouts = [1, 2, 3, 4, 5, 6, 7].map((key) => tag('' + key, 700, 400));

    const placed = boxes(callouts, placeCallouts(callouts, { frame, model, obstacles: [] }));

    for (const [index, box] of placed.entries()) {

        assert.ok(!touch(box, model), 'covers the model');

        for (const other of placed.slice(index + 1)) assert.ok(!touch(box, other), 'covers a tag');
    }
});

test('a tag stands on the near side of the model and clear of the tools', () => {

    const tools: Box = { left: 810, top: 60, right: 1188, bottom: 700 };

    const free = placeCallouts([tag('a', 780, 400)], { frame, model, obstacles: [] }).get('a')!;

    assert.ok(free.x >= model.right);

    const [box] = boxes([tag('a', 780, 400)], placeCallouts([tag('a', 780, 400)], { frame, model, obstacles: [tools] }));

    assert.ok(!touch(box!, tools) && !touch(box!, model));
});

test('a tag stays on the canvas when the model fills it', () => {

    const all: Box = { left: -500, top: -500, right: 2000, bottom: 2000 };

    const [box] = boxes([tag('a', 1180, 70)], placeCallouts([tag('a', 1180, 70)], { frame, model: all, obstacles: [] }));

    assert.ok(box!.left >= frame.left && box!.right <= frame.right && box!.top >= frame.top && box!.bottom <= frame.bottom);
});

test('a small move of the part does not send its tag to the other side', () => {

    // Tall, so both sides are closer than the space above it.
    const tower: Box = { left: 500, top: 80, right: 700, bottom: 780 };

    const first = placeCallouts([tag('a', 604, 400)], { frame, model: tower, obstacles: [] }).get('a')!;

    const second = placeCallouts([tag('a', 596, 400, { at: first })], { frame, model: tower, obstacles: [] }).get('a')!;

    assert.ok(first.x >= tower.right);

    assert.ok(Math.abs(second.x - first.x) < 1);
});

test('no line runs behind the tag of another agent on the same part', () => {

    const callouts = ['a', 'b', 'c', 'd'].map((key, index) => tag(key, 690 + index * 8, 400));

    const places = placeCallouts(callouts, { frame, model, obstacles: [] });

    const placed = boxes(callouts, places);

    for (const [index, { x, y }] of callouts.entries()) {

        const own = placed[index]!;

        const end = { x: Math.max(own.left, Math.min(own.right, x)), y: Math.max(own.top, Math.min(own.bottom, y)) };

        for (const [other, box] of placed.entries())
            for (let step = 0; step <= 100 && other !== index; step++) {

                const at = { x: x + ((end.x - x) * step) / 100, y: y + ((end.y - y) * step) / 100 };

                assert.ok(!(at.x > box.left && at.x < box.right && at.y > box.top && at.y < box.bottom), 'line ' + index + ' behind tag ' + other);
            }
    }
});
