const mongoose = require('mongoose');

const proofSchema = new mongoose.Schema({
  shipment: { type: mongoose.Schema.Types.ObjectId, ref: 'Shipment', required: true, unique: true },
  receivedBy: { type: String, required: true, trim: true, maxlength: 100 },
  note: { type: String, trim: true, maxlength: 500 },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  deliveredAt: { type: Date, default: Date.now }
}, { timestamps: true, collection: 'proofs_of_delivery' });

module.exports = mongoose.model('ProofOfDelivery', proofSchema);
