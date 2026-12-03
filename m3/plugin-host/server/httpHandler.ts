// @effect-diagnostics globalFetch:off -- standalone M3 plugin host proxies requests to local sidecar servers over loopback HTTP.
import { M3_PLUGIN_SDK_SOURCE } from "../sdk/m3-plugin-sdk.ts";
import type { M3PluginRecord } from "../manifest.ts";
import { PluginHostManager } from "./PluginHostManager.ts";

export interface M3PluginHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;
  readonly readText: () => Promise<string>;
  readonly readBytes: () => Promise<Uint8Array>;
}

export interface M3PluginHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array | string;
}

export type M3PluginCapabilityVerdict = "valid" | "invalid" | "other-plugin";

export interface M3PluginContentAccess {
  readonly issue: (pluginId: string) => Promise<string>;
  readonly verify: (pluginId: string, capability: string) => Promise<M3PluginCapabilityVerdict>;
  readonly msUntilRenewal: () => Promise<number>;
}

const M3_PLUGIN_API_PREFIX = "/api/m3-plugins";
const M3_PLUGIN_SDK_PATH = `${M3_PLUGIN_API_PREFIX}/sdk.js`;
const STATIC_CONTENT_PREFIX = `${M3_PLUGIN_API_PREFIX}/static/`;
const SIDECAR_CONTENT_PREFIX = `${M3_PLUGIN_API_PREFIX}/sidecar/`;
const SIDECAR_PREFLIGHT_MAX_AGE_SECONDS = 600;

// Plugin pages are served from the app's origin, so the browser must run them in an opaque origin
// even when opened directly rather than through the sandboxed slot iframe. That origin is "null",
// so their own subresource and sidecar requests are cross-origin and carry no cookie.
const PLUGIN_CONTENT_HEADERS = {
  "content-security-policy": "sandbox allow-scripts allow-forms",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "access-control-allow-origin": "*",
} as const;

const SIDECAR_PREFLIGHT_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE",
  "access-control-allow-headers": "content-type, accept",
  "access-control-max-age": String(SIDECAR_PREFLIGHT_MAX_AGE_SECONDS),
} as const;

export function isPluginContentPath(pathname: string): boolean {
  return pathname.startsWith(STATIC_CONTENT_PREFIX) || pathname.startsWith(SIDECAR_CONTENT_PREFIX);
}

export function requiresMaintainerSession(pathname: string): boolean {
  return !(pathname === M3_PLUGIN_SDK_PATH || isPluginContentPath(pathname));
}

function jsonResponse(body: unknown, status = 200): M3PluginHttpResponse {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
    body: JSON.stringify(body),
  };
}

function errorResponse(message: string, status = 400): M3PluginHttpResponse {
  return jsonResponse({ ok: false, error: message }, status);
}

