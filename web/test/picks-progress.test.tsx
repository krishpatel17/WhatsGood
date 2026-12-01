// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LONG_WAIT_AFTER, PicksProgress, SHOW_TIME_AFTER } from "../components/PicksProgress";

describe("US-14 Results screen: progress card while AI picks generate", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });
  const wait = (s: number) => act(() => vi.advanceTimersByTime(s * 1000));

  it("[ai] component: announces progress and describes the real checks, with no allergy-safety wording", () => {
    render(<PicksProgress />);
    expect(screen.getByRole("status").textContent).toBe("Finding the best picks for you…");
    expect(screen.getByTestId("ai-progress").getAttribute("aria-busy")).toBe("true");
    const text = screen.getByTestId("ai-progress").textContent ?? "";
    expect(text).toContain("Checking each pick against the menu, its reviews and your profile");
    expect(text).not.toMatch(/allerg|safe/i);
  });

  it("[ai] component: elapsed time appears after a few seconds and a long-wait note after twenty", () => {
    render(<PicksProgress />);
    expect(screen.queryByText(/\d+s$/)).toBeNull();
    wait(SHOW_TIME_AFTER);
    expect(screen.getByText(`· ${SHOW_TIME_AFTER}s`, { exact: false })).toBeTruthy();
    expect(screen.queryByText(/Still working/)).toBeNull();
    wait(LONG_WAIT_AFTER - SHOW_TIME_AFTER);
    expect(screen.getByText(/Still working\. Bigger menus can take up to a minute\./)).toBeTruthy();
  });

  it("[ai] component: shows what the diner is looking at meanwhile, and stops its timer on unmount", () => {
    const clear = vi.spyOn(globalThis, "clearInterval");
    const { unmount } = render(<PicksProgress meanwhile="Here are the top-rated dishes meanwhile." />);
    expect(screen.getByText("Here are the top-rated dishes meanwhile.")).toBeTruthy();
    unmount();
    expect(clear).toHaveBeenCalled();
  });
});
