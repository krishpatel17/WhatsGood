// Red-team finding 7: menu URLs whose DNS answer or redirect leads to an internal address.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { fetchSource } from "../src/menu/fetcher";
import { assertPublicHost, dohResolver, isBlockedAddress, type Resolver, setDefaultResolver, SourceRejectedError } from "../src/menu/ip-guard";
import { renderingFetch } from "../src/menu/render";
import { createRestaurant } from "../src/restaurants/repo";
import { memoryBlobs } from "./helpers/blobs";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { PUBLIC_TEST_IP } from "./helpers/public-dns";
import { asAdmin, authDeps } from "./helpers/auth";

const page = (body = "<p>Menu</p>") => new Response(body, { headers: { "content-type": "text/html" } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const byHost = (table: Record<string, string[]>) => vi.fn<Resolver>(async (host: string) => table[host] ?? [PUBLIC_TEST_IP]);

let restore: Resolver | undefined;
afterEach(() => {
  if (restore) setDefaultResolver(restore);
  restore = undefined;
});

describe("RT-07 address classification", () => {
  it.each([
    "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "127.0.0.1", "127.8.8.8", "0.0.0.0", "169.254.169.254",
    "100.64.0.1", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::", "::1", "[::1]", "fe80::1", "fe80::1%en0", "fd00:ec2::254", "fc00::1", "ff02::1", "fec0::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254", "::127.0.0.1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "2001:db8::1", "2001:0:4136:e378::1",
    "not-an-ip", "", "1.2.3", "300.1.1.1", "1::2::3", "12345::1",
  ])("[ai] blocks private, loopback, link-local, metadata and unparseable address %s", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(["93.184.215.14", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8", "2002:808:808::1"])(
    "[ai] allows public address %s",
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );
});

describe("RT-07 DNS check on every hop", () => {
  it.each([
    ["a private IPv4 answer", ["10.0.0.5"]],
    ["the cloud metadata address", ["169.254.169.254"]],
    ["a loopback IPv6 answer", ["::1"]],
    ["an IPv4-mapped loopback answer", ["::ffff:127.0.0.1"]],
    ["one private answer among public ones", [PUBLIC_TEST_IP, "192.168.0.10"]],
    ["no answers at all", []],
  ])("[ai] a public-looking hostname with %s is refused before any request", async (_name, answers) => {
    const network = vi.fn();
    const resolve = vi.fn(async () => answers);
    const err = await fetchSource(network, "https://menu.example/food", { resolve }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceRejectedError);
    expect(err.status).toBe(400);
    expect(err.message).toMatch(/public website|could not be resolved/i);
    expect(resolve).toHaveBeenCalledWith("menu.example");
    expect(network).not.toHaveBeenCalled();
  });

  it("[ai] a resolver failure fails closed", async () => {
    const network = vi.fn();
    await expect(fetchSource(network, "https://menu.example/", { resolve: async () => { throw new Error("SERVFAIL"); } })).rejects.toThrow(/could not be resolved/);
    expect(network).not.toHaveBeenCalled();
  });

  it("[ai] a redirect to a hostname that resolves privately is refused before the second request", async () => {
    const resolve = byHost({ "rebind.example": ["127.0.0.1"] });
    const network = vi.fn().mockResolvedValueOnce(redirect("https://rebind.example/admin")).mockResolvedValue(page());
    await expect(fetchSource(network, "https://menu.example/start", { resolve })).rejects.toThrow(/public website/);
    expect(network).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenNthCalledWith(1, "menu.example");
    expect(resolve).toHaveBeenNthCalledWith(2, "rebind.example");
  });

  it("[ai] a redirect to a literal metadata IP or a non-web scheme is refused without resolving it", async () => {
    for (const location of ["http://169.254.169.254/latest/meta-data", "http://[fd00:ec2::254]/", "file:///etc/passwd", "gopher://menu.example/"]) {
      const resolve = byHost({});
      const network = vi.fn().mockResolvedValueOnce(redirect(location));
      await expect(fetchSource(network, "https://menu.example/", { resolve }), location).rejects.toThrow(SourceRejectedError);
      expect(network).toHaveBeenCalledTimes(1);
      expect(resolve).toHaveBeenCalledTimes(1);
    }
  });

  it("[ai] a redirect with an unparseable Location is a 502, not a crash", async () => {
    const network = vi.fn().mockResolvedValueOnce(redirect("http://[bad"));
    const err = await fetchSource(network, "https://menu.example/").catch((e) => e);
    expect(err).toBeInstanceOf(SourceRejectedError);
    expect(err.status).toBe(502);
  });

  it("[ai] a public chain is followed and every hop is resolved once", async () => {
    const resolve = byHost({});
    const network = vi.fn()
      .mockResolvedValueOnce(redirect("https://www.menu.example/a"))
      .mockResolvedValueOnce(redirect("/b"))
      .mockResolvedValueOnce(page("<p>Pho $12</p>"));
    const src = await fetchSource(network, "https://menu.example/", { resolve });
    expect(src.url).toBe("https://www.menu.example/b");
    expect(resolve.mock.calls.map((c) => c[0])).toEqual(["menu.example", "www.menu.example", "www.menu.example"]);
  });

  it("[ai] the import route answers 400 for a DNS-to-private menu URL and never fetches it or calls the model", async () => {
    restore = setDefaultResolver(byHost({ "intranet.example": ["10.1.2.3"] }));
    const db = testDb();
    await createRestaurant(db, { id: "r1", name: "Food", address: "Main" });
    const network = vi.fn();
    const llm = mockLlm([]);
    const res = await createApp({ ...authDeps, db, llm, blobs: memoryBlobs(), fetch: network }).request("/restaurants/r1/menu", {
      method: "POST",
      headers: asAdmin({ "content-type": "application/json" }),
      body: JSON.stringify({ url: "https://intranet.example/menu" }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/public website/);
    expect(network).not.toHaveBeenCalled();
    expect(llm.calls).toHaveLength(0);
  });

  it("[ai] a rendered page whose browser landed on a private host is discarded for the downloaded one", async () => {
    restore = setDefaultResolver(byHost({ "internal.example": ["192.168.1.20"] }));
    const render = vi.fn(async () => ({ html: "<p>$1 $2 $3 $4 $5 $6 secret</p>", finalUrl: "https://internal.example/" }));
    const fetcher = renderingFetch(vi.fn().mockResolvedValue(page("<p>Pho</p>")), render);
    const src = await fetchSource(fetcher, "https://menu.example/");
    expect(render).toHaveBeenCalled();
    expect(new TextDecoder().decode(src.bytes)).toBe("<p>Pho</p>");
    expect(src.url).toBe("https://menu.example/");
  });
});

describe("RT-07 DNS-over-HTTPS resolver", () => {
  it("[ai] asks for A and AAAA records and returns only address answers", async () => {
    const doh = vi.fn(async (url: string | URL | Request) => {
      const type = new URL(String(url)).searchParams.get("type");
      const Answer = type === "A"
        ? [{ type: 5, data: "cdn.example." }, { type: 1, data: "93.184.215.14" }]
        : [{ type: 28, data: "2606:2800:21f:cb07:6820:80da:af6b:8b2c" }];
      return Response.json({ Status: 0, Answer });
    });
    expect(await dohResolver(doh as typeof fetch)("menu.example")).toEqual(["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"]);
    expect(doh).toHaveBeenCalledTimes(2);
    expect(String(doh.mock.calls[0][0])).toContain("name=menu.example");
  });

  it("[ai] an NXDOMAIN (no Answer) resolves to nothing and a DoH HTTP error throws, so both are refused", async () => {
    const empty = dohResolver((async () => Response.json({ Status: 3 })) as typeof fetch);
    await expect(assertPublicHost("nope.example", empty)).rejects.toThrow(/could not be resolved/);
    const broken = dohResolver((async () => new Response("", { status: 500 })) as typeof fetch);
    await expect(broken("menu.example")).rejects.toThrow(/HTTP 500/);
    await expect(assertPublicHost("menu.example", broken)).rejects.toThrow(/could not be resolved/);
  });
});

describe("RT-07 disguised IP literals", () => {
  it.each(["http://2130706433/", "http://0x7f000001/", "http://017700000001/", "http://0x7f.1/", "http://127.1/", "http://0177.0.0.1/", "http://0251.0376.0251.0376/", "http://169.254.169.254./", "http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://①②⑦.0.0.1/"])(
    "[ai] decimal, octal, hex, short, trailing-dot, IPv4-mapped and full-width host %s is refused before DNS or network",
    async (url) => {
      const network = vi.fn();
      const resolve = vi.fn(async () => [PUBLIC_TEST_IP]);
      await expect(fetchSource(network, url, { resolve })).rejects.toThrow(SourceRejectedError);
      await expect(fetchSource(vi.fn().mockResolvedValueOnce(redirect(encodeURI(url))), "https://menu.example/", { resolve })).rejects.toThrow(SourceRejectedError);
      expect(network).not.toHaveBeenCalled();
    },
  );
});
