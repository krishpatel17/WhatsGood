// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PickCard } from "../components/PickCard";
import type { Pick } from "../lib/api";

const pick: Pick = {
  dishId: "d1",
  name: "Dan Dan Noodles",
  price: 14,
  reason: "The most-praised dish here, and you like spicy food.",
  quotes: ["Best dan dan noodles in town"],
  mentionCount: 41,
  flags: [],
  labels: [],
};

describe("US-14 Results screen: pick card", () => {
  afterEach(cleanup);

  it("[ai] US14-P01 component: card renders every field", () => {
    render(<PickCard pick={pick} rank={1} />);
    expect(screen.getByRole("heading", { name: "Dan Dan Noodles" })).toBeTruthy();
    expect(screen.getByText("$14.00")).toBeTruthy();
    expect(screen.getByText(pick.reason!)).toBeTruthy();
    expect(screen.getByText(/Best dan dan noodles in town/)).toBeTruthy();
    expect(screen.getByText("41 reviewers mention it")).toBeTruthy();
    expect(screen.queryByTestId("flag")).toBeNull();
  });

  it("[ai] US14-P02 component: each flag and label variant renders its own warning", () => {
    render(<PickCard pick={{ ...pick, price: null, mentionCount: 1, flags: ["ask_server", "price_unknown"], labels: ["few_reviews"] }} rank={2} />);
    const flags = screen.getAllByTestId("flag").map((f) => f.textContent);
    expect(flags).toEqual(["Ask your server about ingredients", "Price not listed. Check before ordering", "Based on few reviews"]);
    expect(screen.getByText("1 reviewer mentions it")).toBeTruthy();
    expect(screen.getByText("Price not listed")).toBeTruthy();
  });

  it("[ai] US14-P03 component: menu-only and fallback picks show no invented text", () => {
    render(<PickCard pick={{ ...pick, reason: null, quotes: [], mentionCount: 0, labels: ["menu_only"] }} rank={1} />);
    expect(screen.getAllByTestId("flag").map((f) => f.textContent)).toEqual(["Based on the menu only"]);
    expect(screen.queryByRole("blockquote")).toBeNull();
    expect(screen.queryByText(/reviewer/)).toBeNull();
  });

  it("[ai] shows the profile-fit reason without a quote and flags negative reviews", () => {
    render(<PickCard pick={{ ...pick, reason: "The chili oil matches your taste for heat.", quotes: [], labels: ["negative_reviews"] }} rank={1} />);
    expect(screen.getByText("The chili oil matches your taste for heat.")).toBeTruthy();
    expect(screen.getByText("Review sentiment is negative")).toBeTruthy();
    expect(screen.queryByRole("blockquote")).toBeNull();
  });

  it("[manual] US14-P04 static card copy and ingredient warning add no safety claim for this benign fixture", () => {
    // Human-specified scope clarification: model/review text is validated upstream, not sanitized by this component.
    const { container } = render(<PickCard pick={{ ...pick, flags: ["ask_server"] }} rank={1} />);
    expect(container.textContent).not.toMatch(/\bsafe\b|allergen-free/i);
  });
});
