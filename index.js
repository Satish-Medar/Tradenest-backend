require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");
const bodyParser = require("body-parser");
const session = require("express-session");
const passport = require("passport");

const { OrdersModel } = require("./model/OrdersModel");
const { PositionsModel } = require("./model/PositionsModel");
const { UserModel } = require("./model/UserModel");

const PORT = process.env.PORT || 3002;
const uri = process.env.MONGO_URL;
const sessionSecret = process.env.SESSION_SECRET || "dev_session_secret";
const frontendOrigin = process.env.FRONTEND_ORIGIN || "http://localhost:3001";
const dashboardOrigin =
  process.env.DASHBOARD_ORIGIN || "http://localhost:3001";
const allowedOrigins = [frontendOrigin, dashboardOrigin].filter(Boolean);

const app = express();

app.set("trust proxy", 1);

const requireAuth = (req, res, next) => {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.status(401).json({ error: "Not authenticated" });
  }
  return next();
};

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );
  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET,POST,PUT,PATCH,DELETE,OPTIONS"
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});
app.use(bodyParser.json());
app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
      secure: process.env.NODE_ENV === "production",
    },
  })
);
app.use(passport.initialize());
app.use(passport.session());

passport.use(UserModel.createStrategy());
passport.serializeUser(UserModel.serializeUser());
passport.deserializeUser(UserModel.deserializeUser());

/* =========================
   AUTH
========================= */
app.post("/register", async (req, res) => {
  try {
    const { username, password, name } = req.body;
    if (!name || !username || !password) {
      return res
        .status(400)
        .json({ error: "Name, username and password required" });
    }

    const user = new UserModel({ username, name });
    const registered = await UserModel.register(user, password);
    req.login(registered, (err) => {
      if (err) return res.status(500).json({ error: "Login failed" });
      return res.status(201).json({
        message: "Registered",
        user: { username, name },
      });
    });
  } catch (err) {
    if (err?.name === "UserExistsError") {
      return res.status(409).json({ error: "User already exists" });
    }
    return res.status(500).json({ error: "Registration failed" });
  }
});

app.post("/login", (req, res, next) => {
  passport.authenticate("local", (err, user) => {
    if (err) return res.status(500).json({ error: "Login failed" });
    if (!user) return res.status(401).json({ error: "Invalid credentials" });

    req.login(user, (loginErr) => {
      if (loginErr) return res.status(500).json({ error: "Login failed" });
      return res.json({
        message: "Logged in",
        user: { username: user.username, name: user.name },
      });
    });
  })(req, res, next);
});

app.post("/logout", (req, res) => {
  req.logout(() => {
    res.json({ message: "Logged out" });
  });
});

app.get("/me", requireAuth, (req, res) => {
  return res.json({
    user: { username: req.user.username, name: req.user.name },
  });
});

/* =========================
   CREATE ORDER (BUY / SELL)
========================= */
app.post("/newOrder", requireAuth, async (req, res) => {
  try {
    const { name, qty, price, mode } = req.body;

    if (!name || qty <= 0 || price <= 0 || !["BUY", "SELL"].includes(mode)) {
      return res.status(400).json({ error: "Invalid order data" });
    }

    // 🔒 Prevent selling more than holdings
    if (mode === "SELL") {
      const orders = await OrdersModel.find({ name, user: req.user._id });

      let netQty = 0;
      orders.forEach((o) => {
        if (o.mode === "BUY") netQty += o.qty;
        if (o.mode === "SELL") netQty -= o.qty;
      });

      if (qty > netQty) {
        return res.status(400).json({
          error: "Cannot sell more quantity than holdings",
        });
      }
    }

    const total = qty * price;

    const newOrder = new OrdersModel({
      user: req.user._id,
      name,
      qty,
      price,
      total,
      mode,
    });

    await newOrder.save();

    res.status(201).json({
      message: "Order saved successfully",
      order: newOrder,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to save order" });
  }
});

/* =========================
   GET ALL HOLDINGS (DERIVED)
========================= */
app.get("/allHoldings", requireAuth, async (req, res) => {
  try {
    const orders = await OrdersModel.find({ user: req.user._id }).sort({
      createdAt: 1,
    });

    const holdings = {};

    for (const order of orders) {
      const { name, qty, price, mode } = order;

      if (!holdings[name]) {
        holdings[name] = {
          name,
          qty: 0,
          totalCost: 0,
          avg: 0,
          price,
        };
      }

      if (mode === "BUY") {
        holdings[name].totalCost += qty * price;
        holdings[name].qty += qty;
        holdings[name].avg = holdings[name].totalCost / holdings[name].qty;
        holdings[name].price = price; // latest market price
      }

      if (mode === "SELL") {
        // reduce qty and cost basis using current avg cost
        const avgCost = holdings[name].avg || 0;
        holdings[name].qty -= qty;
        holdings[name].totalCost -= avgCost * qty;

        // fully sold → reset
        if (holdings[name].qty <= 0) {
          delete holdings[name];
        } else {
          holdings[name].avg = holdings[name].totalCost / holdings[name].qty;
        }
      }
    }

    res.json(Object.values(holdings));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Failed to calculate holdings" });
  }
});

/* =========================
   GET ALL ORDERS
========================= */
app.get("/allOrders", requireAuth, async (req, res) => {
  try {
    const orders = await OrdersModel.find({ user: req.user._id }).sort({
      createdAt: -1,
    });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch orders" });
  }
});

/* =========================
   GET ALL POSITIONS
========================= */
app.get("/allPositions", requireAuth, async (req, res) => {
  try {
    const positions = await PositionsModel.find({ user: req.user._id });
    res.json(positions);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch positions" });
  }
});

/* =========================
   SERVER + DB
========================= */
app.listen(PORT, async () => {
  try {
    await mongoose.connect(uri);
    console.log("✅ DB connected");
    console.log(`🚀 Server running on port ${PORT}`);
  } catch (err) {
    console.error("❌ DB connection failed", err);
  }
});
