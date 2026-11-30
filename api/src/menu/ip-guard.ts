// SSRF guard for menu imports (red-team finding 7). A hostname that passes the syntax check in
// publicSourceUrl can still resolve to a private, loopback, link-local or cloud-metadata address,
// so every destination (and every redirect hop) is resolved and each address checked first.

/** Looks up the A and AAAA records for a hostname. */
export type Resolver = (hostname: string) => Promise<string[]>;

function v4Bytes(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return bytes.every((b) => b >= 0 && b <= 255) ? bytes : null;
}

const V4_BLOCKED: [number[], number][] = [
  [[0, 0, 0, 0], 8], // "this" network
  [[10, 0, 0, 0], 8], // private
  [[100, 64, 0, 0], 10], // carrier-grade NAT
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local, includes 169.254.169.254 metadata
  [[172, 16, 0, 0], 12], // private
  [[192, 0, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2, 0], 24], // documentation
  [[192, 88, 99, 0], 24], // 6to4 relay anycast
  [[192, 168, 0, 0], 16], // private
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // documentation
  [[203, 0, 113, 0], 24], // documentation
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved, includes broadcast
];

function inV4(bytes: number[], [net, bits]: [number[], number]): boolean {
  for (let i = 0; i < 4; i++) {
    const take = Math.max(0, Math.min(8, bits - i * 8));
    if (take === 0) return true;
    const mask = (0xff << (8 - take)) & 0xff;
    if ((bytes[i] & mask) !== (net[i] & mask)) return false;
  }
  return true;
}

/** 16 bytes of an IPv6 address, or null if it isn't one. Accepts an embedded dotted IPv4 tail. */
function v6Bytes(input: string): number[] | null {
  let ip = input.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip.includes(":")) return null;
  const tail = ip.match(/:(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const v4 = v4Bytes(tail[1]);
    if (!v4) return null;
    ip = `${ip.slice(0, -tail[1].length)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s ? s.split(":") : []);
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    out.push(n >> 8, n & 0xff);
  }
  return out;
}

function isBlockedV4(bytes: number[]): boolean {
  return V4_BLOCKED.some((range) => inV4(bytes, range));
}

function isBlockedV6(b: number[]): boolean {
  const zeroUpTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeroUpTo(15) && (b[15] === 0 || b[15] === 1)) return true; // :: and ::1
  if (zeroUpTo(10) && b[10] === 0xff && b[11] === 0xff) return isBlockedV4(b.slice(12)); // IPv4-mapped
  if (zeroUpTo(12)) return isBlockedV4(b.slice(12)); // deprecated IPv4-compatible
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return true; // NAT64 64:ff9b::/96 and /48 local use
  if ((b[0] & 0xfe) === 0xfc) return true; // unique local fc00::/7, includes fd00:ec2::254 metadata
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // link-local fe80::/10
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // site-local fec0::/10
  if (b[0] === 0xff) return true; // multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
  if (b[0] === 0x20 && b[1] === 0x02) return isBlockedV4(b.slice(2, 6)); // 6to4 embeds an IPv4 address
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true; // Teredo
  return false;
}

/** True when an address is not a routable public unicast address. Anything unparseable counts as blocked. */
export function isBlockedAddress(ip: string): boolean {
  const v4 = v4Bytes(ip);
  if (v4) return isBlockedV4(v4);
  const v6 = v6Bytes(ip);
  return v6 ? isBlockedV6(v6) : true;
}

const DOH_URL = "https://cloudflare-dns.com/dns-query";
const A = 1;
const AAAA = 28;

/** Resolver over DNS-over-HTTPS (JSON API), usable from a Worker, which has no DNS API. */
export function dohResolver(fetcher: typeof fetch = (i, init) => fetch(i, init)): Resolver {
  return async (hostname) => {
    const lookups = await Promise.all(
      (["A", "AAAA"] as const).map(async (type) => {
        const res = await fetcher(`${DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`, { headers: { accept: "application/dns-json" } });
        if (!res.ok) throw new Error(`DNS lookup for ${hostname} failed with HTTP ${res.status}`);
        const body = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
        return (body.Answer ?? []).filter((a) => a.type === A || a.type === AAAA).map((a) => a.data);
      }),
    );
    return lookups.flat();
  };
}

let defaultResolver: Resolver = dohResolver();

/** Tests swap the network resolver for a stub; production keeps DNS-over-HTTPS. */
export function setDefaultResolver(resolver: Resolver): Resolver {
  const previous = defaultResolver;
  defaultResolver = resolver;
  return previous;
}

export type SourceErrorStatus = 400 | 413 | 415 | 502 | 504;

/** A menu source the API refuses or cannot download; the route answers with its status and message. */
export class SourceRejectedError extends Error {
  constructor(message: string, readonly status: SourceErrorStatus = 400) {
    super(message);
  }
}

/**
 * Resolves a hostname and rejects it unless every address is public. Fails closed: no answer, a
 * lookup error or any private address all reject. (A DNS answer can change between this check and
 * the fetch; Workers cannot reach private networks anyway, so this mainly guards local runs.)
 */
export async function assertPublicHost(hostname: string, resolve: Resolver = defaultResolver): Promise<void> {
  let addresses: string[];
  try {
    addresses = await resolve(hostname);
  } catch {
    throw new SourceRejectedError(`Menu URL host ${hostname} could not be resolved.`);
  }
  if (addresses.length === 0) throw new SourceRejectedError(`Menu URL host ${hostname} could not be resolved.`);
  if (addresses.some(isBlockedAddress)) {
    throw new SourceRejectedError("Menu URL must point to a public website, not a private, loopback or metadata address.");
  }
}
