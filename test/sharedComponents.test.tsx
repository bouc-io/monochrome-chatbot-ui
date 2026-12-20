import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  act,
  renderHook,
  within,
} from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { AboutOverlay } from "@/components/AboutOverlay";
import { NavigationDropdown } from "@/components/NavigationDropdown";
import {
  MessageSearch,
  type MessageSearchRef,
} from "@/components/MessageSearch";
import { LoadingDots } from "@/components/LoadingDots";
import { StopGenerationButton } from "@/components/StopGenerationButton";
import { AutoScrollToggle } from "@/components/AutoScrollToggle";
import { PaymentOverlay } from "@/components/PaymentOverlay";
import { SettingsOverlay } from "@/components/SettingsOverlay";
import { ConnectionStatus } from "@/components/ConnectionStatus";
import NotFound from "@/pages/NotFound";
import { ThemeProvider } from "@/context/ThemeContext";
import { useTheme } from "@/context/useTheme";
import { LanguageProvider } from "@/context/LanguageContext";
import { useLanguage } from "@/context/useLanguage";
import { AuthContext } from "@/auth/useAuth";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToast, toast, reducer } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/**
 * The components, contexts and hooks that every monochrome UI carries a copy of.
 * The same file runs in each UI; where a copy differs (agent's settings save,
 * chatbot's connection probe) the assertions hold for every variant.
 */

