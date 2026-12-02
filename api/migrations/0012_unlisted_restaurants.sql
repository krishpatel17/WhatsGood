-- Restaurants diners add (by scanning or importing a menu) stay out of the public list and search until an admin
-- checks them. A separate table, not a column, so seed.sql's positional INSERTs into restaurants keep working.
-- The diner who added one still opens it by its link; approving deletes its row here.
CREATE TABLE IF NOT EXISTS unlisted_restaurants (
  restaurant_id TEXT PRIMARY KEY REFERENCES restaurants(id),
  created_at TEXT NOT NULL
);
