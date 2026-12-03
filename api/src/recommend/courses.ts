// What kind of dish a menu item is, so picks are real meals: a diner asking "what should I order?" wants a main,
// not Garlic Naan and a Vegetable Samosa (live case: Kanak, 2026-12-03). The menu section decides when it says
// something; a generic section ("Featured Items", "Our Menu") falls back to the dish name.
import type { MenuDish } from "./types";

export type Course = "main" | "starter" | "extra";

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

// Starters: worth ordering, but only a meal when the menu has too few mains. Checked before extras, so a section
// like "Wings, Appetizers & Sides" counts as starters. Dim sum stays a meal (a dumpling house's whole menu is dim sum).
const STARTER_SECTION = /\b(appetizers?|appetisers?|starters?|small plates?|shared plates?|to share|sharing|tapas|antipast[oi]|antojitos|entradas|snacks?|hors d'?oeuvres|bar bites)\b/;
// Soup and salad sections hold starters, except dishes built on a protein ("Grilled Salmon Salad", "Chicken Pho").
const SOUP_SALAD_SECTION = /^(soups?|salads?|soups? (&|and) salads?|salads? (&|and) soups?|insalate|greens|raw)$/;

// Not a meal: sides and extras, breads, drinks, desserts, kids' plates and catering or party menus.
const EXTRA_WORDS = [
  "sides?", "side (orders?|dishes)", "extras?", "add[- ]?ons?", "toppings", "sauces?", "condiments", "dressings", "spreads",
  "(?<!flat ?)breads?", "naan", "roti",
  "beverages?", "drinks?", "sodas?", "juices?", "coffees?", "teas?", "smoothies", "(milk)?shakes", "lassis?",
  "cocktails?", "mocktails?", "margaritas?", "beers?", "ciders?", "draft", "bottles?", "cans", "wines?", "vino",
  "sparkling", "tequilas?", "mezcal", "whisk(e)?ys?", "bourbons?", "gin", "vodkas?", "rum", "liquors?",
  "liqueurs?", "spirits", "sake", "cabernet", "burgundy", "bordeaux", "champagne", "zero proof", "non[- ]?alcoholic", "bevs?",
  "desserts?", "sweets", "cookies", "cakes?", "ice cream", "gelato", "pastr(y|ies)", "bakery",
  "kids?", "kid'?s", "children'?s", "junior", "little ones",
  "catering", "party", "reception", "wedding",
];
// Every word matches whole ("Lunch Classics" is not "lassi"); wine colours only as a whole section, so "Red Curry" stays.
const EXTRA_SECTION = new RegExp(
  `\\b(${EXTRA_WORDS.join("|")})\\b|^(reds?|whites?|rose|sparkling)( wines?| by the (glass|bottle))?$|\\b(red|white) (wines?|bottles?|by the)\\b`,
);

// Dish names that are a side, bread, drink or dessert wherever they are listed. Each is the whole dish, so
// "Chicken with Garlic Sauce", "Beer-Battered Fish" and "Crab Cakes" stay mains.
const PROTEIN = /\b(chicken|lamb|beef|steak|pork|fish|shrimp|salmon|tuna|tofu|paneer|duck|turkey|crab|lobster|scallops?|brisket|burger|curry|pizza|wrap|roll|sandwich|platter|basket|combo|plate|bowl|pho|ramen|udon|noodles?)\b/;
const BREAD = /\b(naan|roti|chapati|paratha|kulcha|bhatura|papad(um)?|garlic bread|breadsticks?|dinner rolls?|pita bread|tortillas?)\b/;
const PLAIN_SIDE = /\b((steamed|white|brown|basmati|plain|jasmine|extra|ex small|small|side) rice|fries|tots|hash browns|coleslaw|cole slaw|side salad|mashed potatoes|baked potato)\b/;
const DRINK = /\b(soda|coke|diet coke|sprite|lemonade|iced tea|sweet tea|latte|cappuccino|espresso|lassi|bottled water|smoothie|milkshake|shake)\b/;
const DESSERT = /\b(cookies?|brownies?|cheesecake|tiramisu|flan|churros|baklava|pudding|kulfi|gulab jamun|kheer|ice cream|gelato|sundae|cannoli|(chocolate|carrot|lava|layer|mango|birthday|tres leches|pound|cup) ?cakes?)\b/;
const CONDIMENT = /\b(sauce|dressing|chutney|raita|achar|salsa|gravy|dip)\b(\s*\(?\d+\s*oz\)?)?$/;
const KIDS = /^(kids?|kid'?s|children'?s|jr\.?|junior)\b/;

function extraByName(name: string): boolean {
  if (KIDS.test(name) || DRINK.test(name) || DESSERT.test(name)) return true;
  if (PROTEIN.test(name)) return false;
  return BREAD.test(name) || PLAIN_SIDE.test(name) || (CONDIMENT.test(name) && !/\b(with|in|over|on)\b/.test(name));
}

// Dish names that are a starter wherever they are listed.
const STARTER_NAME = /\b(samosas?|pakoras?|bhaji(a)?|spring rolls?|egg rolls?|crab rangoon|edamame|calamari|bruschetta|mozzarella sticks|nachos|queso dip|cheese dip|chips (and|&) (salsa|queso|guac\w*)|guacamole|hummus|soup of the day|house salad)\b/;

export function courseOf(dish: Pick<MenuDish, "name" | "section">): Course {
  const section = plain(dish.section ?? "");
  const name = plain(dish.name);
  // "The Healthier Side" (First Watch) is lighter mains, not sides.
  if (/\b(healthier|healthy|lighter)\b/.test(section)) return "main";
  if (STARTER_SECTION.test(section)) return "starter";
  if (SOUP_SALAD_SECTION.test(section)) return PROTEIN.test(name) ? "main" : "starter";
  if (EXTRA_SECTION.test(section)) return "extra";
  if (extraByName(name)) return "extra";
  if (STARTER_NAME.test(name)) return "starter";
  return "main";
}

/**
 * The dishes picks are drawn from: mains when at least `want` fit, else mains and starters, else everything that fits
 * (a tapas bar or a bakery has no mains). `widened` says the pool reached past mains, so the diner can be told.
 */
export function mealPool<T extends Pick<MenuDish, "name" | "section">>(dishes: T[], want: number): { pool: T[]; widened: boolean } {
  const mains = dishes.filter((d) => courseOf(d) === "main");
  if (mains.length >= want) return { pool: mains, widened: false };
  const meals = dishes.filter((d) => courseOf(d) !== "extra");
  if (meals.length >= want) return { pool: meals, widened: mains.length < meals.length };
  return { pool: dishes, widened: mains.length < dishes.length };
}
