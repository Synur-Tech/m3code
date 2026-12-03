import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { useRenewingPluginList } from "./M3PluginSlotHost";
import { LISTING_RETRY_INITIAL_MS } from "./M3PluginSlotHost.logic";

const RENEWAL_MS = 1000;

function listing(entryUrl: string) {
  return {
    pluginsDir: "/plugins",
    capabilityRefreshAfterMs: RENEWAL_MS,
    plugins: [
      {
        manifest: {
          id: "tasks",
          name: "Tasks",
          version: "1.0.0",
          runtime: { type: "static" },
          slots: ["right-panel"],
          subscriptions: [],
        },
        enabled: true,
        status: "active",
        entryUrl,
        sidecarPort: null,
      },
    ],
  };
}

function Probe() {
  const { plugins } = useRenewingPluginList();
  return (
    <>
      {plugins.map((plugin) => (
        <iframe
          key={plugin.manifest.id}
          title={plugin.manifest.name}
          src={plugin.entryUrl ?? undefined}
          sandbox="allow-scripts"
        />
      ))}
    </>
  );
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

it("lists plugins again when their capabilities renew, without reloading unchanged frames", async () => {
  using _timers = fakeTimers();
  const entryUrls = ["/cap-1/index.html", "/cap-1/index.html", "/cap-2/index.html"];
  const fetchListing = vi.fn(
    async () => new Response(JSON.stringify(listing(entryUrls.shift() ?? "/cap-2/index.html"))),
  );
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  await flush();
  const frame = screen.container.querySelector("iframe");
  expect(frame?.getAttribute("src")).toBe("/cap-1/index.html");

  await act(() => vi.advanceTimersByTimeAsync(RENEWAL_MS - 1));
  expect(fetchListing).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(fetchListing).toHaveBeenCalledTimes(2);
  expect(screen.container.querySelector("iframe")).toBe(frame);
  expect(frame?.getAttribute("src")).toBe("/cap-1/index.html");

  await act(() => vi.advanceTimersByTimeAsync(RENEWAL_MS));
  expect(fetchListing).toHaveBeenCalledTimes(3);
  expect(frame?.getAttribute("src")).toBe("/cap-2/index.html");

  await screen.unmount();
  await act(() => vi.advanceTimersByTimeAsync(RENEWAL_MS * 2));
  expect(fetchListing).toHaveBeenCalledTimes(3);
});

it("lists plugins again when the window is shown, and stops listening once unmounted", async () => {
  let visibility: DocumentVisibilityState = "visible";
  using _visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockImplementation(() => visibility);
  const fetchListing = vi.fn(async () => new Response(JSON.stringify(listing("/cap/index.html"))));
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  using _timers = fakeTimers();
  await flush();
  expect(fetchListing).toHaveBeenCalledTimes(1);

  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchListing).toHaveBeenCalledTimes(1);

  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await flush();
  expect(fetchListing).toHaveBeenCalledTimes(2);

  await screen.unmount();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchListing).toHaveBeenCalledTimes(2);
});

it("keeps renewing after a listing fails", async () => {
  using _timers = fakeTimers();
  const outcomes = [
    () => new Response(JSON.stringify(listing("/cap-1/index.html"))),
    () => new Response(null, { status: 503 }),
    () => new Response(JSON.stringify(listing("/cap-2/index.html"))),
  ];
  const fetchListing = vi.fn(async () => (outcomes.shift() ?? outcomes[0]!)());
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  await flush();

  await act(() => vi.advanceTimersByTimeAsync(RENEWAL_MS));
  expect(fetchListing).toHaveBeenCalledTimes(2);
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap-1/index.html");

  await act(() => vi.advanceTimersByTimeAsync(LISTING_RETRY_INITIAL_MS));
  expect(fetchListing).toHaveBeenCalledTimes(3);
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap-2/index.html");
});

it("retries the first listing when the server is not reachable yet", async () => {
  using _timers = fakeTimers();
  const outcomes: Array<() => Response> = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => new Response(JSON.stringify(listing("/cap/index.html"))),
  ];
  const fetchListing = vi.fn(async () => outcomes.shift()!());
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  await flush();
  expect(screen.container.querySelector("iframe")).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(LISTING_RETRY_INITIAL_MS));
  expect(fetchListing).toHaveBeenCalledTimes(2);
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap/index.html");
});

it("ignores a listing that resolves after a newer one", async () => {
  const pendingResponses: Array<(response: Response) => void> = [];
  const fetchListing = vi.fn(
    () => new Promise<Response>((resolve) => pendingResponses.push(resolve)),
  );
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  using _timers = fakeTimers();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pendingResponses).toHaveLength(2);
  const [resolveOlder, resolveNewer] = pendingResponses;

  resolveNewer!(new Response(JSON.stringify(listing("/cap-new/index.html"))));
  await flush();
  resolveOlder!(new Response(JSON.stringify(listing("/cap-old/index.html"))));
  await flush();

  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap-new/index.html");
});

it("cancels a pending renewal timer when another refresh starts", async () => {
  using _timers = fakeTimers();
  let resolveSecond: ((response: Response) => void) | undefined;
  let call = 0;
  const fetchListing = vi.fn(() => {
    call += 1;
    if (call === 1) {
      return Promise.resolve(new Response(JSON.stringify(listing("/cap-1/index.html"))));
    }
    if (call === 2) {
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    }
    return Promise.resolve(new Response(null, { status: 503 }));
  });
  using _fetch = stubGlobal("fetch", fetchListing);
  await using screen = await render(<Probe />, { router: false });
  await flush();
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap-1/index.html");

  await act(() => vi.advanceTimersByTimeAsync(RENEWAL_MS - 10));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchListing).toHaveBeenCalledTimes(2);

  await act(() => vi.advanceTimersByTimeAsync(20));
  expect(fetchListing).toHaveBeenCalledTimes(2);

  resolveSecond!(new Response(JSON.stringify(listing("/cap-2/index.html"))));
  await flush();
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("/cap-2/index.html");
});