// Radix Select needs these, and jsdom has neither.
beforeEach(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MESSAGES = [
  { text: "Hello there", isBot: false, timestamp: new Date() },
  { text: "General Kenobi", isBot: true, timestamp: new Date() },
  { text: "hello again", isBot: false, timestamp: new Date() },
];

describe("AboutOverlay", () => {
  it("renders nothing when closed", () => {
    const { container } = render(
      <AboutOverlay isOpen={false} onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("locks the page scroll and closes on Escape, the backdrop or a button", () => {
    const onClose = vi.fn();
    const { unmount } = render(<AboutOverlay isOpen onClose={onClose} />);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(document, { key: "a" });
    fireEvent.keyDown(document, { key: "Escape" });
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog);
    fireEvent.click(dialog.firstElementChild!); // the panel itself: ignored
    fireEvent.click(screen.getByLabelText("Close about dialog"));
    expect(onClose).toHaveBeenCalledTimes(3);

    unmount();
    expect(document.body.style.overflow).toBe("unset");
  });

  it("releases the scroll lock when it closes", () => {
    const { rerender } = render(<AboutOverlay isOpen onClose={() => {}} />);
    rerender(<AboutOverlay isOpen={false} onClose={() => {}} />);
    expect(document.body.style.overflow).toBe("unset");
  });
});

describe("NavigationDropdown", () => {
  const toggle = () => fireEvent.click(screen.getByLabelText("Navigation menu"));

  it("links to the sibling apps on the parent domain", () => {
    render(<NavigationDropdown />);
    toggle();
    const items = screen.getAllByRole("menuitem");
    const hrefs = items.map((a) => a.getAttribute("href")).filter(Boolean);
    // jsdom runs on http://localhost:<port>: no parent domain to strip.
    const { protocol, port } = window.location;
    expect(hrefs).toContain(
      `${protocol}//agent.localhost${port ? `:${port}` : ""}`,
    );
    expect(hrefs).toHaveLength(5);
  });

  it("closes on an outside click or Escape", () => {
    render(<NavigationDropdown />);
    toggle();
    fireEvent.mouseDown(screen.getByRole("menu"));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();

    toggle();
    fireEvent.keyDown(document, { key: "Enter" });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens its own About overlay, or hands it to the parent", () => {
    const { unmount } = render(<NavigationDropdown />);
    toggle();
    fireEvent.click(screen.getByRole("menuitem", { name: /About/ }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    const onAboutOpen = vi.fn();
    render(<NavigationDropdown onAboutOpen={onAboutOpen} />);
    toggle();
    fireEvent.click(screen.getByRole("menuitem", { name: /About/ }));
    expect(onAboutOpen).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("MessageSearch", () => {
  function setup() {
    const onHighlight = vi.fn();
    const ref = createRef<MessageSearchRef>();
    render(
      <MessageSearch
        ref={ref}
        messages={MESSAGES}
        onHighlightMessage={onHighlight}
      />,
    );
    return { onHighlight, ref };
  }
  const input = () => screen.getByRole("textbox");
  const buttons = () => screen.getAllByRole("button");

  it("opens from its button or its ref, and focuses the field", () => {
    const { ref } = setup();
    fireEvent.click(screen.getByRole("button"));
    expect(input()).toHaveFocus();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => ref.current!.open());
    expect(input()).toBeInTheDocument();
  });

  it("highlights matches case-insensitively and cycles through them", () => {
    const { onHighlight } = setup();
    fireEvent.click(screen.getByRole("button"));
    fireEvent.change(input(), { target: { value: "HELLO" } });
    expect(screen.getByText("1/2")).toBeInTheDocument();
    expect(onHighlight).toHaveBeenLastCalledWith(0);

    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onHighlight).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onHighlight).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(onHighlight).toHaveBeenLastCalledWith(2);
    fireEvent.click(buttons()[0]); // previous
    expect(onHighlight).toHaveBeenLastCalledWith(0);
    fireEvent.click(buttons()[1]); // next
    expect(onHighlight).toHaveBeenLastCalledWith(2);
    fireEvent.keyDown(input(), { key: "x" });

    fireEvent.click(buttons()[2]); // close
    expect(onHighlight).toHaveBeenLastCalledWith(null);
  });

  it("clears the highlight with no match or an empty query", () => {
    const { onHighlight } = setup();
    fireEvent.click(screen.getByRole("button"));
    fireEvent.change(input(), { target: { value: "zzz" } });
    expect(onHighlight).toHaveBeenLastCalledWith(null);
    expect(buttons()[0]).toBeDisabled();
    // Disabled buttons aside, the handlers themselves ignore an empty match list.
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    fireEvent.change(input(), { target: { value: "  " } });
    expect(onHighlight).toHaveBeenLastCalledWith(null);
  });
});

describe("small presentational pieces", () => {
  it("LoadingDots draws three staggered dots", () => {
    const { container } = render(<LoadingDots />);
    const dots = container.querySelectorAll("[style]");
    expect(dots).toHaveLength(3);
    expect((dots[0] as HTMLElement).style.animationDelay).toBe("0.2s");
  });

  it("StopGenerationButton calls onStop", () => {
    const onStop = vi.fn();
    render(<StopGenerationButton onStop={onStop} className="x" />);
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(onStop).toHaveBeenCalled();
  });

  it.each([true, false])("AutoScrollToggle (enabled=%s) toggles", (enabled) => {
    const onToggle = vi.fn();
    render(<AutoScrollToggle enabled={enabled} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onToggle).toHaveBeenCalled();
  });

  it("cn merges tailwind classes", () => {
    expect(cn("p-2", undefined, null, "p-4")).toBe("p-4");
  });

  it("NotFound shows the 404 page", () => {
    render(
      <MemoryRouter initialEntries={["/nowhere"]}>
        <NotFound />
      </MemoryRouter>,
    );
    expect(screen.getByText("404")).toBeInTheDocument();
  });
});

describe("PaymentOverlay", () => {
  it("renders nothing when closed", () => {
    const { container } = render(
      <PaymentOverlay isOpen={false} onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("lists three plans, and selecting one is a placeholder", () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const onClose = vi.fn();
    render(<PaymentOverlay isOpen onClose={onClose} />);
    expect(screen.getByText("Most Popular")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Select Basic Plan/ }));
    expect(alert).toHaveBeenCalledWith(expect.stringContaining("basic"));
    fireEvent.click(screen.getAllByRole("button")[0]);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("ThemeProvider", () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <ThemeProvider>{children}</ThemeProvider>
  );

  it("follows the system preference, and reacts to its changes", () => {
    let listener: (() => void) | undefined;
    let dark = true;
    vi.spyOn(window, "matchMedia").mockImplementation(
      () =>
        ({
          get matches() {
            return dark;
          },
          addEventListener: (_: string, l: () => void) => (listener = l),
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.theme).toBe("system");
    expect(result.current.actualTheme).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");

    dark = false;
    act(() => listener!());
    expect(result.current.actualTheme).toBe("light");
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("stores an explicit choice, and ignores system changes then", () => {
    let listener: (() => void) | undefined;
    vi.spyOn(window, "matchMedia").mockImplementation(
      () =>
        ({
          matches: false,
          addEventListener: (_: string, l: () => void) => (listener = l),
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    localStorage.setItem("theme", "light");
    const { result } = renderHook(() => useTheme(), { wrapper });
    act(() => result.current.setTheme("dark"));
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(result.current.actualTheme).toBe("dark");
    act(() => listener!());
    expect(result.current.actualTheme).toBe("dark");
  });

  it("refuses to run outside its provider", () => {
    // React reports the render error through console and window "error".
    vi.spyOn(console, "error").mockImplementation(() => {});
    const quiet = (e: ErrorEvent) => e.preventDefault();
    window.addEventListener("error", quiet);
    expect(() => renderHook(() => useTheme())).toThrow(/ThemeProvider/);
    window.removeEventListener("error", quiet);
  });
});

describe("LanguageProvider", () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <LanguageProvider>{children}</LanguageProvider>
  );

  it("restores a saved language and stores a new one", () => {
    localStorage.setItem("language", "french");
    const { result } = renderHook(() => useLanguage(), { wrapper });
    expect(result.current.language).toBe("french");
    const french = result.current.t.settings;
    act(() => result.current.setLanguage("spanish"));
    expect(localStorage.getItem("language")).toBe("spanish");
    expect(result.current.t.settings).not.toBe(french);
  });

  it("ignores an unknown saved value, and survives a broken storage", () => {
    localStorage.setItem("language", "klingon");
    expect(
      renderHook(() => useLanguage(), { wrapper }).result.current.language,
    ).toBe("english");

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const { result } = renderHook(() => useLanguage(), { wrapper });
    expect(result.current.language).toBe("english");
    act(() => result.current.setLanguage("french"));
    expect(result.current.language).toBe("french");
  });

  it("falls back to English outside its provider", () => {
    const { result } = renderHook(() => useLanguage());
    expect(result.current.language).toBe("english");
    expect(() => result.current.setLanguage("french")).not.toThrow();
  });
});

describe("SettingsOverlay", () => {
  const user = { sub: "u", email: "ann@example.test", name: "Ann" };
  function open(initialTab?: "settings" | "account", onClose = vi.fn()) {
    render(
      <AuthContext.Provider value={{ user } as never}>
        <ThemeProvider>
          <LanguageProvider>
            <SettingsOverlay isOpen onClose={onClose} initialTab={initialTab} />
          </LanguageProvider>
        </ThemeProvider>
      </AuthContext.Provider>,
    );
    return onClose;
  }
  const choose = (trigger: HTMLElement, option: string) => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: option }));
  };

  it("renders nothing when closed", () => {
    const { container } = render(
      <AuthContext.Provider value={{ user } as never}>
        <ThemeProvider>
          <SettingsOverlay isOpen={false} onClose={() => {}} />
        </ThemeProvider>
      </AuthContext.Provider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("applies the chosen theme and language on save", () => {
    const onClose = open();
    const [theme, language] = screen.getAllByRole("combobox");
    choose(theme, "Dark");
    choose(language, "French");
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(onClose).toHaveBeenCalled();
    expect(localStorage.getItem("theme")).toBe("dark");
    expect(localStorage.getItem("language")).toBe("french");
  });

  it("cancels without saving", () => {
    const onClose = open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it("shows the account and opens the plans", () => {
    open("account");
    expect(screen.getByDisplayValue("ann@example.test")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Ann")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
    const plans = screen.getByText("Choose Your Plan").closest("div")!;
    expect(within(plans.parentElement!).getByText(/Choose Your Plan/)).toBe(
      plans.querySelector("h2"),
    );
    fireEvent.click(
      within(plans.parentElement!.parentElement!).getAllByRole("button")[0],
    );
    expect(screen.queryByText("Choose Your Plan")).toBeNull();
  });

  it("falls back to the username, then to a placeholder", () => {
    render(
      <AuthContext.Provider value={{ user: null } as never}>
        <ThemeProvider>
          <SettingsOverlay isOpen onClose={() => {}} initialTab="account" />
        </ThemeProvider>
      </AuthContext.Provider>,
    );
    expect(screen.getAllByDisplayValue("Unknown User")).toHaveLength(2);
  });
});

describe("ConnectionStatus", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_API_URL", "http://api");
  });
  const respond = (init: Partial<Response>) =>
    vi.fn().mockResolvedValue({ type: "basic", status: 200, ok: true, ...init });

  it("reports connected when the API answers", async () => {
    const fetch = respond({});
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus />);
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(fetch.mock.calls[0][0]).toBe("http://api/v1/chats/health");
    expect(fetch.mock.calls[0][1]).toMatchObject({
      credentials: "include",
      redirect: "manual",
    });
  });

  it.each([
    ["a redirect to the login page", { type: "opaqueredirect", status: 0 }],
    ["a server error", { status: 503, ok: false }],
  ])("reports disconnected on %s", async (_c, init) => {
    vi.stubGlobal("fetch", respond(init as Partial<Response>));
    render(<ConnectionStatus />);
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
  });

  it("reports disconnected on a network error, and re-checks on click", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ type: "basic", status: 200, ok: true });
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus />);
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });

  it("reports disconnected without an API URL, and never calls", async () => {
    vi.stubEnv("VITE_API_URL", "");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus />);
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the stub token when the store holds one", async () => {
    const { authStore } = await import("@/lib/authStore");
    await authStore.initOauth({ sub: "u" }, { access: "t", refresh: "" }, false);
    const fetch = respond({});
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus />);
    await screen.findByText("Connected");
    expect(fetch.mock.calls[0][1].headers).toEqual({
      Authorization: "Bearer t",
    });
    await authStore.clearUserData();
  });

  it("polls when asked, and stops after three failures in a row", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockRejectedValue(new TypeError("down"));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus enablePolling checkInterval={1000} />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not poll by default", async () => {
    vi.useFakeTimers();
    const fetch = respond({});
    vi.stubGlobal("fetch", fetch);
    render(<ConnectionStatus checkInterval={1000} />);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("useIsMobile", () => {
  it("tracks the window width against the 768px breakpoint", () => {
    let listener: (() => void) | undefined;
    vi.spyOn(window, "matchMedia").mockImplementation(
      () =>
        ({
          addEventListener: (_: string, l: () => void) => (listener = l),
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    window.innerWidth = 500;
    const { result } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);
    window.innerWidth = 1024;
    act(() => listener!());
    expect(result.current).toBe(false);
  });
});

describe("use-toast", () => {
  it("shows one toast at a time, updates and dismisses it", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => {
      toast({ title: "first" });
    });
    let handle: ReturnType<typeof toast>;
    act(() => {
      handle = toast({ title: "second" });
    });
    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].title).toBe("second");

    act(() => handle.update({ id: handle.id, title: "updated" }));
    expect(result.current.toasts[0].title).toBe("updated");

    act(() => result.current.toasts[0].onOpenChange!(true));
    expect(result.current.toasts[0].open).toBe(true);
    act(() => result.current.toasts[0].onOpenChange!(false));
    expect(result.current.toasts[0].open).toBe(false);
    act(() => handle.dismiss()); // already queued for removal

    act(() => {
      vi.runAllTimers();
    });
    expect(result.current.toasts).toHaveLength(0);
  });

  it("dismisses every toast at once", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());
    act(() => {
      toast({ title: "a" });
    });
    act(() => result.current.dismiss());
    expect(result.current.toasts.every((t) => !t.open)).toBe(true);
    act(() => {
      vi.runAllTimers();
    });
    expect(result.current.toasts).toHaveLength(0);
  });

  it("reducer: REMOVE_TOAST without an id empties the list", () => {
    const state = { toasts: [{ id: "1" }, { id: "2" }] };
    expect(reducer(state, { type: "REMOVE_TOAST" }).toasts).toEqual([]);
    expect(
      reducer(state, { type: "REMOVE_TOAST", toastId: "1" }).toasts,
    ).toEqual([{ id: "2" }]);
    expect(
      reducer(state, { type: "UPDATE_TOAST", toast: { id: "9" } }).toasts,
    ).toEqual(state.toasts);
  });
});
