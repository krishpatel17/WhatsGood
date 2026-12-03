export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

export type Flag = "ask_server" | "price_unknown";
export type Label = "few_reviews" | "menu_only" | "negative_reviews" | "neutral_reviews";

export type Pick = {
  dishId: string;
  name: string;
  price: number | null;
  reason: string | null;
  quotes: string[];
  mentionCount: number;
  flags: Flag[];
  labels: Label[];
};

export type Picks = {
  mode: "llm" | "fallback" | "none";
  picks: Pick[];
  explanation: string | null;
  recommendationId?: string;
};
export type Restaurant = {
  id: string;
  name: string;
  address: string;
  has_menu: boolean;
  has_reviews: boolean;
};
export type Profile = {
  allergies: string[];
  diets: string[];
  budget: number | null;
  tastes: string[];
  notes: string;
};
export type StoredRecommendation = {
  id: string;
  restaurantId: string;
  picks: Pick[];
  rated: boolean;
};

/** The profile key header, when this browser has one. */
function auth(): Record<string, string> {
  const token = profileStore.token();
  return token ? { authorization: `Bearer ${token}` } : {};
}

/** Fetch options carrying the key, or none, so a multipart upload keeps its browser-set content type. */
const authInit = (): RequestInit => {
  const headers = auth();
  return Object.keys(headers).length ? { headers } : {};
};

/** A failed API request. `fromServer` is true when the API itself explained the failure in its JSON body. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly fromServer: boolean) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The message to show a diner for a failed request: the API's own explanation when it sent one, otherwise the
 * caller's fallback (bare status text, browser network errors and other exceptions explain nothing to a diner).
 */
export function userMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.fromServer && err.message.trim() ? err.message : fallback;
}

/**
 * `open`: a public read (the restaurant list, one restaurant). It goes out as a plain GET with no headers, which the
 * browser sends straight away; a key or a JSON content type would make it wait for a CORS preflight round trip first.
 * Other requests send the key, and a JSON content type only when they have a body.
 */
async function call<T>(path: string, init?: RequestInit, { open = false }: { open?: boolean } = {}): Promise<T> {
  const headers = open ? {} : { ...(init?.body ? { "content-type": "application/json" } : {}), ...auth(), ...init?.headers };
  const res = await fetch(API_URL + path, { ...init, ...(Object.keys(headers).length ? { headers } : {}) });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const fromServer = typeof body?.error === "string";
    throw new ApiError(fromServer ? (body!.error as string) : res.statusText, res.status, fromServer);
  }
  return res.json() as Promise<T>;
}

export const api = {
  createRestaurant: (name: string, address: string) =>
    call<{ id: string }>("/restaurants", {
      method: "POST",
      body: JSON.stringify({ name, address }),
    }),
  importMenu: (r: string, url: string) =>
    call<{ status: string; message?: string }>(`/restaurants/${r}/menu`, {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  /** Every matching restaurant in one request (pages hold up to 500); nextOffset is still followed past that. */
  search: async (q: string) => {
    type Page = { results: Restaurant[]; suggest?: string; nextOffset?: number | null };
    const first = await call<Page>(`/restaurants?q=${encodeURIComponent(q)}&limit=500`, undefined, { open: true });
    const results = [...first.results];
    let next = first.nextOffset ?? null;
    for (let pages = 1; next !== null && pages < 10; pages++) {
      const page = await call<Page>(`/restaurants?q=${encodeURIComponent(q)}&limit=500&offset=${next}`, undefined, { open: true });
      results.push(...page.results);
      next = page.nextOffset ?? null;
    }
    return { results, suggest: first.suggest };
  },
  restaurant: (id: string) => call<Restaurant>(`/restaurants/${id}`, undefined, { open: true }),
  createProfile: (p: Profile) =>
    call<{ id: string; token: string }>("/profiles", {
      method: "POST",
      body: JSON.stringify(p),
    }),
  getProfile: (id: string) => call<Profile & { id: string }>(`/profiles/${id}`),
  updateProfile: (id: string, p: Partial<Profile>) =>
    call<Profile>(`/profiles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(p),
    }),
  // The profile comes from the key header, so profile IDs never appear in URLs.
  // exclude: dish IDs already shown, so a reroll picks different dishes.
  fallback: (r: string, exclude: string[] = []) =>
    call<Picks>(
      `/restaurants/${r}/fallback${exclude.length ? `?exclude=${exclude.map(encodeURIComponent).join(",")}` : ""}`,
    ),
  recommend: (r: string, profileId: string, exclude: string[] = []) =>
    call<Picks>(`/restaurants/${r}/recommend`, {
      method: "POST",
      body: JSON.stringify(exclude.length ? { profileId, exclude } : { profileId }),
    }),
  recommendation: (id: string) =>
    call<StoredRecommendation>(`/recommendations/${id}`),
  rate: (
    id: string,
    body: { dishId: string | null; dishName?: string; rating: number },
  ) =>
    call<{ ratingId: string }>(`/recommendations/${id}/rating`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  dismiss: (id: string) =>
    fetch(`${API_URL}/recommendations/${id}/dismiss`, {
      method: "POST",
      ...authInit(),
    }),
  pendingRating: (profileId: string) =>
    call<{ recommendation: StoredRecommendation | null }>(
      `/profiles/${profileId}/pending-rating`,
    ),
  scan: (r: string, photo: Blob) => sendMenuFile(`/restaurants/${r}/scan`, photo),
  /** A new restaurant and its first menu in one request: the server keeps nothing unless the menu reads. */
  scanNew: (name: string, photo: Blob) => sendMenuFile("/restaurants/scan", photo, { name }),
  importNew: (name: string, url: string) =>
    call<{ status: string; message?: string; id: string }>("/restaurants/import", {
      method: "POST",
      body: JSON.stringify({ name, url }),
    }),
};

/** Uploads a menu photo or PDF. A retake comes back as a result; any other failure throws its message. */
function sendMenuFile(path: string, photo: Blob, fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  // A PDF keeps its type (a picked file may report none, so set it); photos arrive here as JPEG.
  const pdf = photo.type === "application/pdf" || (photo instanceof File && /\.pdf$/i.test(photo.name));
  form.append("photo", pdf ? new File([photo], "menu.pdf", { type: "application/pdf" }) : photo, pdf ? "menu.pdf" : "menu.jpg");
  return fetch(`${API_URL}${path}`, {
    method: "POST",
    ...authInit(),
    body: form,
  }).then(async (res) => {
    const body = await res.json();
    if (!res.ok && body.status !== "retake")
      throw new Error(body.error ?? "Could not read the menu. Try again.");
    return body as { status: string; message?: string; id?: string };
  });
}

const KEY = "wg.profileId";
const TOKEN_KEY = "wg.profileToken";
// Kept in memory too, so a save still works this session when browser storage is blocked.
let memoryToken: string | null = null;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The diner's profile ID and its key (the token the API issued when the profile was created) live in
 * this browser only; reads and writes never throw. A stored ID without a key can't be used, so it reads
 * as no profile and the diner is asked to set one up again.
 */
export const profileStore = {
  get(): string | null {
    const id = read(KEY);
    return id && profileStore.token() ? id : null;
  },
  token(): string | null {
    return read(TOKEN_KEY) ?? memoryToken;
  },
  set(id: string, token?: string) {
    if (token) memoryToken = token;
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(KEY, id);
      return true;
    } catch {
      return false;
    }
  },
};
