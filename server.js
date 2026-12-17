const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const QRCode = require("qrcode");
const openDb = require("./db");

// Your UPI details. Set them as settings, never in the code
const UPI_ID = process.env.UPI_ID || "yourname@bank";
const UPI_NAME = process.env.UPI_NAME || "CampusBite Canteen";

const SECRET = process.env.JWT_SECRET || "change-this-secret-before-deploying";
const OWNER_EMAIL = (process.env.OWNER_EMAIL || "canteen@campusbite.com").toLowerCase();
const PORT = process.env.PORT || 3000;
const CATEGORIES = ["Snacks", "Meals", "Drinks", "Ice Cream", "Chocolates", "Sweets"];

const COUPONS = {
  CAMPUS10: { type: "pct",  value: 10, min: 0 },
  SAVE20:   { type: "flat", value: 20, min: 100 }
};

async function start() {
  const db = await openDb();
  const app = express();

  db.run("UPDATE orders SET status = 'collected' WHERE status = 'active'");

  app.use(express.json());
  app.use(cookieParser());
  app.use(express.static("public"));

  function giveToken(res, user) {
    const token = jwt.sign({ id: user.id }, SECRET, { expiresIn: "7d" });
    res.cookie("token", token, { httpOnly: true, sameSite: "lax", maxAge: 7 * 24 * 60 * 60 * 1000 });
  }

  function requireLogin(req, res, next) {
    try {
      const data = jwt.verify(req.cookies.token, SECRET);
      const user = db.all("SELECT id, name, email FROM users WHERE id = ?", [data.id])[0];
      if (!user) return res.status(401).json({ error: "Not logged in" });
      req.user = user;
      next();
    } catch (e) {
      res.status(401).json({ error: "Not logged in" });
    }
  }

  function requireOwner(req, res, next) {
    requireLogin(req, res, () => {
      if (req.user.email !== OWNER_EMAIL) return res.status(403).json({ error: "Canteen staff only" });
      next();
    });
  }

  function toOrder(r) {
    return {
      id: r.id,
      token: r.token,
      customer: r.customer || "",
      lines: JSON.parse(r.items_json),
      summary: r.summary,
      note: r.note || "",
      subtotal: r.subtotal,
      discount: r.discount || 0,
      coupon: r.coupon || "",
      total: r.total,
      status: r.status,
      placedAt: r.placed_at,
      preparingAt: r.preparing_at || 0,
      readyAt: r.ready_at || 0,
      collectedAt: r.collected_at || 0,
      cancelledAt: r.cancelled_at || 0,
      rating: r.rating || 0,
      payMethod: r.pay_method || "counter",
      payStatus: r.pay_status || "none"
    };
  }

  function myOrder(req) {
    const row = db.all("SELECT * FROM orders WHERE id = ? AND user_id = ?", [Number(req.params.id), req.user.id])[0];
    return row ? toOrder(row) : null;
  }

  // ---------- MENU ----------
  app.get("/api/menu", (req, res) => {
    const rows = db.all("SELECT * FROM menu_items ORDER BY id");
    res.json(rows.map(r => ({
      ...r,
      veg: r.veg === 1,
      popular: r.popular === 1,
      available: r.available !== 0
    })));
  });

  // ---------- SIGN UP / LOG IN / LOG OUT ----------
  app.post("/api/signup", (req, res) => {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (!name || !email || !password) return res.status(400).json({ error: "Please fill all fields" });
    if (!email.includes("@")) return res.status(400).json({ error: "Enter a valid email" });
    if (password.length < 6) return res.status(400).json({ error: "Password must be at least 6 characters" });
    if (db.all("SELECT id FROM users WHERE email = ?", [email]).length > 0) {
      return res.status(400).json({ error: "This email is already registered" });
    }

    const hash = bcrypt.hashSync(password, 10);
    db.run("INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)", [name, email, hash]);
    const user = db.all("SELECT id, name, email FROM users WHERE email = ?", [email])[0];
    giveToken(res, user);
    res.json(user);
  });

  app.post("/api/login", (req, res) => {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const user = db.all("SELECT * FROM users WHERE email = ?", [email])[0];
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: "Wrong email or password" });
    }
    giveToken(res, user);
    res.json({ id: user.id, name: user.name, email: user.email });
  });

  app.post("/api/logout", (req, res) => {
    res.clearCookie("token");
    res.json({ ok: true });
  });

  app.get("/api/me", requireLogin, (req, res) => {
    res.json({ ...req.user, isOwner: req.user.email === OWNER_EMAIL });
  });

  app.post("/api/profile", requireLogin, (req, res) => {
    const name = String(req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name can't be empty" });
    db.run("UPDATE users SET name = ? WHERE id = ?", [name, req.user.id]);
    res.json({ name });
  });

  // ---------- STUDENT ORDERS ----------
  app.get("/api/orders", requireLogin, (req, res) => {
    const rows = db.all("SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC", [req.user.id]);
    res.json(rows.map(toOrder));
  });

  app.post("/api/orders", requireLogin, (req, res) => {
    const cart = req.body.cart || {};
    const lines = [];
    let subtotal = 0;

    for (const id of Object.keys(cart)) {
      const qty = Math.floor(Number(cart[id]));
      if (!(qty > 0) || qty > 50) continue;
      const item = db.all("SELECT id, name, price, available FROM menu_items WHERE id = ?", [Number(id)])[0];
      if (!item) continue;
      if (item.available === 0) return res.status(400).json({ error: item.name + " is sold out" });
      lines.push({ id: item.id, name: item.name, price: item.price, qty: qty });
      subtotal += item.price * qty;
    }
    if (lines.length === 0) return res.status(400).json({ error: "Your cart is empty" });

    let discount = 0, usedCoupon = "";
    const code = String(req.body.coupon || "").trim().toUpperCase();
    const c = COUPONS[code];
    if (c && subtotal >= c.min) {
      discount = c.type === "pct" ? Math.round(subtotal * c.value / 100) : c.value;
      discount = Math.min(discount, subtotal);
      usedCoupon = code;
    }

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const last = db.all("SELECT MAX(token) AS m FROM orders WHERE placed_at >= ?", [startOfDay.getTime()])[0].m || 0;

    const payMethod = req.body.payMethod === "upi" ? "upi" : "counter";
    db.run(
      `INSERT INTO orders (user_id, token, items_json, summary, note, subtotal, discount, coupon, total, status, placed_at, pay_method, pay_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'placed', ?, ?, ?)`,
      [
        req.user.id, last + 1, JSON.stringify(lines),
        lines.map(l => l.name + " x" + l.qty).join(", "),
        String(req.body.note || "").trim().slice(0, 200),
        subtotal, discount, usedCoupon, subtotal - discount, Date.now(),
        payMethod, payMethod === "upi" ? "pending" : "none"
      ]
    );

    const row = db.all("SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1", [req.user.id])[0];
    res.json(toOrder(row));
  });

  app.post("/api/orders/:id/cancel", requireLogin, (req, res) => {
    const o = myOrder(req);
    if (!o) return res.status(404).json({ error: "Order not found" });
    if (o.status !== "placed") return res.status(400).json({ error: "Too late, it's already being prepared" });
    db.run("UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?", [Date.now(), o.id]);
    res.json({ ok: true });
  });

  app.post("/api/orders/:id/collect", requireLogin, (req, res) => {
    const o = myOrder(req);
    if (!o) return res.status(404).json({ error: "Order not found" });
    if (o.status !== "ready") return res.status(400).json({ error: "Your order isn't ready yet" });
    db.run("UPDATE orders SET status = 'collected', collected_at = ? WHERE id = ?", [Date.now(), o.id]);
    res.json({ ok: true });
  });

  app.post("/api/orders/:id/rate", requireLogin, (req, res) => {
    const o = myOrder(req);
    if (!o) return res.status(404).json({ error: "Order not found" });
    if (o.status !== "ready" && o.status !== "collected") {
      return res.status(400).json({ error: "You can rate once the order is ready" });
    }
    const stars = Math.floor(Number(req.body.stars));
    if (!(stars >= 1 && stars <= 5)) return res.status(400).json({ error: "Rating must be 1 to 5" });
    db.run("UPDATE orders SET rating = ? WHERE id = ?", [stars, o.id]);
    res.json({ ok: true });
  });

  // ---------- CANTEEN: ORDERS ----------
  app.get("/api/canteen/orders", requireOwner, (req, res) => {
    const rows = db.all(
      `SELECT orders.*, users.name AS customer FROM orders
       JOIN users ON users.id = orders.user_id
       WHERE orders.status IN ('placed', 'preparing', 'ready')
       ORDER BY orders.id ASC`
    );
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const stats = db.all(
      "SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS sales FROM orders WHERE placed_at >= ? AND status != 'cancelled'",
      [startOfDay.getTime()]
    )[0];
    res.json({ orders: rows.map(toOrder), todayOrders: stats.n, todaySales: stats.sales });
  });

  app.post("/api/canteen/orders/:id/status", requireOwner, (req, res) => {
    const row = db.all("SELECT * FROM orders WHERE id = ?", [Number(req.params.id)])[0];
    if (!row) return res.status(404).json({ error: "Order not found" });

    const next = { placed: "preparing", preparing: "ready", ready: "collected" }[row.status];
    if (!next || req.body.status !== next) {
      return res.status(400).json({ error: "This order is already " + row.status });
    }
    if (next === "collected" && row.pay_method === "upi" && row.pay_status !== "paid") {
      return res.status(400).json({ error: "Confirm the UPI payment first" });
    }
    const col = { preparing: "preparing_at", ready: "ready_at", collected: "collected_at" }[next];
    db.run("UPDATE orders SET status = ?, " + col + " = ? WHERE id = ?", [next, Date.now(), row.id]);
    res.json({ ok: true });
  });

  // ---------- CANTEEN: MENU MANAGER ----------
  app.post("/api/canteen/menu", requireOwner, (req, res) => {
    const name = String(req.body.name || "").trim().slice(0, 40);
    const price = Math.floor(Number(req.body.price));
    const category = String(req.body.category || "");
    if (!name) return res.status(400).json({ error: "Enter a name" });
    if (!(price >= 1 && price <= 5000)) return res.status(400).json({ error: "Price must be between 1 and 5000" });
    if (!CATEGORIES.includes(category)) return res.status(400).json({ error: "Pick a category" });
    if (db.all("SELECT id FROM menu_items WHERE LOWER(name) = ?", [name.toLowerCase()]).length > 0) {
      return res.status(400).json({ error: "That item already exists" });
    }
    const emoji = String(req.body.emoji || "").trim().slice(0, 4) || "🍽️";
    db.run(
      "INSERT INTO menu_items (name, price, category, veg, emoji, img, popular, available) VALUES (?, ?, ?, ?, ?, NULL, 0, 1)",
      [name, price, category, req.body.veg ? 1 : 0, emoji]
    );
    res.json({ ok: true });
  });

  app.post("/api/canteen/menu/:id", requireOwner, (req, res) => {
    const id = Number(req.params.id);
    const item = db.all("SELECT * FROM menu_items WHERE id = ?", [id])[0];
    if (!item) return res.status(404).json({ error: "Item not found" });

    const price = req.body.price === undefined ? item.price : Math.floor(Number(req.body.price));
    if (!(price >= 1 && price <= 5000)) return res.status(400).json({ error: "Price must be between 1 and 5000" });
    const available = req.body.available === undefined
      ? (item.available === 0 ? 0 : 1)
      : (req.body.available ? 1 : 0);

    db.run("UPDATE menu_items SET price = ?, available = ? WHERE id = ?", [price, available, id]);
    res.json({ ok: true });
  });

  // ---------- CANTEEN: STATS ----------
  app.get("/api/canteen/stats", requireOwner, (req, res) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      days.push({
        start: d.getTime(),
        label: d.toLocaleDateString("en-IN", { weekday: "short" }),
        orders: 0,
        sales: 0
      });
    }

    const rows = db.all(
      "SELECT items_json, total, placed_at, rating FROM orders WHERE placed_at >= ? AND status != 'cancelled'",
      [days[0].start]
    );

    const itemCount = {};
    let ratingSum = 0, ratingCount = 0;

    rows.forEach(r => {
      for (let i = days.length - 1; i >= 0; i--) {
        if (r.placed_at >= days[i].start) { days[i].orders++; days[i].sales += r.total; break; }
      }
      JSON.parse(r.items_json).forEach(l => { itemCount[l.name] = (itemCount[l.name] || 0) + l.qty; });
      if (r.rating > 0) { ratingSum += r.rating; ratingCount++; }
    });

    const top = Object.entries(itemCount)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, qty]) => ({ name, qty }));

    res.json({
      days: days.map(d => ({ label: d.label, orders: d.orders, sales: d.sales })),
      top,
      avgRating: ratingCount ? Math.round(ratingSum / ratingCount * 10) / 10 : 0,
      ratingCount
    });
  });

  // ---------- UPI PAYMENT ----------
  app.get("/api/orders/:id/qr", requireLogin, async (req, res) => {
    const o = myOrder(req);
    if (!o || o.payMethod !== "upi") return res.status(404).json({ error: "No UPI payment for this order" });
    const link = "upi://pay?pa=" + encodeURIComponent(UPI_ID) +
      "&pn=" + encodeURIComponent(UPI_NAME) +
      "&am=" + Number(o.total).toFixed(2) +
      "&cu=INR&tn=" + encodeURIComponent("CampusBite token " + o.token);
    const qr = await QRCode.toDataURL(link, { width: 260, margin: 1 });
    res.json({ qr, link, upiId: UPI_ID });
  });

  app.post("/api/orders/:id/paid", requireLogin, (req, res) => {
    const o = myOrder(req);
    if (!o || o.payMethod !== "upi") return res.status(404).json({ error: "Order not found" });
    if (o.payStatus === "pending") db.run("UPDATE orders SET pay_status = 'claimed' WHERE id = ?", [o.id]);
    res.json({ ok: true });
  });

  app.post("/api/canteen/orders/:id/payment", requireOwner, (req, res) => {
    db.run("UPDATE orders SET pay_status = 'paid' WHERE id = ? AND pay_method = 'upi'", [Number(req.params.id)]);
    res.json({ ok: true });
  });

  app.listen(PORT, () => {
    console.log("Running at http://localhost:" + PORT);
  });
}

start();