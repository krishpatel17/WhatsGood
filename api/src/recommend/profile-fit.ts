import type { Profile } from "../profile/schema";
import { normalize } from "../text/match";
import type { MenuDish } from "./types";

const TASTE_CUES: Record<Profile["tastes"][number], RegExp> = {
  spicy: /\b(spicy|chili|chilli|jalapeno|habanero|sriracha|cayenne)\b/,
  mild: /\b(mild|non spicy|not spicy)\b/,
  sweet: /\b(sweet|desserts?|chocolate|honey|caramel|cake|pancakes?)\b/,
  savory: /\b(savory|umami|roasted|smoked|miso|mushrooms?|garlic|gravy)\b/,
  light: /\b(light|fresh|salads?|grilled|steamed|broth)\b/,
  hearty: /\b(hearty|stew|braised|steak|pot pie|chili|casserole)\b/,
  adventurous: /\b(adventurous|offal|sweetbreads|tripe|bone marrow|tartare)\b/,
  comfort: /\b(comfort|mac and cheese|meatloaf|mashed potato(?:es)?|fried chicken|pot pie|grilled cheese)\b/,
};

/** Match explicit menu cues and simple positive notes when a model is unavailable. */
export function profileFit(profile: Profile): (dish: MenuDish) => number {
  const tastes = [...new Set(profile.tastes)];
  const loved = normalize(profile.notes).match(/\b(?:i (?:like|love|prefer|want)|my favou?rite is) (.+?)(?=\b(?:but|except|no|not|avoid|without|dislike|hate)\b|$)/)?.[1] ?? "";
  const noteWords = new Set(loved.match(/\b[a-z]{4,}\b/g) ?? []);

  return (dish) => {
    const text = normalize(`${dish.name} ${dish.description ?? ""} ${dish.section}`);
    const mild = TASTE_CUES.mild.test(text);
    const spicy = !mild && (TASTE_CUES.spicy.test(text) || dish.tags.some((tag) => tag.tag === "spicy"));
    const tasteMatches = tastes.reduce((score, taste) => {
      if (taste === "spicy") return score + Number(spicy);
      if (taste === "mild") return score + Number(mild) - Number(spicy);
      return score + Number(TASTE_CUES[taste].test(text));
    }, 0);
    const noted = text.split(" ").some((word) => noteWords.has(word));
    return tasteMatches + Number(noted);
  };
}
