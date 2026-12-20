import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
  act,
  renderHook,
} from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";
import chatbotAxios, { useChatbotApi } from "@/lib/chatbotApi";
import { useChatStream } from "@/hooks/useChatStream";
import { AuthContext } from "@/auth/useAuth";
import { ThemeProvider } from "@/context/ThemeContext";
import { LanguageProvider } from "@/context/LanguageContext";
import { Toaster } from "@/components/ui/toaster";
import { ChatMessage } from "@/components/ChatMessage";
import { ChatInput } from "@/components/ChatInput";
import { WelcomeScreen } from "@/components/WelcomeScreen";
import { KeyboardShortcutsHelp } from "@/components/KeyboardShortcutsHelp";
import Index from "@/pages/Index";
import ChatPage from "@/pages/ChatPage";
import App from "@/App";

/**
 * The chatbot UI: its REST client (over a fake axios transport), the SSE
 * stream hook (over a fake fetch), and the two pages and their components.
 */

// ── fake REST transport ─────────────────────────────────────────────────────

type Reply = { status?: number; data?: unknown };
type Route = (c: InternalAxiosRequestConfig) => Reply | undefined;
const net = { sent: [] as InternalAxiosRequestConfig[], routes: [] as Route[] };
const on =
  (method: string, url: string, reply: Reply): Route =>
  (c) =>
    c.method === method && c.url === url ? reply : undefined;
const body = (c?: InternalAxiosRequestConfig) =>
  c?.data ? JSON.parse(c.data as string) : undefined;
const sent = (method: string, url: string) =>
  net.sent.filter((c) => c.method === method && c.url === url);
const adapter: AxiosAdapter = async (config) => {
  net.sent.push(config);
  let reply: Reply | undefined;
  for (const route of net.routes) if ((reply = route(config))) break;
  const { status = 200, data = {} } = reply ?? {};
  const response = { data, status, statusText: "", headers: {}, config };
  if (status >= 400) {
    throw Object.assign(new Error(`HTTP ${status}`), {
      isAxiosError: true,
      response,
      config,
    });
  }
  return response;
};
const originalAdapter = chatbotAxios.defaults.adapter;

// ── fake SSE transport ──────────────────────────────────────────────────────

const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
/** A stream that sends `chunks`, then closes (or stays open until aborted). */
const streamOf =
  (chunks: string[], { open = false } = {}) =>
  (signal?: AbortSignal | null) => {
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(c) {
          for (const ch of chunks) c.enqueue(enc.encode(ch));
          if (!open) c.close();
          signal?.addEventListener("abort", () => {
            try {
              c.error(new DOMException("Aborted", "AbortError"));
            } catch {
              // already closed
            }
          });
        },
      }),
      { status: 200 },
    );
  };
let streams: ((signal?: AbortSignal | null) => Response)[] = [];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (String(url).includes("/stream")) {
    const next = streams.shift();
    if (!next) throw new TypeError("Failed to fetch");
    return next(init?.signal);
  }
  return new Response("{}", { status: 200 });
});
const streamCalls = () =>
  fetchMock.mock.calls.filter(([u]) => String(u).includes("/stream"));

// ── fixtures ────────────────────────────────────────────────────────────────

const now = new Date().toISOString();
const CHAT = (id: string, title: string, hoursAgo = 0) => ({
  id,
  title,
  summary: `${title} summary`,
  user_id: "u1",
  model_id: "llama3.2",
  created_at: now,
  updated_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
});
const page = (data: unknown[], p = 1, total_pages = 1) => ({
  data,
  pagination: { page: p, limit: 20, total: data.length, total_pages },
});
const MSG = (
  id: string,
  role: string,
  content: string,
  at: string,
  extra = {},
) => ({
  id,
  message_group_id: "g",
  role,
  content,
  chat_id: "c1",
  user_id: "u1",
  model_id: null,
  created_at: at,
  updated_at: at,
  ...extra,
});
const MESSAGES = [
  MSG(
    "m2",
    "assistant",
    "<think>pondering</think>**Hi** back",
    "2026-01-01T00:00:02Z",
    {
      prompt_tokens: 10,
      completion_tokens: 20,
      total_tokens: 30,
      feedback: { rating: "positive" },
    },
  ),
  MSG("m1", "user", "Hello there", "2026-01-01T00:00:01Z"),
];
const USER = { sub: "u1", name: "Ada Lovelace", email: "ada@bouc.test" };
const logoutUser = vi.fn();

