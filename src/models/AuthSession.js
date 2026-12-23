const mongoose = require('mongoose');

const authSessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  userEmail: { type: String, lowercase: true, trim: true, index: true },
  userIdString: { type: String },
  // "Chrome en Windows": para que la persona reconozca sus sesiones en su perfil.
  device: { type: String, trim: true, maxlength: 60 },
  tokenHash: { type: String, required: true, unique: true },
  lastActivityAt: { type: Date, required: true },
  absoluteExpiresAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

module.exports = mongoose.model('AuthSession', authSessionSchema);
