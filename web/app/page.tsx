"use client";
import { useEffect, useState } from "react";
import {
  api,
  profileStore,
  type Restaurant,
  type StoredRecommendation,
} from "../lib/api";
import { FoodArt, restaurantArt, tileClass } from "../components/FoodArt";
const LIST_KEY = "wg.restaurantList";

/** The restaurant list saved by the last visit, or null. Storage can be missing or blocked, so every access is guarded. */
function readCachedList(): Restaurant[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LIST_KEY) ?? "null") as { results?: unknown } | null;
    return Array.isArray(saved?.results) && saved.results.length ? (saved.results as Restaurant[]) : null;
  } catch {
    return null;
  }
}

function writeCachedList(results: Restaurant[]) {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify({ results, savedAt: Date.now() }));
  } catch {
    // A full or blocked storage only means the next visit waits for the API.
  }
}

export default function Home() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Restaurant[] | null>(null);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState<StoredRecommendation | null>(null);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const refresh = () => {
      const id = profileStore.get();
      setProfileId(id);
      if (id)
        api
          .pendingRating(id)
          .then((r) => setPending(r.recommendation))
          .catch(() => {});
    };
    refresh();
    window.addEventListener("wg:profile", refresh);
    return () => window.removeEventListener("wg:profile", refresh);
  }, []);
  useEffect(() => {
    let live = true;
    // The full list from the last visit shows at once while a fresh copy loads; searches always wait for the API.
    const cached = q.trim() ? null : readCachedList();
    setResults(cached);
    setError(false);
    const t = setTimeout(
      () =>
        api
          .search(q.trim())
          .then((r) => {
            if (!live) return;
            setResults(r.results);
            if (!q.trim()) writeCachedList(r.results);
          })
          .catch(() => {
            // A saved list already on screen stays; the error only shows when there is nothing to show.
            if (live && !cached) setError(true);
          }),
      q ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, retry]);
  return (
    <>
      {pending && (
        <div className="banner" role="status">
          <span>How was your last meal?</span>
          <span>
            <a className="button" href={`/rate/?rec=${pending.id}`}>
              Rate it
            </a>{" "}
            <button
              className="button secondary"
              onClick={() =>
                api.dismiss(pending.id).then((r) => {
                  if (r.ok) setPending(null);
                })
              }
            >
              Not now
            </button>
          </span>
        </div>
      )}
      <section className="hero">
        <div className="hero-copy">
        <div className="hero-search">
          <h1>What should I order?</h1>
          <p className="sub">A menu full of choices. Three picks that fit you.</p>
          <div className="search-field">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 5 5" />
            </svg>
            <input
              type="search"
              aria-label="Restaurant name"
              placeholder="Find the restaurant you’re sitting in"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        </div>
        <aside className="scan-entry">
          <h2>Menu in hand?</h2>
          <p>Start with a photo, web page or PDF link.</p>
          <a href="/scan/" className="button">
            Scan the menu <span aria-hidden="true">→</span>
          </a>
        </aside>
        </div>
        <div className="hero-table" aria-hidden="true">
          <span className="table-dish dish-pizza"><FoodArt kind="pizza" /></span>
          <span className="table-dish dish-noodles"><FoodArt kind="noodles" /></span>
          <span className="table-dish dish-kabob"><FoodArt kind="kabob" /></span>
          <span className="table-dish dish-drink"><FoodArt kind="drink" /></span>
        </div>
      </section>
      {!profileId && (
        <p className="profile-prompt">
          <span>
            <a href="/setup/">Set up your profile</a> so picks fit your
            allergies, diet and budget.
          </span>
        </p>
      )}
      <section className="restaurant-section">
        <div className="section-heading">
          <h2>Pick a Restaurant</h2>
          <span className="section-note">
            {q ? "Search results" : "Saved menus"}
          </span>
        </div>
        {error ? (
          <div className="empty-state" role="alert">
            <p>
              Couldn’t load restaurants. Check your connection and try again.
            </p>
            <button
              className="button secondary"
              onClick={() => setRetry((n) => n + 1)}
            >
              Try again
            </button>
          </div>
        ) : results === null ? (
          <div
            className="restaurant-list"
            aria-busy="true"
            aria-label="Loading restaurants"
          >
            {[1, 2, 3].map((n) => (
              <div className="restaurant-skeleton" key={n} aria-hidden="true">
                <div className="skeleton tile-skeleton" />
                <div className="skeleton medium" />
                <div className="skeleton short" />
              </div>
            ))}
          </div>
        ) : (
          <ul className="list restaurant-list">
            {results.map((r) => (
              <li key={r.id}>
                <a
                  className="restaurant-card"
                  href={r.has_menu ? `/results/?r=${r.id}` : `/scan/?r=${r.id}`}
                >
                  <div className={`restaurant-identity ${tileClass(r.name)}`}>
                    <FoodArt kind={restaurantArt(r.name)} initial={r.name.trim().slice(0, 1)} />
                  </div>
                  <div className="restaurant-details">
                    <div className="restaurant-card-title">
                      <h3>{r.name}</h3>
                    </div>
                    <small>{r.address}</small>
                    <div className="restaurant-meta">
                      <span className={r.has_menu ? "evidence" : "status-pill"}>
                        {r.has_menu ? "✦ Menu loaded" : "No menu loaded"}
                      </span>
                      <span>
                        {r.has_reviews ? "Reviews available" : "No reviews yet"}
                      </span>
                    </div>
                  </div>
                </a>
              </li>
            ))}
            {results.length === 0 && (
              <li className="empty-state">
                <h3>{q ? "Not on the list yet?" : "Start with your menu"}</h3>
                <p className="notice">
                  {q
                    ? "Try another restaurant name, or add the menu in front of you."
                    : "Add a menu photo or link to get started."}
                </p>
                <a className="button" href="/scan/">
                  Scan the menu
                </a>
              </li>
            )}
          </ul>
        )}
      </section>
      <footer className="menu-prompt">
        <div>
          <h3>Your menu. Your preferences.</h3>
          <p className="notice">
            Can’t find your restaurant? Add a photo, web page or PDF link.
          </p>
        </div>
        <a href="/scan/" className="text-link">
          Add a menu
        </a>
      </footer>
    </>
  );
}
