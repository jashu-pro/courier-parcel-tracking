const mongoose = require('mongoose');

const assignmentHistorySchema = new mongoose.Schema({
  leg: { type: String, enum: ['pickup', 'final_delivery'], required: true },
  agent: { type: mongoose.Schema.Types.ObjectId, ref: 'DeliveryAgent', required: true },
  hub: { type: mongoose.Schema.Types.ObjectId, ref: 'Hub', required: true },
  assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  assignedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'completed'], default: 'active' }
}, { _id: false });

const shipmentSchema = new mongoose.Schema({
  trackingNumber: { type: String, required: true, unique: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  assignedAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'DeliveryAgent', default: null, index: true },
  currentHub: { type: mongoose.Schema.Types.ObjectId, ref: 'Hub', default: null, index: true },
  destinationHub: { type: mongoose.Schema.Types.ObjectId, ref: 'Hub', default: null, index: true },
  assignmentStage: {
    type: String,
    enum: ['unassigned', 'pickup', 'awaiting_final_assignment', 'final_delivery', 'completed', 'cancelled'],
    default: 'unassigned',
    index: true
  },
  assignmentHistory: { type: [assignmentHistorySchema], default: [] },
  importJob: { type: mongoose.Schema.Types.ObjectId, ref: 'ImportJob', index: true },
  receiverName: { type: String, required: true, trim: true },
  receiverPhone: { type: String, required: true },
  origin: { type: String, required: true, trim: true },
  destination: { type: String, required: true, trim: true },
  deliveryAddress: { type: String, required: true, trim: true },
  weightKg: { type: Number, required: true, min: 0.01 },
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
    default: 'booked'
  }
}, { timestamps: true });

module.exports = mongoose.model('Shipment', shipmentSchema);
