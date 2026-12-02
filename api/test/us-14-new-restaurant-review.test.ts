import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createRestaurant } from "../src/restaurants/repo";
import { asAdmin, asProfile, authDeps } from "./helpers/auth";
import { fakeFetch, memoryBlobs } from "./helpers/blobs";
import { testDb } from "./helpers/db";
import { mockLlm } from "./helpers/llm";
import { easyMenu } from "./fixtures/menus";

const html = readFileSync(import.meta.dirname + "/fixtures/menu-easy.html", "utf8");
const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const menuOk = { is_menu: true, legible: true, ...easyMenu };
const notAMenu = { is_menu: false, legible: true, dishes: [] };

describe("New restaurants: created only with a working menu, listed only after review", () => {
  let db: ReturnType<typeof testDb>;
  beforeEach(async () => {
    db = testDb();
    await createRestaurant(db, { id: "seeded", name: "Seeded Bistro", address: "2 Main St" });
  });
  const app = (llm: ReturnType<typeof mockLlm>, pages = fakeFetch({})) => createApp({ ...authDeps, db, blobs: memoryBlobs(), llm, fetch: pages });
  const scanForm = (name: string) => {
    const form = new FormData();
    form.append("name", name);
    form.append("photo", new File([photo], "menu.jpg", { type: "image/jpeg" }));
    return form;
  };
  const count = (table: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const listed = async (a: ReturnType<typeof app>) => ((await (await a.request("/restaurants")).json()) as { results: { name: string }[] }).results.map((r) => r.name);

  it("[ai] NEW-01 a scan that reads creates the restaurant, unlisted, and its diner can open it by id", async () => {
    const a = app(mockLlm([menuOk]));
    const res = await a.request("/restaurants/scan", { method: "POST", headers: await asProfile("diner-1"), body: scanForm("Corner Noodle") });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; status: string; dishCount: number; listed: boolean; created: boolean };
    expect(body).toMatchObject({ status: "active", dishCount: 5, listed: false, created: true });
    expect(await listed(a)).toEqual(["Seeded Bistro"]);
    expect(((await (await a.request("/restaurants?q=corner")).json()) as { results: unknown[] }).results).toHaveLength(0);
    const own = (await (await a.request(`/restaurants/${body.id}`)).json()) as { name: string; has_menu: boolean };
    expect(own).toMatchObject({ name: "Corner Noodle", has_menu: true });
  });

  it("[ai] NEW-02 a scan that fails (not a menu) leaves nothing behind", async () => {
    const res = await app(mockLlm([notAMenu])).request("/restaurants/scan", { method: "POST", headers: await asProfile("diner-1"), body: scanForm("Ghost Cafe") });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ status: "retake", created: false });
    for (const t of ["menus", "dishes", "unlisted_restaurants"]) expect(count(t)).toBe(0);
    expect(count("restaurants")).toBe(1);
  });

  it("[ai] NEW-03 a link whose menu is held, or a model error, also leaves nothing behind", async () => {
    const pages = fakeFetch({ "https://t.example/eat": { body: "<html><body><h1>Food</h1></body></html>", contentType: "text/html" } });
    const held = await app(mockLlm([{ dishes: [] }]), pages).request("/restaurants/import", {
      method: "POST",
      headers: await asProfile("diner-1", { "content-type": "application/json" }),
      body: JSON.stringify({ name: "Empty Page Diner", url: "https://t.example/eat" }),
    });
    expect(held.status).toBe(422);
    expect(await held.json()).toMatchObject({ status: "needs_review", created: false });

    const broken = { model: "x", async json() { throw new Error("model down"); } };
    const crashed = await createApp({ ...authDeps, db, blobs: memoryBlobs(), llm: broken, fetch: fakeFetch({}) }).request("/restaurants/scan", {
      method: "POST",
      headers: await asProfile("diner-1"),
      body: scanForm("Crash Grill"),
    });
    expect(crashed.status).toBe(500);
    expect(count("restaurants")).toBe(1);
    for (const t of ["menus", "dishes", "menu_import_attempts", "unlisted_restaurants"]) expect(count(t)).toBe(0);
  });

  it("[ai] NEW-04 a link that reads creates an unlisted restaurant; bad input creates nothing", async () => {
    const pages = fakeFetch({ "https://t.example/menu": { body: html, contentType: "text/html" } });
    const a = app(mockLlm([easyMenu]), pages);
    const post = async (body: object) =>
      a.request("/restaurants/import", { method: "POST", headers: await asProfile("diner-1", { "content-type": "application/json" }), body: JSON.stringify(body) });
    expect((await post({ url: "https://t.example/menu" })).status).toBe(400);
    expect((await post({ name: "No Link" })).status).toBe(400);
    const ok = await post({ name: "Link Kitchen", url: "https://t.example/menu" });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ status: "active", listed: false });
    expect(await listed(a)).toEqual(["Seeded Bistro"]);
    expect(count("restaurants")).toBe(2);
  });

  it("[ai] NEW-05 admins review the queue: approve lists it, reject deletes it, and only admins may", async () => {
    const a = app(mockLlm([menuOk, menuOk]));
    const add = async (name: string) =>
      ((await (await a.request("/restaurants/scan", { method: "POST", headers: await asProfile("diner-1"), body: scanForm(name) })).json()) as { id: string }).id;
    const keep = await add("Keep Me Cafe");
    const drop = await add("Spam Shack");

    expect((await a.request("/admin/restaurants/pending", { headers: await asProfile("diner-1") })).status).toBeGreaterThanOrEqual(401);
    const queue = (await (await a.request("/admin/restaurants/pending", { headers: asAdmin() })).json()) as { pending: { id: string; name: string; dish_count: number; created_by: string; source_type: string }[] };
    expect(queue.pending.map((p) => p.name)).toEqual(["Keep Me Cafe", "Spam Shack"]);
    expect(queue.pending[0]).toMatchObject({ dish_count: 5, created_by: "diner-1", source_type: "photo" });

    expect((await a.request(`/admin/restaurants/${keep}/approve`, { method: "POST", headers: await asProfile("diner-1") })).status).toBeGreaterThanOrEqual(401);
    expect((await a.request(`/admin/restaurants/${keep}/approve`, { method: "POST", headers: asAdmin() })).status).toBe(200);
    expect((await a.request(`/admin/restaurants/${keep}/approve`, { method: "POST", headers: asAdmin() })).status).toBe(404);
    expect(await listed(a)).toEqual(["Seeded Bistro", "Keep Me Cafe"]);

    expect((await a.request(`/admin/restaurants/${drop}`, { method: "DELETE", headers: asAdmin() })).status).toBe(200);
    expect((await a.request(`/restaurants/${drop}`)).status).toBe(404);
    // Listed restaurants (seeded or approved) can't be deleted from the review queue.
    expect((await a.request("/admin/restaurants/seeded", { method: "DELETE", headers: asAdmin() })).status).toBe(404);
    expect((await a.request(`/admin/restaurants/${keep}`, { method: "DELETE", headers: asAdmin() })).status).toBe(404);
    expect(count("restaurants")).toBe(2);
  });

  it("[ai] NEW-06 the plain create route also keeps a diner's restaurant unlisted, but not an admin's", async () => {
    const a = app(mockLlm([]));
    const create = async (headers: Record<string, string>, name: string) =>
      (await a.request("/restaurants", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ name, address: "1 St" }) })).json() as Promise<{ listed: boolean }>;
    expect(await create(await asProfile("diner-1"), "Diner Add")).toMatchObject({ listed: false });
    expect(await create(asAdmin(), "Admin Add")).toMatchObject({ listed: true });
    expect(await listed(a)).toEqual(["Seeded Bistro", "Admin Add"]);
  });
});
