const mongoose = require('mongoose');

const agentSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  hub: { type: mongoose.Schema.Types.ObjectId, ref: 'Hub', required: true },
  phone: { type: String, required: true },
  active: { type: Boolean, default: true }
}, { timestamps: true, collection: 'delivery_agents' });

module.exports = mongoose.model('DeliveryAgent', agentSchema);
