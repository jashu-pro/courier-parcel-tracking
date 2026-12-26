const mongoose = require('mongoose');

const shipmentSchema = new mongoose.Schema({
  trackingNumber: { type: String, required: true, unique: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  assignedAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'DeliveryAgent', default: null, index: true },
  importJob: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportJob', index: true },
  receiverName: { type: String, required: true, trim: true },
  receiverPhone: { type: String, required: true },
  origin: { type: String, required: true, trim: true },
  destination: { type: String, required: true, trim: true },
  deliveryAddress: { type: String, required: true, trim: true },
  weightKg: { type: Number, required: true, min: 0.01 },
  status: {
    type: String,
    enum: ['booked', 'in_transit', 'at_hub', 'out_for_delivery', 'delivered', 'cancelled', 'failed'],
    default: 'booked'
  }
}, { timestamps: true });

module.exports = mongoose.model('Shipment', shipmentSchema);
