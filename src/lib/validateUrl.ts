import { BlockList, isIP } from "node:net"

// Address ranges that are not on the public internet: loopback, private networks, link-local
// (169.254.x.x includes the cloud metadata address), multicast and reserved space.
const blocked = new BlockList()

const IPV4_RANGES = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking networks
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes 255.255.255.255
] as const

const IPV6_RANGES = [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7], // unique local (the IPv6 "private network")
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const

for (const [address, prefix] of IPV4_RANGES) blocked.addSubnet(address, prefix, "ipv4")
for (const [address, prefix] of IPV6_RANGES) blocked.addSubnet(address, prefix, "ipv6")

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal"]

// True if the URL points at this machine or a private network. Checks the hostname as written,
// without a DNS lookup, so a public name that resolves to a private address is not caught.
// Fails closed: a URL that cannot be parsed counts as blocked.
export function isPrivateTarget(rawUrl: string): boolean {
  let host: string
  try {
    // The URL parser rewrites tricks like http://2130706433, http://0x7f.1 and http://127.1 to 127.0.0.1.
    host = new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return true
  }

  host = host.replace(/\.$/, "") // "localhost." with a trailing dot is the same name
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1) // IPv6 is written in brackets

  const family = isIP(host)
  if (family !== 0) return blocked.check(host, family === 4 ? "ipv4" : "ipv6")

  return host === "localhost" || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))
}