function standardRoutes() {
  net.routes.push(
    (c) =>
      c.method === "get" && c.url === "/v1/chats"
        ? c.params.page === 2
          ? { data: page([CHAT("c3", "Older chat", 72)], 2, 2) }
          : {
              data: page(
                [CHAT("c1", "First chat"), CHAT("c2", "Second chat", 5)],
                1,
                2,
              ),
            }
        : undefined,
    on("get", "/v1/chats/c1", { data: CHAT("c1", "First chat") }),
    on("get", "/v1/chats/c1/messages", { data: page(MESSAGES) }),
    on("get", "/v1/chats/c2", { data: { ...CHAT("c2", ""), title: "" } }),
    on("get", "/v1/chats/c2/messages", { data: page([]) }),
    on("patch", "/v1/chats/c1", { data: CHAT("c1", "Renamed") }),
    on("delete", "/v1/chats/c1", { status: 204 }),
    on("post", "/v1/chats", { status: 201, data: CHAT("new1", "New one") }),
    on("get", "/v1/chats/new1", { data: CHAT("new1", "New one") }),
    on("get", "/v1/chats/new1/messages", { data: page([]) }),
  );
}

function providers(ui: React.ReactNode, user: object | null = USER) {
  return (
    <AuthContext.Provider
      value={{ user, authTokens: { access: "tok" }, logoutUser } as never}
    >
      <ThemeProvider>
        <LanguageProvider>
          {ui}
          <Toaster />
        </LanguageProvider>
      </ThemeProvider>
    </AuthContext.Provider>
  );
}
function renderApp(path: string, state?: unknown) {
  return render(
    providers(
      <MemoryRouter initialEntries={[{ pathname: path, state }]}>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/chats/:chatId" element={<ChatPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}
const textarea = () => screen.getByPlaceholderText(/Type a message/);
const type = (text: string) => {
  fireEvent.change(textarea(), { target: { value: text } });
  fireEvent.keyDown(textarea(), { key: "Enter" });
};

beforeEach(() => {
  net.sent = [];
  net.routes = [];
  streams = [];
  fetchMock.mockClear();
  logoutUser.mockReset();
  chatbotAxios.defaults.adapter = adapter;
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  chatbotAxios.defaults.adapter = originalAdapter;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as unknown as { ENV?: unknown }).ENV;
});

// ── chatbotApi ──────────────────────────────────────────────────────────────

describe("useChatbotApi", () => {
  const hook = () =>
    renderHook(() => useChatbotApi(), {
      wrapper: ({ children }) => providers(children),
    }).result.current;

  it("needs the auth provider", () => {
    const quiet = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", quiet);
    onTestFinished(() => window.removeEventListener("error", quiet));
    expect(() => renderHook(() => useChatbotApi())).toThrow(
      /within AuthProvider/,
    );
  });

  it("sends the bearer token only when there is one", () => {
    expect(hook().getAuthHeaders()).toEqual({ Authorization: "Bearer tok" });
    const bare = renderHook(() => useChatbotApi(), {
      wrapper: ({ children }) => (
        <AuthContext.Provider value={{ authTokens: null } as never}>
          {children}
        </AuthContext.Provider>
      ),
    }).result.current;
    expect(bare.getAuthHeaders()).toEqual({});
  });

  it("maps chats and messages, with defaults for paging", async () => {
    standardRoutes();
    const api = hook();
    const { chats, pagination } = await api.getAllChats();
    expect(chats[0]).toMatchObject({
      id: "c1",
      title: "First chat",
      userId: "u1",
      modelId: "llama3.2",
    });
    expect(chats[0].createdAt).toBeInstanceOf(Date);
    expect(pagination.total_pages).toBe(2);
    expect(net.sent[0].params).toEqual({
      page: 1,
      limit: 20,
      sort: "updated_at",
      order: "desc",
    });

    const msgs = await api.getAllMessagesByChat("c1", { before: "x" });
    expect(msgs[0]).toMatchObject({
      id: "m2",
      role: "assistant",
      promptTokens: 10,
      totalTokens: 30,
      feedback: { rating: "positive" },
    });
    expect(msgs[1]).toMatchObject({ totalTokens: undefined, feedback: null });
    expect(net.sent[1].params).toMatchObject({ limit: 1000, before: "x" });
  });

  it("covers the remaining CRUD calls", async () => {
    standardRoutes();
    net.routes.push(
      on("get", "/v1/chats/c1/messages/m1", { data: MESSAGES[1] }),
      on("post", "/v1/chats/c1/messages", { data: MESSAGES[1] }),
      on("patch", "/v1/chats/c1/messages/m1", { data: MESSAGES[1] }),
      on("delete", "/v1/chats/c1/messages/m1", { status: 204 }),
      on("post", "/v1/chats/c1/messages/m1/feedback", { status: 201 }),
    );
    const api = hook();
    expect((await api.getChatById("c1")).summary).toBe("First chat summary");
    expect((await api.createChat({ title: "t" })).id).toBe("new1");
    expect((await api.updateChat("c1", { title: "Renamed" })).title).toBe(
      "Renamed",
    );
    await api.deleteChat("c1");
    expect((await api.getMessageById("c1", "m1")).content).toBe("Hello there");
    await api.createMessage("c1", { role: "user", content: "x" });
    await api.updateMessage("c1", "m1", "edited");
    expect(body(sent("patch", "/v1/chats/c1/messages/m1")[0])).toEqual({
      content: "edited",
    });
    await api.deleteMessage("c1", "m1");
    await api.submitMessageFeedback("c1", "m1", "negative", "meh");
    expect(body(sent("post", "/v1/chats/c1/messages/m1/feedback")[0])).toEqual({
      rating: "negative",
      comment: "meh",
    });
    expect(sent("delete", "/v1/chats/c1")[0].headers.Authorization).toBe(
      "Bearer tok",
    );
  });

  it("maps a chat without a summary", async () => {
    net.routes.push(
      on("get", "/v1/chats/c9", {
        data: { ...CHAT("c9", "x"), summary: null },
      }),
    );
    expect((await hook().getChatById("c9")).summary).toBe("");
  });

  it("retries a failing call with backoff, then gives up", async () => {
    const api = hook();
    vi.useFakeTimers();
    net.routes.push(on("get", "/v1/chats/c1", { status: 503 }));
    const p = api.getChatById("c1");
    const settled = expect(p).rejects.toThrow("HTTP 503");
    await vi.advanceTimersByTimeAsync(999);
    expect(sent("get", "/v1/chats/c1")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2001);
    await settled;
    expect(sent("get", "/v1/chats/c1")).toHaveLength(3);
  });

  it("recovers when a retry succeeds", async () => {
    const api = hook();
    vi.useFakeTimers();
    let calls = 0;
    net.routes.push((c) =>
      c.url === "/v1/chats/c1"
        ? ++calls === 1
          ? { status: 500 }
          : { data: CHAT("c1", "ok") }
        : undefined,
    );
    const p = api.getChatById("c1");
    await vi.advanceTimersByTimeAsync(1000);
    expect((await p).title).toBe("ok");
  });
});

// ── useChatStream ───────────────────────────────────────────────────────────

describe("useChatStream", () => {
  const callbacks = () => ({
    onUserMessageCreated: vi.fn(),
    onMessageCreated: vi.fn(),
    onRunCompleted: vi.fn(),
    onRunFailed: vi.fn(),
  });
  const streamHook = (cb: ReturnType<typeof callbacks>, chatId = "c1") =>
    renderHook(() =>
      useChatStream({
        chatId,
        getAuthHeaders: () => ({ Authorization: "Bearer tok" }),
        ...cb,
      }),
    );

  it("does nothing without a chat", async () => {
    const cb = callbacks();
    const { result } = streamHook(cb, "");
    await act(() => result.current.sendMessage("hi"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("parses every event type, across chunk boundaries", async () => {
    const all =
      frame("user_message.created", { message_id: "u9" }) +
      frame("run.status", { status: "running" }) +
      frame("message.thinking_token", { token: "hm" }) +
      frame("message.thinking_token", {}) +
      frame("message.token", { token: "Hel" }) +
      frame("message.token", {}) +
      // A generic "message" event typed by its payload.
      `data: ${JSON.stringify({ type: "distill.triggered" })}\n\n` +
      frame("something.else", { x: 1 }) +
      "event: message.token\ndata: {not json\n\n" +
      frame("message.created", {
        content: "Hello",
        message_id: "a9",
        prompt_tokens: 1,
        completion_tokens: 2,
        total_tokens: 3,
      }) +
      frame("message.created", {}) +
      frame("run.completed", {});
    const mid = Math.floor(all.length / 2);
    streams.push(streamOf([all.slice(0, mid), all.slice(mid)]));
    const cb = callbacks();
    const { result } = streamHook(cb);

    await act(() => result.current.sendMessage("hi", false));

    const [url, init] = streamCalls()[0];
    expect(url).toBe("/v1/chats/c1/stream");
    expect(JSON.parse(init!.body as string)).toEqual({
      content: "hi",
      think: false,
    });
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok",
    );
    expect(cb.onUserMessageCreated).toHaveBeenCalledWith("u9");
    expect(cb.onMessageCreated).toHaveBeenNthCalledWith(1, "Hello", "a9", {
      prompt_tokens: 1,
      completion_tokens: 2,
      total_tokens: 3,
    });
    expect(cb.onMessageCreated).toHaveBeenNthCalledWith(2, "", "", {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    });
    expect(cb.onRunCompleted).toHaveBeenCalled();
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.streamingTokens).toBe("");
  });

  it.each([
    [{ error: "model crashed" }, "model crashed"],
    [{}, "Stream failed"],
  ])("reports run.failed (%o)", async (data, message) => {
    streams.push(streamOf([frame("run.failed", data)]));
    const cb = callbacks();
    const { result } = streamHook(cb);
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenCalledWith(message);
    expect(result.current.error).toBe(message);
  });

  it("reports an HTTP error", async () => {
    streams.push(
      () => new Response("", { status: 401, statusText: "Unauthorized" }),
    );
    const cb = callbacks();
    const { result } = streamHook(cb);
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenCalledWith("HTTP 401: Unauthorized");
  });

  it("reports a stream that ends before the answer, without resending", async () => {
    streams.push(streamOf([frame("message.token", { token: "par" })]));
    const cb = callbacks();
    const { result } = streamHook(cb);
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenCalledWith(
      "Stream ended before the answer finished",
    );
    expect(result.current.isStreaming).toBe(false);
    expect(streamCalls()).toHaveLength(1);
  });

  it("reports a network failure and a body-less response", async () => {
    const cb = callbacks();
    const { result } = streamHook(cb);
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenLastCalledWith("Failed to fetch");

    streams.push(() => ({ ok: true, body: null }) as unknown as Response);
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenLastCalledWith(
      "No readable stream available",
    );

    streams.push(() => {
      throw new Error("");
    });
    await act(() => result.current.sendMessage("hi"));
    expect(cb.onRunFailed).toHaveBeenLastCalledWith("Stream connection failed");
  });

  it("streams tokens, and cancels silently", async () => {
    streams.push(
      streamOf(
        [
          frame("message.thinking_token", { token: "think" }),
          frame("message.token", { token: "par" }),
        ],
        { open: true },
      ),
    );
    const cb = callbacks();
    const { result } = streamHook(cb);
    let done!: Promise<void>;
    act(() => {
      done = result.current.sendMessage("hi");
    });
    await waitFor(() => expect(result.current.streamingTokens).toBe("par"));
    expect(result.current.streamingThinking).toBe("think");
    expect(result.current.isStreaming).toBe(true);
    act(() => result.current.cancel());
    await act(() => done);
    expect(cb.onRunFailed).not.toHaveBeenCalled();
    // A second cancel with nothing in flight is a no-op.
    act(() => result.current.cancel());
  });

  it("aborts the previous stream when a new message is sent", async () => {
    streams.push(
      streamOf([frame("message.token", { token: "a" })], { open: true }),
      streamOf([frame("run.completed", {})]),
    );
    const cb = callbacks();
    const { result } = streamHook(cb);
    let first!: Promise<void>;
    act(() => {
      first = result.current.sendMessage("one");
    });
    await waitFor(() => expect(result.current.streamingTokens).toBe("a"));
    await act(() => result.current.sendMessage("two"));
    await act(() => first);
    expect(cb.onRunCompleted).toHaveBeenCalledTimes(1);
  });
});

// ── components ──────────────────────────────────────────────────────────────

describe("ChatMessage", () => {
  const show = (props: Partial<React.ComponentProps<typeof ChatMessage>>) =>
    render(
      providers(
        <ChatMessage
          message="<think>pondering</think>**Hi** back"
          isBot
          messageId="m2"
          chatId="c1"
          timestamp={new Date()}
          {...props}
        />,
      ),
    );
  const FEEDBACK = "/v1/chats/c1/messages/m2/feedback";

  it("shows the reply, its reasoning on demand, and token usage", () => {
    show({
      tokenUsage: {
        prompt_tokens: 1000,
        completion_tokens: 2,
        total_tokens: 1002,
      },
    });
    expect(screen.getByText("Hi").tagName).toBe("STRONG");
    expect(screen.queryByText("pondering")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
    expect(screen.getByText("pondering")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
    expect(screen.queryByText("pondering")).toBeNull();
    expect(screen.getByText(/1,002 tokens/)).toBeInTheDocument();
  });

  it("copies the message, and reports a failed copy", async () => {
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    show({});
    fireEvent.click(screen.getByRole("button", { name: "Copy AI message" }));
    expect(
      await screen.findByText("Message copied to clipboard"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy AI message" }));
    expect(
      await screen.findByText("Failed to copy message"),
    ).toBeInTheDocument();
  });

  it("sends a thumbs-up, tolerating a failure", async () => {
    net.routes.push(on("post", FEEDBACK, { status: 500 }));
    show({});
    fireEvent.click(screen.getByRole("button", { name: "Good response" }));
    await waitFor(() => expect(sent("post", FEEDBACK)).toHaveLength(1));
    expect(body(sent("post", FEEDBACK)[0])).toMatchObject({
      rating: "positive",
    });
    net.routes = [];
    fireEvent.click(screen.getByRole("button", { name: "Good response" }));
    await waitFor(() => expect(sent("post", FEEDBACK)).toHaveLength(2));
  });

  it("asks for a comment on a thumbs-down, and submits it", async () => {
    show({ initialFeedback: "positive" });
    fireEvent.click(screen.getByRole("button", { name: "Bad response" }));
    fireEvent.change(
      screen.getByPlaceholderText("What went wrong? (optional)"),
      { target: { value: " wrong answer " } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(/What went wrong/)).toBeNull(),
    );
    expect(body(sent("post", FEEDBACK)[0])).toEqual({
      rating: "negative",
      comment: "wrong answer",
    });
  });

  it("lets the comment be skipped, and survives failures", async () => {
    net.routes.push(on("post", FEEDBACK, { status: 500 }));
    show({});
    fireEvent.click(screen.getByRole("button", { name: "Bad response" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(sent("post", FEEDBACK)).toHaveLength(1));
    expect(
      await screen.findByPlaceholderText(/What went wrong/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(/What went wrong/)).toBeNull(),
    );
    expect(body(sent("post", FEEDBACK)[1])).toEqual({ rating: "negative" });
  });

  it("skips feedback without ids, and shows a user message with resubmit", () => {
    const onResubmit = vi.fn();
    const { unmount } = show({ messageId: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Good response" }));
    fireEvent.click(screen.getByRole("button", { name: "Bad response" }));
    expect(screen.queryByPlaceholderText(/What went wrong/)).toBeNull();
    expect(net.sent).toHaveLength(0);
    unmount();

    show({ isBot: false, message: "Mine", onResubmit, timestamp: undefined });
    expect(screen.queryByRole("button", { name: "Good response" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resubmit message" }));
    expect(onResubmit).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Copy your message" }),
    ).toBeInTheDocument();
  });
});

describe("ChatInput", () => {
  const show = (
    props: Partial<React.ComponentProps<typeof ChatInput>> = {},
  ) => {
    const onSend = vi.fn();
    render(providers(<ChatInput onSend={onSend} {...props} />));
    return onSend;
  };

  it("sends on Enter and Ctrl+Enter, not on Shift+Enter or blank input", () => {
    const onSend = show();
    fireEvent.keyDown(textarea(), { key: "Enter" });
    fireEvent.change(textarea(), { target: { value: "one" } });
    fireEvent.keyDown(textarea(), { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea(), { key: "Enter" });
    expect(onSend).toHaveBeenLastCalledWith("one");
    fireEvent.change(textarea(), { target: { value: "two" } });
    fireEvent.keyDown(textarea(), { key: "Enter", ctrlKey: true });
    expect(onSend).toHaveBeenLastCalledWith("two");
    fireEvent.change(textarea(), { target: { value: "three" } });
    fireEvent.submit(textarea().closest("form")!);
    expect(onSend).toHaveBeenLastCalledWith("three");
  });

  it("clears on Escape", () => {
    show();
    fireEvent.change(textarea(), { target: { value: "draft" } });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(textarea()).toHaveValue("");
  });

  it("does not send while disabled", () => {
    const onSend = show({ disabled: true });
    fireEvent.change(textarea(), { target: { value: "x" } });
    fireEvent.submit(textarea().closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("toggles reasoning, and shows stop while streaming", () => {
    const onThinkChange = vi.fn();
    const onStop = vi.fn();
    const { rerender } = render(
      providers(
        <ChatInput
          onSend={vi.fn()}
          thinkEnabled
          onThinkChange={onThinkChange}
        />,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Disable reasoning" }));
    expect(onThinkChange).toHaveBeenCalledWith(false);
    rerender(
      providers(
        <ChatInput
          onSend={vi.fn()}
          thinkEnabled={false}
          isStreaming
          onStop={onStop}
        />,
      ),
    );
    const buttons = within(textarea().closest("form")!).getAllByRole("button");
    fireEvent.click(buttons[buttons.length - 1]);
    expect(onStop).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Enable reasoning" }),
    ).toBeDisabled();
  });

  it("opens the file picker from the attach menu", () => {
    const click = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    show();
    fireEvent.keyDown(
      screen.getByRole("button", { name: "Add files or photos" }),
      { key: "Enter" },
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Attach" }));
    expect(click).toHaveBeenCalled();
    const file = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(file, {
      target: { files: [new File(["x"], "a.txt")] },
    });
    fireEvent.change(file, { target: { files: [] } });
  });
});

describe("WelcomeScreen", () => {
  it.each([
    [9, "Good morning, Ada"],
    [15, "Good afternoon, Ada"],
    [20, "Good evening, Ada"],
  ])("greets by time of day (%i h)", (hour, greeting) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 0, 1, hour));
    const onSuggestionClick = vi.fn();
    render(providers(<WelcomeScreen onSuggestionClick={onSuggestionClick} />));
    expect(screen.getByRole("heading")).toHaveTextContent(greeting);
    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    expect(onSuggestionClick).toHaveBeenCalledWith(
      "Help me debug or write some code",
    );
  });

  it("greets without a name", () => {
    render(providers(<WelcomeScreen onSuggestionClick={vi.fn()} />, {}));
    expect(screen.getByRole("heading").textContent).not.toContain(",");
  });
});

describe("KeyboardShortcutsHelp", () => {
  it("lists the shortcuts and closes", async () => {
    const onClose = vi.fn();
    render(providers(<KeyboardShortcutsHelp isOpen onClose={onClose} />));
    expect(screen.getByText("Ctrl + N")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

// ── pages ───────────────────────────────────────────────────────────────────

describe("ChatPage", () => {
  beforeEach(standardRoutes);

  it("loads the chat list, the chat and its messages in order", async () => {
    renderApp("/chats/c1");
    expect(
      await screen.findByRole("heading", { name: "First chat" }),
    ).toBeInTheDocument();
    const texts = screen
      .getAllByText(/Hello there|back/)
      .map((e) => e.textContent);
    expect(texts[0]).toBe("Hello there");
    expect(screen.getByText(/30 tokens/)).toBeInTheDocument();
    expect(screen.getByText("Second chat")).toBeInTheDocument();
    expect(screen.getByText("Just now")).toBeInTheDocument();
    expect(screen.getByText("5h ago")).toBeInTheDocument();
  });

  it("streams a reply, then refreshes the chat timestamp", async () => {
    streams.push(
      streamOf([
        frame("user_message.created", { message_id: "m3" }),
        frame("message.created", {
          content: "Streamed answer",
          message_id: "m4",
          total_tokens: 0,
        }),
        frame("run.completed", {}),
      ]),
    );
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    type("Next question");
    expect(await screen.findByText("Streamed answer")).toBeInTheDocument();
    expect(screen.getByText("Next question")).toBeInTheDocument();
    expect(JSON.parse(streamCalls()[0][1]!.body as string)).toEqual({
      content: "Next question",
      think: true,
    });
    await waitFor(() => expect(sent("patch", "/v1/chats/c1")).toHaveLength(1));
    expect(body(sent("patch", "/v1/chats/c1")[0])).toEqual({
      title: "First chat",
      summary: "First chat summary",
    });
  });

  it("shows partial output while streaming, and keeps it when stopped", async () => {
    streams.push(
      streamOf(
        [
          frame("message.thinking_token", { token: "considering" }),
          frame("message.token", { token: "partial words" }),
        ],
        { open: true },
      ),
    );
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    type("Go");
    expect(await screen.findByText("partial words")).toBeInTheDocument();
    expect(screen.getByText(/Reasoning: considering/)).toBeInTheDocument();
    const buttons = within(textarea().closest("form")!).getAllByRole("button");
    fireEvent.click(buttons[buttons.length - 1]);
    expect(await screen.findByText("[Generation stopped]")).toBeInTheDocument();
  });

  it("shows an apology when the run fails", async () => {
    streams.push(streamOf([frame("run.failed", { error: "boom" })]));
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    type("Go");
    expect(
      await screen.findByText(/Sorry, I encountered an error/),
    ).toBeInTheDocument();
  });

  it("resubmits a user message: deletes it and what follows, then resends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    net.routes.push((c) =>
      c.method === "delete" && c.url!.startsWith("/v1/chats/c1/messages/")
        ? c.url!.endsWith("m2")
          ? { status: 500 }
          : { status: 204 }
        : undefined,
    );
    streams.push(streamOf([frame("run.completed", {})]));
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    fireEvent.click(screen.getByRole("button", { name: "Resubmit message" }));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(streamCalls()).toHaveLength(1));
    expect(
      new Set(net.sent.filter((c) => c.method === "delete").map((c) => c.url)),
    ).toEqual(
      new Set(["/v1/chats/c1/messages/m1", "/v1/chats/c1/messages/m2"]),
    );
    expect(JSON.parse(streamCalls()[0][1]!.body as string).content).toBe(
      "Hello there",
    );
    await waitFor(() => expect(screen.queryByText("back")).toBeNull());
  });

  it("sends the message handed over by the welcome page", async () => {
    streams.push(streamOf([frame("run.completed", {})]));
    renderApp("/chats/c1", { initialMessage: "From welcome" });
    await waitFor(() => expect(streamCalls()).toHaveLength(1));
    expect(JSON.parse(streamCalls()[0][1]!.body as string).content).toBe(
      "From welcome",
    );
  });

  it("remembers the reasoning toggle", async () => {
    localStorage.setItem("chatbot_think_enabled", "false");
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    fireEvent.click(screen.getByRole("button", { name: "Enable reasoning" }));
    expect(localStorage.getItem("chatbot_think_enabled")).toBe("true");
  });

  it("answers the keyboard shortcuts", async () => {
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    fireEvent.keyDown(window, { key: "?" });
    expect(await screen.findByText("Ctrl + Enter")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Ctrl + Enter")).toBeNull());

    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(textarea());

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(
      await screen.findByPlaceholderText(/Search messages/i),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "n", metaKey: true });
    expect(
      await screen.findByRole("button", { name: "Brainstorm" }),
    ).toBeInTheDocument();
  });

  it("opens another chat from the sidebar, titled Untitled when it has none", async () => {
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    fireEvent.click(screen.getByText("Second chat"));
    expect(
      await screen.findByRole("heading", { name: "Untitled Chat" }),
    ).toBeInTheDocument();
  });

  it("loads more chats when the list is scrolled to the end", async () => {
    const { container } = renderApp("/chats/c1");
    await screen.findByText("Second chat");
    const viewport = container.ownerDocument.querySelector(
      "[data-radix-scroll-area-viewport]",
    ) as HTMLElement;
    fireEvent.scroll(viewport);
    expect(await screen.findByText("Older chat")).toBeInTheDocument();
    expect(screen.getByText("3d ago")).toBeInTheDocument();
    // Last page reached: further scrolling asks for nothing more.
    fireEvent.scroll(viewport);
    expect(
      net.sent.filter((c) => c.url === "/v1/chats" && c.params.page === 2),
    ).toHaveLength(1);
  });

  it("renames a chat from the sidebar menu", async () => {
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    const menu = () => screen.getAllByRole("button", { name: "Chat actions" });

    fireEvent.keyDown(menu()[0], { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const input = screen.getByDisplayValue("First chat");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByDisplayValue("First chat")).toBeNull();

    fireEvent.keyDown(menu()[0], { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const editor = screen.getByDisplayValue("First chat");
    fireEvent.change(editor, { target: { value: "  " } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(sent("patch", "/v1/chats/c1")).toHaveLength(0);
    fireEvent.change(editor, { target: { value: " Renamed " } });
    fireEvent.keyDown(editor, { key: "x" });
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(sent("patch", "/v1/chats/c1")).toHaveLength(1));
    expect(body(sent("patch", "/v1/chats/c1")[0]).title).toBe("Renamed");
  });

  it("renames with the buttons, and alerts on failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    net.routes.unshift(on("patch", "/v1/chats/c2", { status: 500 }));
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    const menu = () => screen.getAllByRole("button", { name: "Chat actions" });

    fireEvent.keyDown(menu()[0], { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const editor = screen.getByDisplayValue("First chat").parentElement!;
    fireEvent.click(within(editor).getAllByRole("button")[0]);
    expect(screen.queryByDisplayValue("First chat")).toBeNull();

    fireEvent.keyDown(menu()[1], { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const editor2 = screen.getByDisplayValue("Second chat").parentElement!;
    fireEvent.click(within(editor2).getAllByRole("button")[1]);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(alert).toHaveBeenCalled());
  });

  it("deletes the open chat and goes home", async () => {
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    fireEvent.keyDown(
      screen.getAllByRole("button", { name: "Chat actions" })[0],
      {
        key: "Enter",
      },
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(
      await screen.findByRole("button", { name: "Brainstorm" }),
    ).toBeInTheDocument();
    expect(sent("delete", "/v1/chats/c1")).toHaveLength(1);
  });

  it("opens settings and logs out from the user menu", async () => {
    renderApp("/chats/c1");
    await screen.findByText("Hello there");
    const userButton = () =>
      screen.getByText("ada@bouc.test").closest("button")!;
    fireEvent.keyDown(userButton(), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );

    fireEvent.keyDown(userButton(), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );

    fireEvent.keyDown(userButton(), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Log out" }));
    expect(logoutUser).toHaveBeenCalled();
  });

  it("shows an error page when the chat cannot be loaded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    net.routes.unshift(
      on("get", "/v1/chats/c1", { status: 404 }),
      on("get", "/v1/chats", { status: 500 }),
      on("delete", "/v1/chats/c2", { status: 500 }),
    );
    renderApp("/chats/c1");
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(
      await screen.findByText("Failed to load chat. Please try again."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No chats. Press + New chat button above"),
    ).toBeInTheDocument();
  });
});

describe("Index", () => {
  beforeEach(standardRoutes);

  it("starts a chat from a suggestion and hands the message over", async () => {
    streams.push(streamOf([frame("run.completed", {})]));
    renderApp("/");
    fireEvent.click(await screen.findByRole("button", { name: "Write" }));
    await waitFor(() => expect(streamCalls()).toHaveLength(1));
    expect(body(sent("post", "/v1/chats")[0])).toEqual({
      title: "Help me write a professional email",
      summary: "Chat started: Help me write a professional email",
    });
    expect(streamCalls()[0][0]).toBe("/v1/chats/new1/stream");
  });

  it("truncates a long first message into the title, and keeps the toggle", async () => {
    renderApp("/");
    await screen.findByText("First chat");
    fireEvent.click(screen.getByRole("button", { name: "Disable reasoning" }));
    expect(localStorage.getItem("chatbot_think_enabled")).toBe("false");
    type("x".repeat(60));
    await waitFor(() => expect(sent("post", "/v1/chats")).toHaveLength(1));
    expect(body(sent("post", "/v1/chats")[0]).title).toBe(
      `${"x".repeat(50)}...`,
    );
  });

  it("deletes a chat, loads more, and survives failures", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderApp("/");
    await screen.findByText("First chat");
    fireEvent.keyDown(
      screen.getAllByRole("button", { name: "Chat actions" })[0],
      {
        key: "Enter",
      },
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("First chat")).toBeNull());

    net.routes.unshift(
      on("delete", "/v1/chats/c2", { status: 500 }),
      on("post", "/v1/chats", { status: 500 }),
    );
    fireEvent.keyDown(
      screen.getAllByRole("button", { name: "Chat actions" })[0],
      {
        key: "Enter",
      },
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "New Chat" }));
    type("will fail");
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(screen.getByText("Second chat")).toBeInTheDocument();
    expect(sent("post", "/v1/chats")).toHaveLength(3);

    const viewport = document.querySelector(
      "[data-radix-scroll-area-viewport]",
    ) as HTMLElement;
    fireEvent.scroll(viewport);
    expect(await screen.findByText("Older chat")).toBeInTheDocument();
  });

  it("shows no chats when the list fails, and stops paging", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    net.routes.unshift(on("get", "/v1/chats", { status: 500 }));
    renderApp("/");
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(
      await screen.findByText("No chats. Press + New chat button above"),
    ).toBeInTheDocument();
  });
});

describe("App", () => {
  it("signs in with the stub and shows the welcome page", async () => {
    vi.stubEnv("VITE_IDENTITY_PROVIDER", "stub");
    standardRoutes();
    window.history.pushState({}, "", "/");
    render(<App />);
    expect(
      await screen.findByRole("button", { name: "Brainstorm" }),
    ).toBeInTheDocument();
  });
});
