import { isPrivateNetworkHost, normalizeHostname } from "@t3tools/shared/hostClassification";

const CLOUD_METADATA_HOSTNAMES: ReadonlySet<string> = new Set([
  "metadata.google.internal",
  "169.254.169.254",
  "fd00:ec2::254",
]);

const IPV6_HEXTET_COUNT = 8;

/** The eight hextets of an IPv6 literal, or null for anything else. */
const ipv6Hextets = (hostname: string): readonly number[] | null => {
  const bare = normalizeHostname(hostname).replace(/%.*$/u, "");
  if (!bare.includes(":")) return null;
  // The URL parser accepts every IPv6 spelling and serializes it compressed, lowercase, all hex.
  const canonical = URL.parse(`http://[${bare}]`)?.hostname.slice(1, -1);
  if (canonical === undefined) return null;
  const [head = "", tail] = canonical.split("::");
  const headHextets = head === "" ? [] : head.split(":");
  const tailHextets = tail === undefined || tail === "" ? [] : tail.split(":");
  const elided =
    tail === undefined ? 0 : IPV6_HEXTET_COUNT - headHextets.length - tailHextets.length;
  return [...headHextets, ...Array.from({ length: elided }, () => "0"), ...tailHextets].map(
    (hextet) => Number.parseInt(hextet, 16),
  );
};

const dottedIpv4 = (high: number, low: number) =>
  [high >>> 8, high & 0xff, low >>> 8, low & 0xff].join(".");

const startsWith = (hextets: readonly number[], prefix: readonly number[]) =>
  prefix.every((hextet, index) => hextets[index] === hextet);

/** The IPv4 address an IPv6 address carries for translation or tunnelling, if any. */
const embeddedIpv4 = (hextets: readonly number[]): string | null => {
  const [, second = 0, third = 0, , , , seventh = 0, eighth = 0] = hextets;
  const isIpv4Compatible = startsWith(hextets, [0, 0, 0, 0, 0, 0]);
  const isIpv4Mapped = startsWith(hextets, [0, 0, 0, 0, 0, 0xffff]);
  const isIpv4Translated = startsWith(hextets, [0, 0, 0, 0, 0xffff, 0]);
  const isNat64 = startsWith(hextets, [0x64, 0xff9b, 0, 0, 0, 0]);
  if (isIpv4Compatible || isIpv4Mapped || isIpv4Translated || isNat64) {
    return dottedIpv4(seventh, eighth);
  }
  const isSixToFour = hextets[0] === 0x2002;
  return isSixToFour ? dottedIpv4(second, third) : null;
};

const isSiteLocalIpv6 = (hextets: readonly number[]) => ((hextets[0] ?? 0) & 0xffc0) === 0xfec0;

/** RFC 8215 local-use NAT64 (`64:ff9b:1::/48`) translates only inside a private network. */
const isLocalUseNat64 = (hextets: readonly number[]) => startsWith(hextets, [0x64, 0xff9b, 1]);

const isInternalIpv6Host = (hostname: string): boolean => {
  if (!normalizeHostname(hostname).includes(":")) return false;
  const hextets = ipv6Hextets(hostname);
  // Nothing routable is spelled with a colon yet refused by the URL parser.
  if (hextets === null) return true;
  if (isSiteLocalIpv6(hextets) || isLocalUseNat64(hextets)) return true;
  const ipv4 = embeddedIpv4(hextets);
  return ipv4 !== null && isInternalNetworkHost(ipv4);
};

/**
 * Whether a URL hostname or resolved address names this machine, a private or link-local
 * network, or a cloud metadata service: places a saved tracker credential must never be sent.
 * Literal names only; resolving a name first is `server/outboundAddress`'s job.
 */
export const isInternalNetworkHost = (hostname: string): boolean =>
  isPrivateNetworkHost(hostname) ||
  CLOUD_METADATA_HOSTNAMES.has(normalizeHostname(hostname)) ||
  isInternalIpv6Host(hostname);
