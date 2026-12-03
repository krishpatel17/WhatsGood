/**
 * Seeded Charlottesville entries hidden from the list and search: menus without a useful à la carte selection, and
 * (2026-12-03) counter-service fast-food chains, which aren't the sit-down "what should I order?" moment the app is for.
 */
export const catalogExclusions: ReadonlySet<string> = new Set([
  "9a224b90-4af4-454a-8f99-555476f4e651", // Applebee's
  "e62c6bc3-f24f-4b8c-9322-e1fb4e7e8b2c", // Aromas Cafe and Catering
  "8cf58b4a-3c65-48e7-b369-9a3679d84851", // Baggby's Gourmet Sandwiches
  "0f10907f-ab75-4e3a-9052-f72187746766", // Barbie's Burrito Barn
  "290cdd69-f5e0-4098-a2f0-d061b3751a56", // Bodo's Bagels
  "16c23025-55bf-4fb2-a254-e30b2796a9c0", // Botanical Plant Based Fare
  "186c5893-aa6d-4307-8265-c76f2913e075", // El Ranchero Restaurant Charlottesville
  "0b236019-9b1a-44c7-baae-fe6a3f2058f2", // Insomnia Cookies
  "a4c30f39-5289-466d-8b64-7fd9f6d398e1", // Mexico Viejo Grill
  "394957ae-fdad-4f05-b49a-9b1131c9f7f3", // Red Hub Food Co.
  "bc6af3d1-40b8-413e-8cba-e3c0dea231ff", // Sticks Kebob Shop
  "afc40197-0069-40ea-9c22-61c3a142ec74", // Sticks Kebob Shop (second location)
  "5ab62811-604f-4c80-ab82-b9f10307ea66", // Szechuan Restaurant
  "48932ebf-e257-450c-a3c9-b7d9d9e8b12a", // Take It Away
  // Fast-food and fast-casual chains.
  "8a680b6c-e4b4-4b25-b0f0-03888cf919cc", // CAVA
  "542ad1a1-116c-4922-8ff6-b7cd9ad1dcae", // Mezeh Mediterranean Grill
  "578fefe1-2f8e-4dc8-92f2-75516dc38fa8", // Noodles & Company
  "5bc20300-42bc-42fe-b375-b4f543e9df11", // Roots Natural Kitchen
]);
