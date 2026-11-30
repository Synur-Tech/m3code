import type { RemoteTransportPolicy } from "@t3tools/contracts";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Option from "effect/Option";

import {
  isLocalLoopbackHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

/**
 * How a request reached this server. SSH port-forwards present as loopback
 * traffic, so they count as `loopback`; the client labels them separately.
 */
export type RequestTransportKind = "loopback" | "tailscale" | "tunnel" | "lan-or-proxy";

const TUNNEL_HEADERS = ["cf-connecting-ip", "cf-ray"] as const;

const PROXY_FORWARDING_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip"] as const;

const lastForwardedFor = (
  headers: HttpServerRequest.HttpServerRequest["headers"],
): string | undefined => {
  const forwarded = headers["x-forwarded-for"];
  if (typeof forwarded !== "string") return undefined;
  const entries = forwarded
    .split(",")
    .map((entry) =>
      entry
        .trim()
        .replace(/^\[|\]$/g, "")
        .replace(/^::ffff:/i, ""),
    )
    .filter((entry) => entry.length > 0);
  return entries.at(-1);
};

const hasProxyForwardingHeaders = (
  headers: HttpServerRequest.HttpServerRequest["headers"],
): boolean => PROXY_FORWARDING_HEADERS.some((header) => headers[header] !== undefined);

const isTailscaleAddress = (address: string): boolean =>
  isSharedAddressSpaceHost(address) || isTailnetHost(address);

/**
 * Classifies the request by transport origin. For loopback proxies, reads the
 * rightmost X-Forwarded-For entry and never classifies proxied requests as `loopback`.
 */
export const classifyRequestTransport = (
  request: Pick<HttpServerRequest.HttpServerRequest, "remoteAddress" | "headers">,
): RequestTransportKind => {
  const headers = request.headers;
  for (const header of TUNNEL_HEADERS) {
    if (headers[header] !== undefined) return "tunnel";
  }
  const peer = Option.getOrUndefined(request.remoteAddress);
  if (peer === undefined) return "lan-or-proxy";
  const normalizedPeer = peer.replace(/^::ffff:/i, "");
  if (isTailscaleAddress(normalizedPeer)) return "tailscale";
  if (isLocalLoopbackHost(normalizedPeer)) {
    if (!hasProxyForwardingHeaders(headers)) return "loopback";
    const forwarded = lastForwardedFor(headers);
    if (forwarded !== undefined && isTailscaleAddress(forwarded)) return "tailscale";
    return "lan-or-proxy";
  }
  return "lan-or-proxy";
};

/** Transports a `private-e2ee-only` server answers. */
export const isPrivateTransport = (kind: RequestTransportKind): boolean =>
  kind === "loopback" || kind === "tailscale";

export const transportAllowedByPolicy = (
  kind: RequestTransportKind,
  policy: RemoteTransportPolicy,
): boolean => policy === "any" || isPrivateTransport(kind);
