import type { IngredientTag } from "../menu/schema";
import type { MenuDish } from "../recommend/types";

// Words that state an ingredient outright. A match only ever removes a dish, so these err on the cautious side.
const STATED: [IngredientTag, RegExp][] = [
  // Pork goes by many names across cuisines; cured Italian and regional words are easy to miss (benchmark case 25).
  ["pork", /\b(pork|bacon|ham|sausages?|chorizo|carnitas|pastor|prosciutto|pepperoni|salami|pancetta|blt|lard|pigs?|gelatin|guanciale|n?duja|mortadella|sopp?ressata|capicola|capocollo|coppa|lardo|lardons?|speck|cotechino|zampone|porchetta|salumi|maiale|maialino|jamon|iberico|cerdo|lechon|chicharr?ones?|tocino|longaniza|morcilla|pernil|cochinita|char siu|cha siu|chashu|tonkatsu|tonkotsu|katsudon|bratwurst|kielbasa|andouille|tasso|scrapple)\b/i],
  ["beef", /\b(beef|\w*steaks?|brisket|rib-?eye|sirloin|ny strip|filet mignon|carne|barbacoa|reuben|res|gelatin)\b/i],
  ["lamb", /\b(lamb|mutton|gosht|goshti)\b/i],
  ["poultry", /\b(chicken|turkey|duck|pollo|murgh|goose|quail|foie gras)\b/i],
  // Mexican cuts and preparations that are always meat (birria is goat or beef, asada grilled beef, lengua tongue).
  ["meat", /\b(meat\w*|veal|ribs?|chops?|venison|carnivore|milanesa|franks?|birria|asada|lengua|tripas?|suadero|cabeza|cecina|machaca|goat|cabrito|chivo)\b/i],
  ["fish", /\b(\w*fish|salmon|trout|tuna|cod|anchov\w+|sardines?|pescado|halibut|tilapia|sashimi|seafood|from the sea)\b/i],
  ["shellfish", /\b(shrimp|prawns?|crab|lobster|oysters?|clams?|mussels?|scallops?|calamari|camaron(es)?|mariscos|seafood|from the sea)\b/i],
  ["peanut", /\b(peanuts?|nutty|satay)\b/i],
  ["tree_nut", /\b(walnuts?|almonds?|pecans?|cashews?|pistachios?|hazelnuts?|macadamias?|tree nuts?|nuts|nutty|pesto|pralines?|marzipan)\b/i],
  ["dairy", /\b(cheese\w*|cheesy|paneer|pesto|cheddar|queso|mozzarella|parm\w*|brie|ricotta|feta|milk\w*|cream\w*|(?<!peanut |almond )butter(y|ed)?|buttermilk|yogurt|ghee)\b/i],
  ["egg", /\b(eggs?|omelets?|omelettes?|huevos?|frittata|aioli|mayo\w*)\b/i],
  ["gluten", /\b(\w*bread\w*|pasta|noodles?|spaghetti|linguine|penne|pizzas?|calzones?|sandwich(es)?|wraps?|biscuits?|pitas?|waffles?|pancakes?|cakes?|cookies?|brownies?|dumplings?|buns?|croutons?|wheat|naan|tempura|seitan|couscous|barley|rye|(?<!corn |rice |almond |chickpea )flour)\b/i],
  ["soy", /\b(soy|tofu|edamame|tempeh|miso)\b/i],
  ["sesame", /\b(sesame|tahini)\b/i],
  ["alcohol", /\b(alcohol\w*|wines?|(?<!(root|ginger)[- ])beers?|(?<!ginger[- ])ales?|lagers?|stouts?|sake(?! of)|soju|mirin|rum|vodka|gin|tequila|mezcal|whiske?y|bourbon|brandy|cognac|sherry|marsala|vermouth|champagne|prosecco|liqueurs?|(?<!(shrimp|prawn|crab|lobster|fruit) )cocktails?|margaritas?|mojitos?|sangria|mimosas?)\b/i],
];

// Dishes that usually contain meat but also come in plant-based versions.
const IMPLIED: [IngredientTag, RegExp][] = [
  ["beef", /\b\w*burgers?\b/i],
  // Classic Roman pastas built on guanciale or pancetta; vegetarian versions exist.
  // Classic mapo tofu is made with ground pork; vegetarian versions exist.
  ["pork", /\b(carbonara|amatriciana|gricia|mapo)\b/i],
  // Fajitas are steak or chicken unless the name says garden or veggie (live case: los toltecos "FAJITA", 2026-12-02).
  ["meat", /\b(kabobs?|kebabs?|koft[ae]|doners?|gyros?|meatballs?|dogs?|fajitas?)\b/i],
  ["poultry", /\b(wings?|tenders?|nuggets?)\b/i],
  ["fish", /\b(sushi|nigiri)\b/i],
];

