import { describe, it, expect } from "vitest";
import { createSseParser, type SseEvent } from "@/lib/sseParser";

const parse = (chunks: string[], initialId?: string) => {
  const events: SseEvent[] = [];
  const parser = createSseParser((e) => events.push(e), initialId);
  for (const c of chunks) parser.push(c);
  return { events, parser };
};

describe("createSseParser", () => {
  it("dispatches an event at the blank line, with its type and data", () => {
    const { events } = parse(['event: run.status\ndata: {"a":1}\n\n']);
    expect(events).toEqual([
      { type: "run.status", data: '{"a":1}', lastEventId: "" },
    ]);
  });

  it('defaults the type to "message"', () => {
    expect(parse(["data: x\n\n"]).events[0].type).toBe("message");
  });

  it("joins multi-line data with a newline", () => {
    expect(parse(["data: one\ndata: two\n\n"]).events[0].data).toBe("one\ntwo");
  });

  it("strips one leading space only, and keeps the rest of the value", () => {
    const { events } = parse(["data:  two spaces \ndata:none\n\n"]);
    expect(events[0].data).toBe(" two spaces \nnone");
  });

  it("accepts CRLF, CR and LF line endings", () => {
    const { events } = parse([
      "event: a\r\ndata: 1\r\n\r\n",
      "event: b\rdata: 2\r\r",
      "event: c\ndata: 3\n\n",
    ]);
    expect(events.map((e) => [e.type, e.data])).toEqual([
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ]);
  });

  it("handles lines and events split across chunks, CRLF included", () => {
    const { events } = parse([
      "eve",
      "nt: x\r",
      '\ndata: {"k"',
      ":2}\r",
      "\n",
      "\r\n",
    ]);
    expect(events).toEqual([{ type: "x", data: '{"k":2}', lastEventId: "" }]);
  });

  it("ignores comments, unknown fields and retry", () => {
    const { events } = parse([": keep-alive\nretry: 5\nfoo: bar\ndata: d\n\n"]);
    expect(events).toEqual([{ type: "message", data: "d", lastEventId: "" }]);
  });

  it("treats a line without a colon as a field with an empty value", () => {
    const { events } = parse(["data\ndata\n\n"]);
    expect(events[0].data).toBe("\n");
  });

  it("does not dispatch an event without data, and drops its type", () => {
    const { events } = parse(["event: lonely\n\ndata: next\n\n"]);
    expect(events).toEqual([
      { type: "message", data: "next", lastEventId: "" },
    ]);
  });

  it("keeps the last event ID across events, ignoring one with a NUL", () => {
    const { events, parser } = parse([
      "id: 7\ndata: a\n\n",
      "data: b\n\n",
      "id: bad\0id\ndata: c\n\n",
      "id: 9\n\n",
    ]);
    expect(events.map((e) => e.lastEventId)).toEqual(["7", "7", "7"]);
    expect(parser.lastEventId).toBe("9");
  });

  it("starts from the ID a reconnect resumes after", () => {
    const { events, parser } = parse(["data: a\n\n"], "41");
    expect(events[0].lastEventId).toBe("41");
    expect(parser.lastEventId).toBe("41");
  });

  it("holds an unfinished event until its blank line arrives", () => {
    const { events } = parse(["data: partial\n"]);
    expect(events).toEqual([]);
  });
});
