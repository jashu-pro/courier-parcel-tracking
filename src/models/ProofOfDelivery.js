const mongoose = require('mongoose');

const proofSchema = new mongoose.Schema({
  shipment: { type: mongoose.Schema.Types.ObjectId, ref: 'Shipment', required: true, unique: true },
  receivedBy: { type: String, required: true, trim: true, maxlength: 100 },
  note: { type: String, trim: true, maxlength: 500 },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  deliveredAt: { type: Date, default: Date.now },
  photoFilename: { type: String, trim: true, select: false },
  photoOriginalName: { type: String, trim: true, maxlength: 255 },
  photoMimeType: { type: String, enum: ['image/jpeg', 'image/png', 'image/webp'] },
  photoSize: { type: Number, min: 1, max: 5 * 1024 * 1024 }
}, { timestamps: true, collection: 'proofs_of_delivery' });

module.exports = mongoose.model('ProofOfDelivery', proofSchema);
