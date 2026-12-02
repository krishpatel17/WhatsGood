"use client";
import { useEffect, useState } from "react";
import { Dice } from "./Dice";

/** After this many seconds the elapsed time is shown, so a slow answer never looks frozen. */
export const SHOW_TIME_AFTER = 3;
/** After this many seconds the card says a long wait is expected for big menus. */
export const LONG_WAIT_AFTER = 20;

/**
 * Shown while the AI is still choosing picks: a spinner, what is really happening, elapsed time and a moving bar.
 * The detail line describes the checks the server actually runs; it never implies a dish is allergy-safe.
 * `rolling`: a reroll is in flight, so the dice tumble in place of the spinner.
 */
export function PicksProgress({ meanwhile, rolling = false }: { meanwhile?: string; rolling?: boolean }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => setSecs(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="ai-progress" aria-busy="true" data-testid="ai-progress">
      <div className="ai-progress-row">
        {rolling ? <Dice className="dice dice-rolling" /> : <span className="spinner" aria-hidden="true" />}
        <div className="ai-progress-copy">
          <p className="ai-progress-title" role="status">
            {rolling ? "Rolling 3 different picks for you…" : "Finding the best picks for you…"}
          </p>
          <p className="ai-progress-step">
            Checking each pick against the menu, its reviews and your profile
            {secs >= SHOW_TIME_AFTER && <span className="ai-progress-time"> · {secs}s</span>}
          </p>
          {secs >= LONG_WAIT_AFTER && (
            <p className="ai-progress-step">Still working. Bigger menus can take up to a minute.</p>
          )}
        </div>
      </div>
      <div className="ai-progress-bar" aria-hidden="true">
        <span />
      </div>
      {meanwhile && <p className="ai-progress-meanwhile">{meanwhile}</p>}
    </div>
  );
}
