import ipaddr from "ipaddr.js";

/**
 * Whether `address` is a host on the public internet: global unicast, and
 * none of the ranges that lead somewhere else — loopback, private and
 * link-local networks, and the IPv6 blocks that carry an IPv4 address inside
 * them, which a gateway would unwrap into one of the former.
 */
export function isPublicAddress(address: string): boolean {
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    // `process` reads `::ffff:10.0.0.1` as the IPv4 address it stands for.
    parsed = ipaddr.process(address);
  } catch {
    return false;
  }
  if (parsed.range() !== "unicast") return false;
  // ipaddr.js names every range it knows and calls the rest unicast. For
  // IPv6 the rest is mostly unassigned space, and only 2000::/3 is routed.
  return (
    parsed instanceof ipaddr.IPv4 ||
    parsed.match(ipaddr.IPv6.parse("2000::"), 3)
  );
}

/** One spelling per address, for comparing two of them. */
export function canonicalAddress(address: string): string {
  // An interface's link-local address may come with its zone.
  const bare = address.split("%")[0] ?? address;
  try {
    return ipaddr.process(bare).toNormalizedString();
  } catch {
    return address;
  }
}
