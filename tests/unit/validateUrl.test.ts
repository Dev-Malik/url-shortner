import { describe, it, expect } from "vitest"
import { isPrivateTarget } from "../../src/lib/validateUrl.js"

describe("isPrivateTarget", () => {
  it.each([
    ["localhost", "http://localhost/admin"],
    ["localhost with a trailing dot", "http://localhost./"],
    ["localhost in capitals", "http://LOCALHOST:8080/"],
    ["a subdomain of localhost", "http://app.localhost/"],
    [".local name", "http://printer.local/"],
    [".internal name", "http://db.internal/"],
    ["loopback", "http://127.0.0.1:5432/"],
    ["anywhere in 127.x", "http://127.45.6.7/"],
    ["0.0.0.0", "http://0.0.0.0/"],
    ["10.x network", "http://10.0.0.5/"],
    ["172.16 network", "http://172.16.0.1/"],
    ["top of the 172.16 block", "http://172.31.255.255/"],
    ["192.168 network", "http://192.168.1.1/admin"],
    ["cloud metadata address", "http://169.254.169.254/latest/meta-data/"],
    ["carrier-grade NAT", "http://100.64.0.1/"],
    ["multicast", "http://224.0.0.1/"],
    ["broadcast", "http://255.255.255.255/"],
    ["loopback as one big number", "http://2130706433/"],
    ["loopback in hex", "http://0x7f.1/"],
    ["loopback in octal", "http://0177.0.0.1/"],
    ["loopback shorthand", "http://127.1/"],
    ["IPv6 loopback", "http://[::1]/"],
    ["IPv6 unspecified", "http://[::]/"],
    ["IPv6 private network", "http://[fd12:3456::1]/"],
    ["IPv6 link-local", "http://[fe80::1]/"],
    ["loopback hidden inside an IPv6 address", "http://[::ffff:127.0.0.1]/"],
    ["private address hidden inside an IPv6 address", "http://[::ffff:10.0.0.1]/"],
  ])("blocks %s", (_label, url) => {
    expect(isPrivateTarget(url)).toBe(true)
  })

  it.each([
    ["a normal site", "https://example.com/path?q=1"],
    ["a public IPv4 address", "http://8.8.8.8/"],
    ["just below the 172.16 block", "http://172.15.0.1/"],
    ["just above the 172.16 block", "http://172.32.0.1/"],
    ["just outside the 100.64 block", "http://100.128.0.1/"],
    ["a public IPv6 address", "http://[2606:4700:4700::1111]/"],
    ["a public address hidden inside an IPv6 address", "http://[::ffff:8.8.8.8]/"],
    ["a name that only contains localhost", "https://notlocalhost.com/"],
    ["a name that only contains .local", "https://example.localhost.org/"],
  ])("allows %s", (_label, url) => {
    expect(isPrivateTarget(url)).toBe(false)
  })

  it("treats a URL it cannot parse as blocked", () => {
    expect(isPrivateTarget("not a url")).toBe(true)
  })
})