const PLANT_BASED = /\b(veggie|veg|vegetarian|vegan|plant[- ]based|beyond|impossible|no[-–\s]bull|garden|vegetables?|portobello)\b/i;

// Strip accents so "Camarón" matches like "camaron".
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");

const dishText = (dish: Pick<MenuDish, "name" | "description">) => plain([dish.name, dish.description].filter(Boolean).join(" "));

const rulesFor = (text: string) => (PLANT_BASED.test(text) ? STATED : [...STATED, ...IMPLIED]);

/**
 * Ingredients the menu's own words state, so a dish the model forgot to tag still gets filtered.
 * This never proves a dish is free of anything: a dish with no match keeps its "ask your server" flag.
 */
export function ingredientsNamed(dish: Pick<MenuDish, "name" | "description">): IngredientTag[] {
  const text = dishText(dish);
  return [...new Set(rulesFor(text).filter(([, words]) => words.test(text)).map(([tag]) => tag))];
}

/**
 * Ingredients a model's reason names, with the word that named them. Only the dish's own words can make
 * it plant-based: a reason saying "a burger beyond compare" doesn't. Naming one in any phrasing counts, so
 * "no pork" is caught too, since that's a safety claim. This can't prove a reason is free of a conflict.
 */
export function ingredientsInReason(reason: string, dish: Pick<MenuDish, "name" | "description">): { tag: IngredientTag; word: string }[] {
  // "Tender" describes texture in prose. "Tenders" is still the dish.
  const text = plain(reason).replace(/\btender\b/gi, " ");
  return rulesFor(dishText(dish)).flatMap(([tag, words]) => {
    const hit = text.match(words);
    return hit ? [{ tag, word: hit[0].toLowerCase() }] : [];
  });
}

/**
 * Words that mark a dish as plant-based in its name or menu section. Only used on menus that don't describe their
 * dishes: there an unclear dish ("Taco Salad", "Mole Ranchero") can't be judged, so a vegetarian or vegan diet only
 * gets dishes the menu itself marks. Stated words (cheese, eggs) are still checked separately for vegans.
 */
// Marked for both diets: vegetables, legumes and plant staples. "Garden" counts only before a dish word, so a
// restaurant called East Garden doesn't make its house fried rice look plant-based (live check, 2026-12-02).
const PLANT_MARKED = /\b(veggie|veg|vegan|plant[- ]based|garden (fajitas?|salads?|quesadillas?|burgers?|burritos?|wraps?|rolls?|pizzas?|omelet\w*|vegetables?|tacos?|bowls?)|vegetables?|verduras|tofu|bean curd|tempeh|seitan|falafel|portobello|mushrooms?|spinach|beans?|frijoles|guacamole|avocado|eggplant|chana|dal|aloo|hummus|fries|chips|salsa|plantains?|fruit|berry|berries)\b/i;
// Vegetarian only: "vegetarian" itself (cheese and eggs are vegetarian), dairy and egg dishes, and sweets, which
// usually hold egg or dairy a vegan can't eat.
const VEGETARIAN_MARKED = /\b(vegetarian|vegetariano|cheese\w*|queso|paneer|saag|margherita|caprese|pancakes?|waffles?|french toast|ice cream|cookies?|desserts?|cakes?|churros?|flan|sopapillas?|elote)\b/i;
// Plates that bundle sides or proteins; they pass only when explicitly marked vegetarian or vegan.
const MIXED_PLATE = /\b(combos?|breakfeast|feast|samplers?|platters?|specials?)\b/i;
const EXPLICIT = /\b(veggie|vegetarian|vegetariano|vegan|plant[- ]based)\b/i;

export function plantMarked(dish: Pick<MenuDish, "name" | "section">, vegan = false): boolean {
  // The main dish is before any side list: "TACO, RICE BEANS" is a taco, "Burger with fries" a burger.
  const main = plain(dish.name).split(/,| with | w\/ | w\. | served /i)[0];
  const section = plain(dish.section ?? "");
  if (MIXED_PLATE.test(main) && !EXPLICIT.test(`${main} ${section}`)) return false;
  const marked = (text: string) => PLANT_MARKED.test(text) || (!vegan && VEGETARIAN_MARKED.test(text));
  return marked(main) || marked(section);
}
