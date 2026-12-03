import { isPrivateNetworkHost, normalizeHostname } from "@t3tools/shared/hostClassification";

const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  "metadata.google.internal",
  "169.254.169.254",
  "fd00:ec2::254",
]);

/**
 * Whether a URL hostname names this machine, a private or link-local network, or a cloud
 * metadata service: places a saved tracker credential must never be sent. Literal names only;
 * nothing is resolved through DNS.
 */
export const isInternalNetworkHost = (hostname: string): boolean =>
  isPrivateNetworkHost(hostname) || CLOUD_METADATA_HOSTNAMES.has(normalizeHostname(hostname));
