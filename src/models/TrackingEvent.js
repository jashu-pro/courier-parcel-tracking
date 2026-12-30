const mongoose = require('mongoose');

const eventSchema = new mongoose.Schema({
  shipment: { type: mongoose.Schema.Types.ObjectId, ref: 'Shipment', required: true },
  status: {
    type: String,
    enum: [
      'booked',
      'picked_up',
      'in_transit',
      'reached_hub',
      'at_hub',
      'picked_up_from_hub',
      'out_for_delivery',
      'delivered',
      'cancelled',
      'failed'
    ],
    required: true
  },
  location: { type: String, required: true, trim: true },
  note: { type: String, trim: true, maxlength: 500 },
  hub: { type: mongoose.Schema.Types.ObjectId, ref: 'Hub', default: null },
  leg: { type: String, enum: ['pickup', 'final_delivery', null], default: null },
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true, collection: 'tracking_events' });

eventSchema.index({ shipment: 1, createdAt: 1 });
module.exports = mongoose.model('TrackingEvent', eventSchema);
