const { Schema } = require("mongoose");

const OrdersSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "user", required: true },
  name: String,
  qty: Number,
  avg: Number,
  price: Number,
  total: Number,
  net: String,
  profit: Number,
  isLoss: Boolean,
  mode: String,
});

module.exports = { OrdersSchema };
