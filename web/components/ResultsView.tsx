"use client";
import { useEffect, useState } from "react";
import { api, type Picks, type Profile } from "../lib/api";
import { PickCard } from "./PickCard";
export function ResultsView({
  restaurantId,
  profileId,
  profile,
}: {
  restaurantId: string;
  profileId: string;
  profile?: Profile | null;
}) {
  const [picks, setPicks] = useState<Picks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(true);
  const [retry, setRetry] = useState(0);
  // Reroll: every dish shown so far this visit, so the next round picks different ones.
  const [seen, setSeen] = useState<string[]>([]);
  const seenKey = seen.join(",");
  useEffect(() => {
    let live = true;
    let finished = false;
    setPicks(null);
    setError(null);
    setGenerating(true);
    (seen.length ? api.fallback(restaurantId, seen) : api.fallback(restaurantId))
      .then((fb) => {
        if (live) setPicks((cur) => cur ?? fb);
      })
      .catch(() => {})
      .finally(() => {
        if (live && finished) setGenerating(false);
      });
    (seen.length ? api.recommend(restaurantId, profileId, seen) : api.recommend(restaurantId, profileId))
      .then((rec) => {
        if (live) setPicks(rec);
      })
      .catch((e: Error) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        finished = true;
        if (live) setGenerating(false);
      });
    return () => {
      live = false;
    };
    // seenKey stands in for seen, so a new array with the same IDs doesn't refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restaurantId, profileId, retry, seenKey]);
  const reroll = () => {
    if (!picks) return;
    const shown = picks.picks.slice(0, 3).map((p) => p.dishId);
    setSeen((cur) => [...cur, ...shown.filter((id) => !cur.includes(id))]);
  };
  const startOver = () => setSeen([]);
  if (error && !picks)
    return (
      <div className="empty-state" role="alert">
        <h2>Couldn’t get your picks</h2>
        <p className="notice">Couldn't get picks: {error}</p>
        <button className="button" onClick={() => setRetry((n) => n + 1)}>
          Try again
        </button>
        <a className="button secondary" href="/scan/">
          Scan Menu
        </a>
      </div>
    );
  if (!picks)
    return (
      <section aria-busy="true" aria-label="Loading recommendations">
        <p className="notice" role="status">
          Finding the best picks for you…
        </p>
        {[1, 2, 3].map((n) => (
          <div className="card skeleton-card" key={n} aria-hidden="true">
            <div className="skeleton short" />
            <div className="skeleton medium" />
            <div className="skeleton" />
            <div className="skeleton quote-skeleton" />
          </div>
        ))}
      </section>
    );
  const reviewBacked = picks.picks.some((p) => p.mentionCount > 0);
  return (
    <section data-testid="results" data-mode={picks.mode}>
      <div className="section-heading">
        <h2>
          {picks.mode === "fallback"
            ? "Verified Menu Ranking"
            : seen.length > 0
              ? "More Picks for You"
              : "Top 3 Picks for You"}
        </h2>
        <span className="section-note">
          {picks.picks.length} {picks.picks.length === 1 ? "dish" : "dishes"}
        </span>
      </div>
      {picks.mode === "fallback" && generating && (
        <p className="notice" aria-busy="true" role="status">
          {reviewBacked
            ? "Finding the best picks for you… Here are the top-rated dishes meanwhile."
            : "Finding the best picks for you… Here are some menu matches meanwhile."}
        </p>
      )}
      {picks.mode === "fallback" && !generating && (
        <p className="notice">
          {reviewBacked
            ? "Your menu matches, ranked by review sentiment."
            : "Your menu matches, listed alphabetically."}
        </p>
      )}
      {picks.explanation && <p className="explain">{picks.explanation}</p>}
      {picks.picks.length === 0 && seen.length === 0 && (
        <div className="empty-state">
          <p className="notice">No picks to show.</p>
          <p>Try another restaurant or adjust your profile preferences.</p>
          <a className="button secondary" href="/setup/">
            Edit profile
          </a>
        </div>
      )}
      {picks.picks.slice(0, 3).map((p, i) => (
        <PickCard
          key={p.dishId}
          pick={p}
          rank={i + 1}
          isFallback={picks.mode !== "llm"}
          profile={profile}
        />
      ))}
      {picks.picks.length > 0 && (
        <p className="art-note">Illustrations set the mood. They aren’t photos of the dish.</p>
      )}
      {!generating && (picks.picks.length > 0 || seen.length > 0) && (
        <div className="reroll-actions">
          {picks.picks.length > 0 && (
            <button type="button" className="button" onClick={reroll}>
              Show me 3 different picks
            </button>
          )}
          {seen.length > 0 && (
            <button type="button" className="button secondary" onClick={startOver}>
              Start over
            </button>
          )}
        </div>
      )}
      {picks.recommendationId && picks.picks.length > 0 && (
        <a
          className="button secondary"
          href={`/rate/?rec=${picks.recommendationId}`}
        >
          Rate this meal later
        </a>
      )}
    </section>
  );
}
