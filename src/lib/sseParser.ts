/**
 * Incremental parser for a text/event-stream body, following the WHATWG HTML
 * standard ("Interpreting an event stream"). The stream hooks read the body with
 * fetch (EventSource cannot send our headers), so they parse it themselves; this
 * keeps that parsing in one tested place.
 *
 * Feed it decoded text as it arrives, in chunks of any size: a line or an event may
 * span chunks. It calls onEvent once per dispatched event.
 */

export interface SseEvent {
  /** The event field, or "message" when the event had none. */
  type: string;
  /** The data lines, joined with "\n". */
  data: string;
  /** The last event ID as of this event ("" if the stream has sent none yet). */
  lastEventId: string;
}

export interface SseParser {
  /** Parse the next piece of the body. */
  push(chunk: string): void;
  /** The last event ID seen on the stream: what a reconnect sends as Last-Event-ID. */
  readonly lastEventId: string;
}

export function createSseParser(
  onEvent: (event: SseEvent) => void,
  initialLastEventId = "",
): SseParser {
  let buffer = "";
  let eventType = "";
  let data = "";
  let lastEventId = initialLastEventId;

  const dispatch = () => {
    // An event with no data line is not dispatched; its fields are dropped.
    if (data === "") {
      eventType = "";
      return;
    }
    const event = {
      type: eventType || "message",
      data: data.endsWith("\n") ? data.slice(0, -1) : data,
      lastEventId,
    };
    eventType = "";
    data = "";
    onEvent(event);
  };

  const processLine = (line: string) => {
    if (line === "") {
      dispatch();
      return;
    }
    if (line.startsWith(":")) return; // comment (keep-alive)

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1); // one space only

    switch (field) {
      case "event":
        eventType = value;
        break;
      case "data":
        data += value + "\n";
        break;
      case "id":
        if (!value.includes("\0")) lastEventId = value;
        break;
      // "retry" is ignored: the hooks run their own backoff. Unknown fields too.
    }
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let start = 0;
      for (let i = 0; i < buffer.length; i++) {
        const c = buffer[i];
        if (c !== "\n" && c !== "\r") continue;
        // A "\r" that ends the chunk may be the first half of "\r\n": wait for more.
        if (c === "\r" && i === buffer.length - 1) break;
        processLine(buffer.slice(start, i));
        if (c === "\r" && buffer[i + 1] === "\n") i++;
        start = i + 1;
      }
      buffer = buffer.slice(start);
    },
    get lastEventId() {
      return lastEventId;
    },
  };
}
