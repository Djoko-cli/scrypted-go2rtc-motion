import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SseParser, type SseEvent } from '../src/sse.ts';

// The exact bytes go2rtc writes (trace of the 9317deb build, .superpowers/trace-go2rtc/captures.txt):
// one event at the opening, then a comment every 15 s.
const GO2RTC = 'event: motion\ndata: {"motion":null}\n\n: ping\n\n';

function parse(...chunks: string[]): SseEvent[] {
    const parser = new SseParser();
    return chunks.flatMap(chunk => parser.push(chunk));
}

test('sse: one event in one chunk', () => {
    assert.deepEqual(parse('event: motion\ndata: {"motion":true}\n\n'), [{ event: 'motion', data: '{"motion":true}' }]);
});

test('sse: the go2rtc stream gives one event, the ping comment none', () => {
    assert.deepEqual(parse(GO2RTC), [{ event: 'motion', data: '{"motion":null}' }]);
});

test('sse: an event split at every possible position', () => {
    const text = 'event: motion\ndata: {"motion":false}\n\n';
    for (let i = 1; i < text.length; i++) {
        assert.deepEqual(parse(text.slice(0, i), text.slice(i)), [{ event: 'motion', data: '{"motion":false}' }], `cut at ${i}`);
    }
});

test('sse: the event is dispatched only at the blank line', () => {
    const parser = new SseParser();
    assert.deepEqual(parser.push('event: motion\ndata: {"motion":true}\n'), []);
    assert.deepEqual(parser.push('\n'), [{ event: 'motion', data: '{"motion":true}' }]);
});

test('sse: CRLF and CR line endings', () => {
    const expected = [{ event: 'motion', data: '{"motion":true}' }];
    assert.deepEqual(parse('event: motion\r\ndata: {"motion":true}\r\n\r\n'), expected);
    assert.deepEqual(parse('event: motion\rdata: {"motion":true}\r\r'), expected);
});

test('sse: a CRLF split between two chunks is one line ending', () => {
    // a lone CR followed by LF in the next chunk must not add an empty line, which would end the event early
    assert.deepEqual(parse('event: motion\r', '\ndata: {"motion":true}\r\n\r\n'), [{ event: 'motion', data: '{"motion":true}' }]);
});

test('sse: comments are ignored, even between fields', () => {
    assert.deepEqual(parse(': ping\n\n'), []);
    assert.deepEqual(parse('event: motion\n: note\ndata: {"motion":false}\n\n'), [{ event: 'motion', data: '{"motion":false}' }]);
});

test('sse: several data lines are joined by a line feed', () => {
    assert.deepEqual(parse('data: a\ndata: b\n\n'), [{ event: 'message', data: 'a\nb' }]);
});

test('sse: one space after the colon is dropped, not more', () => {
    assert.deepEqual(parse('data:x\n\n'), [{ event: 'message', data: 'x' }]);
    assert.deepEqual(parse('data:  x\n\n'), [{ event: 'message', data: ' x' }]);
});

test('sse: the event type resets after each event', () => {
    assert.deepEqual(parse('event: motion\ndata: 1\n\ndata: 2\n\n'), [
        { event: 'motion', data: '1' },
        { event: 'message', data: '2' },
    ]);
});

test('sse: an event without data is not dispatched', () => {
    assert.deepEqual(parse('event: motion\n\n'), []);
    assert.deepEqual(parse('event: motion\n\ndata: 3\n\n'), [{ event: 'message', data: '3' }]);
});

test('sse: a byte order mark at the start of the stream is dropped', () => {
    assert.deepEqual(parse('\uFEFFevent: motion\ndata: 1\n\n'), [{ event: 'motion', data: '1' }]);
    assert.deepEqual(parse('', '\uFEFFdata: 1\n\n'), [{ event: 'message', data: '1' }]);
});

test('sse: the size waiting for the end of an event', () => {
    const parser = new SseParser();
    parser.push('data: abc\ndata: de');
    assert.equal(parser.pending, 'abc'.length + 1 + 'data: de'.length);
    parser.push('\n\n');
    assert.equal(parser.pending, 0);
});

test('sse: id and retry fields are ignored', () => {
    assert.deepEqual(parse('id: 7\nretry: 100\nevent: motion\ndata: {"motion":true}\n\n'), [{ event: 'motion', data: '{"motion":true}' }]);
});
