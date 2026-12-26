const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');

const credentials = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).refine(p => Buffer.byteLength(p, 'utf8') <= 72)
});
const registration = credentials.extend({
  name: z.string().trim().min(2).max(100)
});

function signToken(user) {
  return jwt.sign({ sub: String(user._id) }, process.env.JWT_SECRET, {
    expiresIn: '1h', algorithm: 'HS256'
  });
}

function hashToken(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function issueRefreshToken() { return crypto.randomBytes(32).toString('hex'); }
function expiry() { return new Date(Date.now()+7*24*60*60*1000); }

exports.register = async (req, res, next) => {
  try {
    const parsed = registration.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Invalid registration details' });
    const { name, email, password } = parsed.data;
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 12),
      role: 'sender'
    });
    return res.status(201).json({ id: user._id, name: user.name, email: user.email, role: user.role });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Email already registered' });
    next(err);
  }
};

exports.login = async (req, res, next) => {
  try {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Invalid login details' });
    const { email, password } = parsed.data;
    const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }
    const refreshToken=issueRefreshToken();
    await User.updateOne({_id:user._id},{$set:{refreshTokenHash:hashToken(refreshToken),refreshExpiresAt:expiry()}});
    return res.json({ token: signToken(user), refreshToken, role: user.role });
  } catch (err) {
    next(err);
  }
};

exports.refresh=async(req,res,next)=>{
  try{
    const parsed=z.object({refreshToken:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(req.body);
    if(!parsed.success)return res.status(400).json({message:'Invalid refresh token format'});
    const token=issueRefreshToken();
    const user=await User.findOneAndUpdate(
      {refreshTokenHash:hashToken(parsed.data.refreshToken),refreshExpiresAt:{$gt:new Date()}},
      {$set:{refreshTokenHash:hashToken(token),refreshExpiresAt:expiry()}},
      {new:true}
    );
    if(!user)return res.status(401).json({message:'Invalid or expired refresh token'});
    res.json({token:signToken(user),refreshToken:token,role:user.role});
  }catch(err){next(err);}
};
