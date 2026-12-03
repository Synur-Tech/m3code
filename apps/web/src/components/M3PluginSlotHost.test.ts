import { describe, expect, it } from "vite-plus/test";

import { findPluginIdForFrameWindow, registerPluginFrame } from "./M3PluginSlotHost";

const fakeFrame = () => {
  const contentWindow = {} as Window;
  return { frame: { contentWindow } as HTMLIFrameElement, contentWindow };
};

describe("plugin frame registry", () => {
  it("keeps authenticating a plugin's other frame when one of its slots unmounts", () => {
    const frames = new Map<HTMLIFrameElement, string>();
    const panel = fakeFrame();
    const toolbar = fakeFrame();
    const unregisterPanel = registerPluginFrame(frames, "tasks", panel.frame);
    registerPluginFrame(frames, "tasks", toolbar.frame);

    unregisterPanel();

    expect(findPluginIdForFrameWindow(frames, toolbar.contentWindow)).toBe("tasks");
    expect(findPluginIdForFrameWindow(frames, panel.contentWindow)).toBeUndefined();
  });

  it("does not authenticate a window that no plugin frame owns", () => {
    const frames = new Map<HTMLIFrameElement, string>();
    registerPluginFrame(frames, "tasks", fakeFrame().frame);
    expect(findPluginIdForFrameWindow(frames, {} as Window)).toBeUndefined();
    expect(findPluginIdForFrameWindow(frames, null)).toBeUndefined();
  });
});
