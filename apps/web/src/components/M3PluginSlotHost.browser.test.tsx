import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { useRenewingPluginList } from "./M3PluginSlotHost";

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
  await expect.poll(() => fetchListing.mock.calls.length).toBe(1);

  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchListing).toHaveBeenCalledTimes(1);

  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => fetchListing.mock.calls.length).toBe(2);

  await screen.unmount();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchListing).toHaveBeenCalledTimes(2);
});
