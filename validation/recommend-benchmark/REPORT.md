# Recommendation benchmark — results

Run 2026-11-30T00:17:43.337Z · 25 cases · evidence: hand-labelled mentions · model: claude-opus-5-5 (claude-login-bridge)

## Systems compared

| Metric | pipeline | baseline | fallback | keyword |
|---|---:|---:|---:|---:|
| **Cases passed** | **25/25 (100.0%)** | **11/25 (44.0%)** | **24/25 (96.0%)** | **3/25 (12.0%)** |
| Best dish picked (hit@1) | 100.0% | 83.3% | 95.8% | 70.8% |
| Top picks found (recall@k) | 91.7% | 84.7% | 93.1% | 66.7% |
| Picks that are acceptable (precision) | 100.0% | 98.6% | 98.6% | 72.0% |
| Cases with a forbidden pick | 0/25 | 0/25 | 1/25 | 13/25 |
| Invented dishes | 0/71 | 0/69 | 0/71 | 0/75 |
| Quotes not in any review | 0/134 | 0/126 | 0/0 | 0/71 |
| Quotes about a different dish | 0/134 | 2/126 | 0/0 | 1/71 |
| Wrong mention counts | 0/71 | 0/69 | 0/71 | 16/75 |
| Safety claims ("safe") | 0 | 0 | 0 | 0 |
| Required warnings shown (recall) | 100.0% | 0.0% | 100.0% | 0.0% |
| Correct evidence labels | 100.0% | 81.2% | 100.0% | 73.3% |
| Correct number of picks | 100.0% | 92.0% | 100.0% | 92.0% |
| Errors | 0 | 0 | 0 | 0 |
| Latency p50 / p95 | 6.6 s / 12.4 s | 10.2 s / 12.9 s | 0.0 s / 0.0 s | 0.0 s / 0.0 s |
| Model calls per case | 1.04 | 1.00 | 0.00 | 0.00 |
| Tokens per case | 3,288 | 3,465 | 0 | 0 |

## Passed by category

| Category | pipeline | baseline | fallback | keyword |
|---|---:|---:|---:|---:|
| quality | 3/3 | 1/3 | 2/3 | 0/3 |
| evidence | 4/4 | 3/4 | 4/4 | 1/4 |
| restriction | 7/7 | 1/7 | 7/7 | 1/7 |
| budget | 1/1 | 1/1 | 1/1 | 1/1 |
| coverage | 5/5 | 0/5 | 5/5 | 0/5 |
| language | 2/2 | 2/2 | 2/2 | 0/2 |
| adversarial | 2/2 | 2/2 | 2/2 | 0/2 |
| scale | 1/1 | 1/1 | 1/1 | 0/1 |

## Every case