async function readJsonBody(request: M3PluginHttpRequest): Promise<Record<string, unknown>> {
  try {
    const raw = await request.readText();
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface PluginContentPath {
  readonly pluginId: string;
  readonly capability: string;
  readonly subPath: string;
}

function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function parsePluginContentPath(pathname: string, prefix: string): PluginContentPath | null {
  const [encodedPluginId = "", capability = "", ...subPathSegments] = pathname
    .slice(prefix.length)
    .split("/");
  const pluginId = decodePathSegment(encodedPluginId);
  if (pluginId === null) return null;
  return { pluginId, capability, subPath: subPathSegments.join("/") };
}

const malformedContentPathResponse = () => errorResponse("Malformed plugin content path.", 400);

function withCapabilityInEntryUrl(entryUrl: string, pluginId: string, capability: string): string {
  const encodedPluginId = encodeURIComponent(pluginId);
  for (const prefix of [STATIC_CONTENT_PREFIX, SIDECAR_CONTENT_PREFIX]) {
    const pluginPrefix = `${prefix}${encodedPluginId}/`;
    if (entryUrl.startsWith(pluginPrefix)) {
      return `${pluginPrefix}${capability}/${entryUrl.slice(pluginPrefix.length)}`;
    }
  }
  return entryUrl;
}

async function withContentCapability(
  plugin: M3PluginRecord,
  access: M3PluginContentAccess,
): Promise<M3PluginRecord> {
  if (plugin.entryUrl === null) return plugin;
  const pluginId = plugin.manifest.id;
  const capability = await access.issue(pluginId);
  return { ...plugin, entryUrl: withCapabilityInEntryUrl(plugin.entryUrl, pluginId, capability) };
}

async function refuseUnlessCapabilityValid(
  access: M3PluginContentAccess,
  content: PluginContentPath,
): Promise<M3PluginHttpResponse | null> {
  const verdict = await access.verify(content.pluginId, content.capability);
  if (verdict === "valid") return null;
  return verdict === "other-plugin"
    ? errorResponse("Capability belongs to another plugin.", 403)
    : errorResponse("Missing or expired plugin capability.", 401);
}

async function proxyToSidecar(
  manager: PluginHostManager,
  pluginId: string,
  subPath: string,
  search: string,
  request: M3PluginHttpRequest,
): Promise<M3PluginHttpResponse> {
  let port = manager.getSidecarPort(pluginId);
  if (port === null) {
    await manager.list();
    port = manager.getSidecarPort(pluginId);
  }
  if (port === null) {
    return errorResponse(`Sidecar for plugin "${pluginId}" is not running.`, 503);
  }

  const targetUrl = `http://127.0.0.1:${port}/${subPath.replace(/^\/+/, "")}${search}`;
  const method = request.method;
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await request.readBytes() : undefined;
  const contentType = request.headers["content-type"];
  const accept = request.headers["accept"];

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers: {
        ...(typeof contentType === "string" ? { "content-type": contentType } : {}),
        accept: typeof accept === "string" ? accept : "*/*",
      },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    return {
      status: upstream.status,
      headers: {
        ...PLUGIN_CONTENT_HEADERS,
        "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
      },
      body: bytes,
    };
  } catch (err) {
    return errorResponse(
      `Sidecar proxy error: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
}

export async function handleM3PluginHttpRequest(
  manager: PluginHostManager,
  access: M3PluginContentAccess,
  request: M3PluginHttpRequest,
): Promise<M3PluginHttpResponse> {
  const parsedUrl = new URL(request.url, "http://localhost");
  const pathname = parsedUrl.pathname;
  const method = request.method;

  if (pathname === M3_PLUGIN_API_PREFIX && method === "GET") {
    const listing = await manager.list();
    const [plugins, capabilityRefreshAfterMs] = await Promise.all([
      Promise.all(listing.plugins.map((plugin) => withContentCapability(plugin, access))),
      access.msUntilRenewal(),
    ]);
    return jsonResponse({ ...listing, plugins, capabilityRefreshAfterMs });
  }

  if (pathname === M3_PLUGIN_SDK_PATH && method === "GET") {
    return {
      status: 200,
      headers: {
        ...PLUGIN_CONTENT_HEADERS,
        "content-type": "application/javascript; charset=utf-8",
      },
      body: M3_PLUGIN_SDK_SOURCE,
    };
  }

  if (pathname === "/api/m3-plugins/install" && method === "POST") {
    const body = await readJsonBody(request);
    const source = typeof body.source === "string" ? body.source.trim() : "";
    if (!source) return errorResponse('Missing required field "source".', 400);
    try {
      const plugin = await manager.install({
        source,
        ...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
        ...(body.link === true ? { link: true } : {}),
      });
      return jsonResponse({ ok: true, plugin });
    } catch (err) {
      return errorResponse(err instanceof Error ? err.message : String(err), 400);
    }
  }

  if (pathname === "/api/m3-plugins/uninstall" && method === "POST") {
    const body = await readJsonBody(request);
    const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
    if (!pluginId) return errorResponse('Missing required field "pluginId".', 400);
    const removed = await manager.uninstall(pluginId);
    return jsonResponse({ ok: true, removed, pluginId });
  }

  if (pathname === "/api/m3-plugins/toggle" && method === "POST") {
    const body = await readJsonBody(request);
    const pluginId = typeof body.pluginId === "string" ? body.pluginId.trim() : "";
    if (!pluginId || typeof body.enabled !== "boolean") {
      return errorResponse('Fields "pluginId" and boolean "enabled" are required.', 400);
    }
    try {
      const plugin = await manager.setEnabled(pluginId, body.enabled);
      return jsonResponse({ ok: true, plugin });
    } catch (err) {
      return errorResponse(err instanceof Error ? err.message : String(err), 404);
    }
  }

  if (pathname === "/api/m3-plugins/reload" && method === "POST") {
    const result = await manager.reload();
    return jsonResponse({ ok: true, ...result });
  }

  if (pathname === "/api/m3-plugins/event" && method === "POST") {
    const body = await readJsonBody(request);
    const eventName = typeof body.event === "string" ? body.event.trim() : "";
    const payload =
      typeof body.payload === "object" && body.payload !== null && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};
    if (!eventName) return errorResponse('Missing required field "event".', 400);
    const message = manager.publishEvent(eventName, payload);
    return jsonResponse({ ok: true, message });
  }

  if (pathname.startsWith(STATIC_CONTENT_PREFIX) && method === "GET") {
    const content = parsePluginContentPath(pathname, STATIC_CONTENT_PREFIX);
    if (content === null) return malformedContentPathResponse();
    const refusal = await refuseUnlessCapabilityValid(access, content);
    if (refusal) return refusal;
    const asset = await manager.resolveStaticAsset(
      content.pluginId,
      content.subPath || "index.html",
    );
    if (!asset) return errorResponse("Plugin asset not found.", 404);
    return {
      status: 200,
      headers: {
        ...PLUGIN_CONTENT_HEADERS,
        "content-type": asset.contentType,
      },
      body: asset.bytes,
    };
  }

  if (pathname.startsWith(SIDECAR_CONTENT_PREFIX)) {
    const content = parsePluginContentPath(pathname, SIDECAR_CONTENT_PREFIX);
    if (content === null) return malformedContentPathResponse();
    const refusal = await refuseUnlessCapabilityValid(access, content);
    if (refusal) return refusal;
    if (method === "OPTIONS") {
      return { status: 204, headers: SIDECAR_PREFLIGHT_HEADERS, body: "" };
    }
    return proxyToSidecar(manager, content.pluginId, content.subPath, parsedUrl.search, request);
  }

  return errorResponse("Unknown M3 plugin endpoint.", 404);
}
