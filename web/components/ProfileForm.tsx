"use client";
import { useEffect, useRef, useState } from "react";
import { api, profileStore, type Profile, userMessage } from "../lib/api";
const ALLERGIES = [
  "peanut",
  "tree_nut",
  "shellfish",
  "fish",
  "egg",
  "dairy",
  "gluten",
  "soy",
  "sesame",
];
const DIETS = [
  "vegetarian",
  "vegan",
  "pescatarian",
  "no_pork",
  "no_beef",
  "halal",
  "kosher",
  "gluten_free",
  "dairy_free",
];
const TASTES = [
  "spicy",
  "mild",
  "sweet",
  "savory",
  "light",
  "hearty",
  "adventurous",
  "comfort",
];
const BUDGETS = [10, 15, 20, 30];
export const label = (s: string) => s.replace(/_/g, " ");

/** One plain line echoing the profile, worded like the results page. It never implies a dish is safe. */
export function profileSummary(p: Profile) {
  return [
    ...p.allergies.map((a) => `${label(a)} allergy`),
    ...p.diets.map(label),
    ...(p.budget != null ? [`under $${p.budget}`] : []),
    ...p.tastes.map(label),
  ].join(" · ");
}

/** Drawn check for a selected chip. Decorative: the native checkbox carries the state. */
function Check() {
  return (
    <svg
      className="chip-check"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M3.5 8.5l3 3 6-7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type Tone = "coral" | "basil" | "mustard" | "aubergine" | "cream";
type IconName = "allergy" | "diet" | "budget" | "flavor" | "note";

/**
 * Small drawn ingredient marks for each group, in the app's FoodArt style. Decorative only: they never stand for
 * safety, a medical claim or a dish attribute (no shields or check badges).
 */
function GroupIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    // A peanut in its shell.
    allergy: (
      <path d="M12 3.5c2.6 0 4.3 2 4.3 4.3 0 1.6-.8 2.4-.8 4.2s.8 2.6.8 4.2c0 2.3-1.7 4.3-4.3 4.3s-4.3-2-4.3-4.3c0-1.6.8-2.4.8-4.2s-.8-2.6-.8-4.2C7.7 5.5 9.4 3.5 12 3.5zM10.3 8h.01M13.7 8h.01M10.3 16h.01M13.7 16h.01" />
    ),
    // A leaf with its vein.
    diet: <path d="M5 19c0-8 5.5-14 15-14 0 9.5-6 15-14 15M5 19l9-9" />,
    // A price tag.
    budget: <path d="M3.5 12.2 11.8 4h7.7a1 1 0 0 1 1 1v7.7l-8.3 8.3a1.4 1.4 0 0 1-2 0l-6.7-6.7a1.4 1.4 0 0 1 0-2.1zM16.3 8.2h.01" />,
    // A chili pepper.
    flavor: <path d="M14.5 6.5c-3 .5-4.5 3.5-5.5 7S6 19 3.5 19.5c5 2.5 13-1 14.5-7.5.5-2.5-1-5-3.5-5.5zM14.5 6.5c.2-1.5 1-2.6 2.5-3" />,
    // A pencil.
    note: <path d="m4 20 1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5 4 20zM13.5 7l3 3" />,
  };
  return (
    <svg className="pf-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {paths[name]}
      </g>
    </svg>
  );
}

function Group({
  title,
  count,
  hint,
  icon,
  tone,
  children,
}: {
  title: string;
  count?: string;
  hint?: string;
  icon: IconName;
  tone: Tone;
  children: React.ReactNode;
}) {
  return (
    <fieldset className={`pf-group tone-${tone}`}>
      <legend className="pf-legend">
        <span className="pf-badge">
          <GroupIcon name={icon} />
        </span>
        <span className="pf-title">{title}</span>
        {count && <span className="pf-count">{count}</span>}
      </legend>
      <div className="pf-body">
        {hint && <p className="pf-hint">{hint}</p>}
        {children}
      </div>
    </fieldset>
  );
}

function Chips({
  title,
  hint,
  icon,
  tone,
  options,
  value,
  onChange,
}: {
  title: string;
  hint?: string;
  icon: IconName;
  tone: Tone;
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <Group
      title={title}
      hint={hint}
      icon={icon}
      tone={tone}
      count={value.length ? `${value.length} selected` : undefined}
    >
      <div className="chips">
        {options.map((o) => (
          <label key={o} className="chip">
            <input
              type="checkbox"
              checked={value.includes(o)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value, o]
                    : value.filter((x) => x !== o),
                )
              }
            />
            <Check />
            <span className="chip-text">{label(o)}</span>
          </label>
        ))}
      </div>
    </Group>
  );
}

