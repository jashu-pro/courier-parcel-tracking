const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  refreshTokenHash: {type:String,select:false,index:{unique:true,sparse:true}},
  refreshExpiresAt: {type:Date,select:false},
  role: { type: String, enum: ['sender', 'admin', 'delivery_agent'], default: 'sender' }
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);
