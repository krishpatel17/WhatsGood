import { describe, expect, it } from "vitest";
import { mergeSnapshots } from "../scripts/lib/deep-render";

// scripts/lib/deep-render.ts joins the text of each menu tab it clicks. A tab that shows the same
// dishes again must not double them, or the layout count check would see twice the items.
describe("bulk import: merging menu tab snapshots", () => {
  it("keeps the first snapshot whole and only new dishes (with their price lines) from later tabs", () => {
    const lunch = "Lunch\nPad Thai\n$12\nGreen Curry\n$13";
    const dinner = "Dinner\nPad Thai\n$12\nDuck Curry\n$22";
    expect(mergeSnapshots([lunch, dinner])).toEqual(["Lunch", "Pad Thai", "$12", "Green Curry", "$13", "Dinner", "Duck Curry", "$22"]);
  });

  it("keeps repeated lines inside one snapshot, and drops blank lines", () => {
    expect(mergeSnapshots(["Taco\n$4\n\nTaco\n$4"])).toEqual(["Taco", "$4", "Taco", "$4"]);
  });
});
