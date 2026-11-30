// @vitest-environment jsdom
// Red-team finding 1: the browser keeps the profile key the API issued and sends it on every call;
// profile IDs never go into URLs.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileForm } from "../components/ProfileForm";
import { api, API_URL, profileStore } from "../lib/api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });
const headersOf = (call: unknown[]) => new Headers((call[1] as RequestInit | undefined)?.headers);

// Runs first: this module has not stored a key yet.
it("[ai] RT01-W1 without a stored key there is no profile and no key header", async () => {
  localStorage.setItem("wg.profileId", "legacy-id");
  expect(profileStore.get()).toBeNull();
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ results: [] }));
  await api.search("x");
  expect(headersOf(spy.mock.calls[0]).has("authorization")).toBe(false);
});

it("[ai] RT01-W2 saving a new profile stores its key, and later calls send it", async () => {
  vi.spyOn(api, "createProfile").mockResolvedValue({ id: "p1", token: "p1.sig" });
  render(<ProfileForm />);
  fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
  await screen.findByRole("status");
  expect(localStorage.getItem("wg.profileToken")).toBe("p1.sig");
  expect(profileStore.get()).toBe("p1");

  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
  await api.getProfile("p1");
  await api.fallback("r1");
  await api.dismiss("rec1");
  await api.scan("r1", new Blob(["jpeg"], { type: "image/jpeg" }));
  for (const call of spy.mock.calls) expect(headersOf(call).get("authorization")).toBe("Bearer p1.sig");
  // The quick list no longer puts the profile ID in its URL.
  expect(spy.mock.calls[1][0]).toBe(`${API_URL}/restaurants/r1/fallback`);
  for (const call of spy.mock.calls) expect(String(call[0])).not.toContain("profileId");
  // A photo upload keeps the browser's multipart content type.
  expect(headersOf(spy.mock.calls[3]).has("content-type")).toBe(false);
});

it("[ai] RT01-W3 when browser storage is blocked, the key is still used for this session", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  expect(profileStore.set("p2", "p2.sig")).toBe(false);
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
  await api.updateProfile("p2", { budget: 10 });
  expect(headersOf(spy.mock.calls[0]).get("authorization")).toBe("Bearer p2.sig");
});
