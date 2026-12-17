const initSqlJs = require("sql.js");
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "campusbite.db");

// id, name, price, category, veg(1/0), emoji, img, popular(1/0)
const seed = [
  [1,  "Samosa", 15, "Snacks", 1, "🥟", "images/samosa.jpg", 1],
  [2,  "Veg Puff", 20, "Snacks", 1, "🥐", "images/puff.jpg", 1],
  [3,  "Egg Puff", 25, "Snacks", 0, "🥚", null, 0],
  [4,  "French Fries", 40, "Snacks", 1, "🍟", null, 1],
  [5,  "Veg Sandwich", 35, "Snacks", 1, "🥪", null, 0],
  [6,  "Bread Omelette", 30, "Snacks", 0, "🍳", null, 0],
  [7,  "Mini Pizza", 50, "Snacks", 1, "🍕", null, 0],
  [8,  "Veg Burger", 45, "Snacks", 1, "🍔", null, 0],
  [9,  "Masala Dosa", 40, "Meals", 1, "🥞", null, 1],
  [10, "Idly (2 pcs)", 20, "Meals", 1, "🍘", null, 0],
  [11, "Parotta (2 pcs)", 30, "Meals", 1, "🫓", null, 0],
  [12, "Veg Fried Rice", 60, "Meals", 1, "🍚", null, 0],
  [13, "Chicken Fried Rice", 80, "Meals", 0, "🍛", null, 0],
  [14, "Veg Noodles", 55, "Meals", 1, "🍜", null, 0],
  [15, "Chicken Biryani", 90, "Meals", 0, "🍗", null, 1],
  [16, "Tea", 12, "Drinks", 1, "☕", "images/tea.jpg", 0],
  [17, "Coffee", 15, "Drinks", 1, "☕", null, 0],
  [18, "Cold Coffee", 40, "Drinks", 1, "🧋", null, 1],
  [19, "Lemon Juice", 20, "Drinks", 1, "🍋", null, 0],
  [20, "Badam Milk", 25, "Drinks", 1, "🥛", null, 0],
  [21, "Milkshake", 50, "Drinks", 1, "🥤", null, 0],
  [22, "Soft Drink", 20, "Drinks", 1, "🥤", null, 0],
  [23, "Vanilla Cup", 25, "Ice Cream", 1, "🍨", null, 0],
  [24, "Chocolate Cone", 30, "Ice Cream", 1, "🍦", null, 1],
  [25, "Butterscotch", 35, "Ice Cream", 1, "🍨", null, 0],
  [26, "Kulfi", 25, "Ice Cream", 1, "🍧", null, 0],
  [27, "Dairy Milk", 20, "Chocolates", 1, "🍫", null, 0],
  [28, "KitKat", 20, "Chocolates", 1, "🍫", null, 0],
  [29, "5 Star", 10, "Chocolates", 1, "🍫", null, 0],
  [30, "Munch", 10, "Chocolates", 1, "🍫", null, 0],
  [31, "Plum Cake", 15, "Sweets", 1, "🍰", "images/plumcake.jpg", 0],
  [32, "Brownie", 40, "Sweets", 1, "🍫", null, 0],
  [33, "Gulab Jamun", 20, "Sweets", 1, "🍮", null, 0],
  [34, "Donut", 30, "Sweets", 1, "🍩", null, 0]
];

async function openDb() {
  const SQL = await initSqlJs();
  const db = fs.existsSync(FILE)
    ? new SQL.Database(fs.readFileSync(FILE))
    : new SQL.Database();

  // sql.js keeps the database in memory, so we write it to a file after changes
  function persist() {
    fs.writeFileSync(FILE, Buffer.from(db.export()));
  }

  // run a SELECT and get back a list of objects
  function all(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  // run INSERT / UPDATE / DELETE and save to the file
  function run(sql, params = []) {
    db.run(sql, params);
    persist();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS menu_items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price INTEGER NOT NULL,
      category TEXT NOT NULL,
      veg INTEGER NOT NULL,
      emoji TEXT,
      img TEXT,
      popular INTEGER DEFAULT 0
    )
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
    db.run(`
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token INTEGER NOT NULL,
      items_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      note TEXT DEFAULT '',
      subtotal INTEGER NOT NULL,
      discount INTEGER DEFAULT 0,
      coupon TEXT DEFAULT '',
      total INTEGER NOT NULL,
      status TEXT DEFAULT 'active',
      placed_at INTEGER NOT NULL,
      collected_at INTEGER DEFAULT 0,
      cancelled_at INTEGER DEFAULT 0,
      rating INTEGER DEFAULT 0
    )
  `);
    // times when the canteen started preparing and finished the order
  ["preparing_at", "ready_at"].forEach(col => {
    try { db.run("ALTER TABLE orders ADD COLUMN " + col + " INTEGER DEFAULT 0"); } catch (e) {}
  });
    // lets the canteen mark an item as sold out
  try { db.run("ALTER TABLE menu_items ADD COLUMN available INTEGER DEFAULT 1"); } catch (e) {}
   // payment details for each order
  ["pay_method TEXT DEFAULT 'counter'", "pay_status TEXT DEFAULT 'none'"].forEach(col => {
    try { db.run("ALTER TABLE orders ADD COLUMN " + col); } catch (e) {}
  });
  // fill the menu only the first time
  if (all("SELECT COUNT(*) AS n FROM menu_items")[0].n === 0) {
    seed.forEach(row =>
      db.run(
        "INSERT INTO menu_items (id, name, price, category, veg, emoji, img, popular) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        row
      )
    );
    persist();
    console.log("Menu added to the database");
  }

  return { all, run };
}

module.exports = openDb;