import { describe, expect, it } from "@effect/vitest";

import { isInternalNetworkHost } from "./outboundHost.ts";

const hostnameOf = (url: string) => new URL(url).hostname;

describe("isInternalNetworkHost", () => {
  it.each([
    "https://localhost",
    "https://127.0.0.1",
    "https://127.8.9.10",
    "https://[::1]",
    "https://10.0.0.5",
    "https://172.16.0.1",
    "https://172.31.255.255",
    "https://192.168.1.10",
    "https://169.254.10.10",
    "https://169.254.169.254",
    "https://[fe80::1]",
    "https://[fc00::1]",
    "https://[fd12:3456::1]",
    "https://[fd00:ec2::254]",
    "https://metadata.google.internal",
    "https://METADATA.GOOGLE.INTERNAL.",
    "https://[::ffff:169.254.169.254]",
    "https://2130706433",
    "https://0x7f.0.0.1",
    "https://[::127.0.0.1]",
    "https://[::7f00:1]",
    "https://[::ffff:0:7f00:1]",
    "https://[::ffff:0:127.0.0.1]",
    "https://[64:ff9b::a00:1]",
    "https://[64:ff9b::192.168.0.1]",
    "https://[2002:c0a8:101::1]",
    "https://[2002:a9fe:a9fe::]",
    "https://[fec0::1]",
    "https://[feff:1::]",
    "https://[64:ff9b:1::a00:1]",
    "https://[64:ff9b:1::808:808]",
    "https://[64:ff9b:1:ffff::1]",
  ])("refuses %s", (url) => {
    expect(isInternalNetworkHost(hostnameOf(url))).toBe(true);
  });

  it.each([
    "https://acme.atlassian.net",
    "https://vikunja.example.com",
    "https://172.32.0.1",
    "https://8.8.8.8",
    "https://[2606:4700::1111]",
    "https://[::ffff:8.8.8.8]",
    "https://[64:ff9b::808:808]",
    "https://[2002:808:808::1]",
  ])("allows %s", (url) => {
    expect(isInternalNetworkHost(hostnameOf(url))).toBe(false);
  });

  it.each(["::ffff:127.0.0.1", "10.1.2.3", "fe80::1%en0", "::ffff:0:a00:1"])(
    "refuses the resolved address %s",
    (address) => {
      expect(isInternalNetworkHost(address)).toBe(true);
    },
  );
});
