// Server-sent events parser (WHATWG HTML, "Interpreting an event stream"), fed with decoded text chunks.
// Lines end with CRLF, LF or CR; a blank line dispatches the event; lines starting with ':' are comments.

export interface SseEvent {
    event: string;
    data: string;
}

export class SseParser {
    private line = '';
    private afterCR = false; // the previous chunk ended with CR: a leading LF belongs to that line ending
    private type = '';
    private data: string[] = [];
    private started = false; // a byte order mark is dropped at the start of the stream only

    // characters waiting for the end of an event: the line in progress and the data lines
    get pending(): number {
        return this.line.length + this.data.reduce((size, data) => size + data.length + 1, 0);
    }

    push(chunk: string): SseEvent[] {
        if (!this.started && chunk) {
            this.started = true;
            if (chunk.startsWith('\uFEFF')) chunk = chunk.slice(1);
        }
        const events: SseEvent[] = [];
        for (const char of chunk) {
            if (this.afterCR) {
                this.afterCR = false;
                if (char === '\n') continue;
            }
            if (char === '\r' || char === '\n') {
                this.afterCR = char === '\r';
                const event = this.endLine(this.line);
                this.line = '';
                if (event) events.push(event);
                continue;
            }
            this.line += char;
        }
        return events;
    }

    private endLine(line: string): SseEvent | undefined {
        if (line === '') {
            const event = this.data.length ? { event: this.type || 'message', data: this.data.join('\n') } : undefined;
            this.type = '';
            this.data = [];
            return event;
        }
        if (line.startsWith(':')) return;

        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);

        if (field === 'event') this.type = value;
        else if (field === 'data') this.data.push(value);
    }
}