export function ProfileForm({ onSaved }: { onSaved?: () => void }) {
  const [p, setP] = useState<Profile>({
    allergies: [],
    diets: [],
    budget: null,
    tastes: [],
    notes: "",
  });
  const [id, setId] = useState<string | null>(null);
  const [state, setState] = useState<
    "loading" | "idle" | "saving" | "saved" | "error"
  >("loading");
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const saving = useRef(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    let live = true;
    setLoadError(false);
    setState("loading");
    const existing = profileStore.get();
    if (!existing) {
      setState("idle");
      return;
    }
    setId(existing);
    api
      .getProfile(existing)
      .then(({ id: _id, ...rest }) => {
        if (live) {
          setP(rest);
          setState("idle");
        }
      })
      .catch(() => {
        if (live) {
          setLoadError(true);
          setState("error");
        }
      });
    return () => {
      live = false;
    };
  }, [loadAttempt]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving.current || state === "loading" || loadError) return;
    saving.current = true;
    setSaveError("");
    setState("saving");
    try {
      let savedId = id;
      let token: string | undefined;
      if (id) await api.updateProfile(id, p);
      else {
        const created = await api.createProfile(p);
        savedId = created.id;
        token = created.token;
        setId(created.id);
      }
      if (!profileStore.set(savedId!, token)) {
        setSaveError("Your profile reached the server, but this browser could not remember it. Allow browser storage and try again.");
        setState("error");
        return;
      }
      setState("saved");
      window.dispatchEvent(new Event("wg:profile"));
      onSaved?.();
    } catch (err) {
      setSaveError(userMessage(err, "Couldn’t save your profile. Please try again."));
      setState("error");
    } finally {
      saving.current = false;
    }
  };
  const busy = state === "loading" || state === "saving";
  const summary = profileSummary(p);
  return (
    <form onSubmit={save} className="profile-form">
      <p className="sub">
        We use this at every restaurant. Skip anything that doesn’t apply.
      </p>
      {loadError ? (
        <p role="alert">
          Couldn’t load your profile.{" "}
          <button
            type="button"
            className="button secondary"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            Try again
          </button>
        </p>
      ) : (
        <>
          <fieldset disabled={busy} className="form-fields">
            <Chips
              title="Allergies"
              icon="allergy"
              tone="coral"
              hint="We skip dishes whose listed ingredients include these. Menus can leave things out, so still tell your server."
              options={ALLERGIES}
              value={p.allergies}
              onChange={(allergies) => setP({ ...p, allergies })}
            />
            <Chips
              title="Diet"
              icon="diet"
              tone="basil"
              options={DIETS}
              value={p.diets}
              onChange={(diets) => setP({ ...p, diets })}
            />
            <Group title="Budget per dish" icon="budget" tone="mustard">
              <div className="budget-row">
                {BUDGETS.map((b) => (
                  <button
                    key={b}
                    type="button"
                    className="chip budget-preset"
                    aria-pressed={p.budget === b}
                    onClick={() =>
                      setP({ ...p, budget: p.budget === b ? null : b })
                    }
                  >
                    ${b}
                  </button>
                ))}
                <span className="money">
                  <span className="money-sign" aria-hidden="true">
                    $
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    inputMode="decimal"
                    aria-label="Budget per dish in dollars"
                    placeholder="Other"
                    value={p.budget ?? ""}
                    onChange={(e) =>
                      setP({
                        ...p,
                        budget:
                          e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                  />
                </span>
              </div>
            </Group>
            <Chips
              title="Flavors you like"
              icon="flavor"
              tone="aubergine"
              options={TASTES}
              value={p.tastes}
              onChange={(tastes) => setP({ ...p, tastes })}
            />
            <Group title="Anything else?" icon="note" tone="cream">
              <textarea
                rows={2}
                maxLength={280}
                aria-label="Other preferences"
                placeholder="e.g. I love noodles, not a fan of cilantro"
                value={p.notes}
                onChange={(e) => setP({ ...p, notes: e.target.value })}
              />
            </Group>
          </fieldset>
          <div className="form-footer">
            <p
              className={`pf-summary${summary ? "" : " empty"}`}
              data-testid="profile-draft"
            >
              {summary ||
                "Nothing set yet. Picks will go by the menu and its reviews."}
            </p>
            <button className="button block" disabled={busy}>
              {state === "saving" ? (
                <>
                  <span className="spinner" /> Saving…
                </>
              ) : id ? (
                "Save changes"
              ) : (
                "Save profile"
              )}
            </button>
            {state === "error" && (
              <p role="alert">{saveError || "Couldn’t save your profile. Please try again."}</p>
            )}
            {state === "saved" && !onSaved && (
              <p className="notice" role="status">
                Saved. <a href="/">Find your restaurant →</a>
              </p>
            )}
          </div>
        </>
      )}
    </form>
  );
}