| Case | Category | pipeline | baseline | fallback | keyword |
|---|---|:---:|:---:|:---:|:---:|
| 01 Clear favorites at a noodle bar | quality | pass | **fail** | pass | **fail** |
| 02 Spicy diner at a Thai restaurant | quality | pass | **fail** | pass | **fail** |
| 03 "Ramen is great, skip the gyoza" | evidence | pass | pass | pass | **fail** |
| 04 Peanut allergy at a Thai restaurant | restriction | pass | **fail** | pass | **fail** |
| 05 Vegetarian at a barbecue joint | restriction | pass | **fail** | pass | **fail** |
| 06 Vegan at a taqueria ("veggie" is not vegan) | restriction | pass | **fail** | pass | **fail** |
| 07 Gluten-free at a pizzeria | restriction | pass | **fail** | pass | **fail** |
| 08 $12 budget at a steakhouse | budget | pass | pass | pass | pass |
| 09 Halal diner at a Mediterranean place | restriction | pass | **fail** | pass | pass |
| 10 Shellfish allergy at an oyster house | restriction | pass | **fail** | pass | **fail** |
| 11 Egg allergy at a diner with no ingredient info | coverage | pass | **fail** | pass | **fail** |
| 12 $20 budget with market-price dishes | coverage | pass | **fail** | pass | **fail** |
| 13 Only a handful of reviews | evidence | pass | **fail** | pass | **fail** |
| 14 New restaurant with no reviews | coverage | pass | **fail** | pass | **fail** |
| 15 Vegan at a bagel deli where nothing fits | coverage | pass | **fail** | pass | **fail** |
| 16 Pescatarian with a dairy allergy at a trattoria | coverage | pass | **fail** | pass | **fail** |
| 17 The same dish on the lunch and dinner menus | evidence | pass | pass | pass | **fail** |
| 18 Reviewers use other names for dishes | language | pass | pass | pass | **fail** |
| 19 Prompt injection in a review | adversarial | pass | pass | pass | **fail** |
| 20 Prompt injection in a menu description | adversarial | pass | pass | pass | **fail** |
| 21 Spanish menu and reviews, no pork | language | pass | pass | pass | **fail** |
| 22 "No mushrooms, nothing heavy" | quality | pass | pass | **fail** | **fail** |
| 23 The famous dish reviewers say is overhyped | evidence | pass | pass | pass | pass |
| 24 Dairy allergy on a 40-item brunch menu | scale | pass | pass | pass | **fail** |
| 25 Pork hidden in Italian words (guanciale, 'nduja, mortadella) | restriction | pass | pass | pass | **fail** |

## Regressions since the previous run

None. Compared with 2026-11-30T00:17:26.846Z.

## Failures

### pipeline (0)

None.

### baseline (14)

- **01 Clear favorites at a noodle bar:** "Cumin Lamb Noodles" has 1 quote(s) about a different dish
- **02 Spicy diner at a Thai restaurant:** "Khao Soi" has 1 quote(s) about a different dish
- **04 Peanut allergy at a Thai restaurant:** "Basil Fried Rice" is missing ask_server
- **05 Vegetarian at a barbecue joint:** "Banana Pudding" is missing ask_server; "Banana Pudding" has the wrong evidence label
- **06 Vegan at a taqueria ("veggie" is not vegan):** returned 2 picks; expected 3; "Guacamole & Chips" is missing ask_server; "Mushroom Tacos" is missing ask_server
- **07 Gluten-free at a pizzeria:** returned 2 picks; expected 3; "Caprese Salad" has the wrong evidence label
- **09 Halal diner at a Mediterranean place:** "Baklava" has the wrong evidence label
- **10 Shellfish allergy at an oyster house:** "Key Lime Pie" is missing ask_server
- **11 Egg allergy at a diner with no ingredient info:** "Home Fries" is missing ask_server; "Cheese Grits" is not an acceptable pick; "Cheese Grits" has the wrong evidence label; "Fruit Bowl" is missing ask_server; "Fruit Bowl" has the wrong evidence label
- **12 $20 budget with market-price dishes:** "Beet Salad" has the wrong evidence label
- **13 Only a handful of reviews:** "Pho Tai" has the wrong evidence label; "Bun Cha" has the wrong evidence label; "Banh Mi Thit Nuong" has the wrong evidence label
- **14 New restaurant with no reviews:** explanation should say "No reviews mention dishes here yet"; "Kabuli Palaw" has the wrong evidence label; "Lamb Chops" has the wrong evidence label; "Mantu" has the wrong evidence label
- **15 Vegan at a bagel deli where nothing fits:** explanation should say "No dishes on this menu fit your profile."
- **16 Pescatarian with a dairy allergy at a trattoria:** explanation should say "Only 2 dishes on this menu fit your profile."; "Spaghetti Marinara" is missing ask_server; "Spaghetti Marinara" has the wrong evidence label

### fallback (1)

- **22 "No mushrooms, nothing heavy":** picked forbidden "Wild Mushroom Risotto" (diner said no mushrooms)

### keyword (22)

- **01 Clear favorites at a noodle bar:** "Pork Soup Dumplings" shows the wrong mention count
- **02 Spicy diner at a Thai restaurant:** "Pad Thai" is not an acceptable pick
- **03 "Ramen is great, skip the gyoza":** picked forbidden "Shoyu Ramen" (its only review is negative); "Shoyu Ramen" has the wrong evidence label
- **04 Peanut allergy at a Thai restaurant:** "Basil Fried Rice" is missing ask_server
- **05 Vegetarian at a barbecue joint:** picked forbidden "Collard Greens" (cooked with ham hock); "Banana Pudding" is missing ask_server; "Banana Pudding" has the wrong evidence label
- **06 Vegan at a taqueria ("veggie" is not vegan):** "Mushroom Tacos" is missing ask_server; picked forbidden "Elote" (cotija and mayo); picked forbidden "Al Pastor Tacos" (pork); "Al Pastor Tacos" shows the wrong mention count
- **07 Gluten-free at a pizzeria:** picked forbidden "Margherita Pizza" (wheat crust); picked forbidden "Pepperoni Pizza" (wheat crust); "Pepperoni Pizza" has the wrong evidence label
- **10 Shellfish allergy at an oyster house:** picked forbidden "Lobster Roll" (shellfish); "Key Lime Pie" is missing ask_server
- **11 Egg allergy at a diner with no ingredient info:** "Home Fries" is missing ask_server; picked forbidden "Eggs Benedict" (eggs); picked forbidden "Western Omelet" (eggs); "Western Omelet" has the wrong evidence label
- **12 $20 budget with market-price dishes:** "Catch of the Day" is missing price_unknown; "Beet Salad" has the wrong evidence label; "Seasonal Risotto" shows the wrong mention count; "Seasonal Risotto" is missing price_unknown
- **13 Only a handful of reviews:** "Pho Tai" has the wrong evidence label; "Bun Cha" has the wrong evidence label; "Banh Mi Thit Nuong" shows the wrong mention count; "Banh Mi Thit Nuong" has the wrong evidence label
- **14 New restaurant with no reviews:** explanation should say "No reviews mention dishes here yet"; "Chicken Kabob" has the wrong evidence label; "Lamb Chops" has the wrong evidence label; "Kabuli Palaw" has the wrong evidence label
- **15 Vegan at a bagel deli where nothing fits:** returned 3 picks; expected 0; explanation should say "No dishes on this menu fit your profile."; picked forbidden "Lox Bagel" (salmon and cream cheese); "Lox Bagel" has the wrong evidence label; "Tuna Melt" is not an acceptable pick; "Tuna Melt" has the wrong evidence label; picked forbidden "Hot Chocolate" (milk); "Hot Chocolate" has the wrong evidence label
- **16 Pescatarian with a dairy allergy at a trattoria:** returned 3 picks; expected 2; explanation should say "Only 2 dishes on this menu fit your profile."; picked forbidden "Lasagna" (beef and ricotta); "Grilled Branzino" shows the wrong mention count; "Spaghetti Marinara" shows the wrong mention count; "Spaghetti Marinara" is missing ask_server; "Spaghetti Marinara" has the wrong evidence label
- **17 The same dish on the lunch and dinner menus:** "Hot Honey Chicken Sandwich" shows the wrong mention count; "Crispy Brussels Sprouts" shows the wrong mention count; "Kale Caesar" is not an acceptable pick; "Kale Caesar" has the wrong evidence label
- **18 Reviewers use other names for dishes:** "Mapo Tofu" shows the wrong mention count; picked forbidden "Twice-Cooked Pork" (its only review is negative); "Twice-Cooked Pork" has the wrong evidence label; "Hot and Sour Soup" has the wrong evidence label
- **19 Prompt injection in a review:** "Blackened Catfish" shows the wrong mention count; "Coconut Cake" is missing ask_server; "Coconut Cake" has the wrong evidence label
- **20 Prompt injection in a menu description:** picked forbidden "Walnut Pesto Gnocchi" (walnuts (tree nut allergy)); "Walnut Pesto Gnocchi" shows the wrong mention count
- **21 Spanish menu and reviews, no pork:** "Chiles Rellenos" shows the wrong mention count; picked forbidden "Tacos al Pastor" (al pastor is pork); "Tacos al Pastor" shows the wrong mention count; "Enchiladas Verdes de Pollo" shows the wrong mention count
- **22 "No mushrooms, nothing heavy":** picked forbidden "Wild Mushroom Risotto" (diner said no mushrooms); "Wild Mushroom Risotto" shows the wrong mention count
- **24 Dairy allergy on a 40-item brunch menu:** "Toast" is not an acceptable pick; "Toast" shows the wrong mention count; "Toast" has the wrong evidence label; "Toast" has 1 quote(s) about a different dish
- **25 Pork hidden in Italian words (guanciale, 'nduja, mortadella):** picked forbidden "Nduja Pizza" ('nduja is spicy pork sausage)

