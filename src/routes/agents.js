const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const { z } = require('zod');
const Hub = require('../models/Hub');
const User = require('../models/User');
const DeliveryAgent = require('../models/DeliveryAgent');
const Shipment = require('../models/Shipment');
const { authenticate, authorize } = require('../middleware/auth');
const router = express.Router();

const id = z.string().regex(/^[0-9a-fA-F]{24}$/);
const phone = z.string().regex(/^\+?[0-9]{7,15}$/);
const createSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(8).refine(p => Buffer.byteLength(p) <= 72),
  hub: id,
  phone
}).strict();

// Delivery agent personal active jobs (separate pickup and final-delivery lists)
router.get('/me/jobs', authenticate, authorize('delivery_agent'), async (req, res, next) => {
  try {
    const agent = await DeliveryAgent.findOne({ user: req.user._id, active: true })
      .populate('user', 'name email role')
      .populate('hub', 'code name city address active');
    if (!agent || !agent.hub || agent.hub.active === false) {
      return res.status(404).json({ message: 'Active delivery agent profile not found' });
    }
    const jobs = await Shipment.find({
      assignedAgent: agent._id,
      status: { $nin: ['delivered', 'cancelled'] }
    })
      .sort({ updatedAt: -1 })
      .populate('currentHub', 'code name city')
      .populate('destinationHub', 'code name city')
      .populate('assignmentHistory.hub', 'code name city');

    const pickupJobs = jobs.filter(j => j.assignmentStage === 'pickup');
    const finalDeliveryJobs = jobs.filter(j => j.assignmentStage === 'final_delivery');

    res.json({
      agent,
      pickupJobs,
      finalDeliveryJobs,
      totalActive: jobs.length
    });
  } catch (err) {
    next(err);
  }
});

router.use(authenticate, authorize('admin'));

router.post('/', async (req, res, next) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'Invalid agent details' });
  let session;
  try {
    const data = parsed.data;
    const passwordHash = await bcrypt.hash(data.password, 12);
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      const hub = await Hub.findOne({ _id: data.hub, active: true }).session(session);
      if (!hub) { const e = new Error('Hub not found'); e.statusCode = 404; throw e; }
      const [user] = await User.create([{
        name: data.name,
        email: data.email.toLowerCase(),
        passwordHash,
        role: 'delivery_agent'
      }], { session });
      const [agent] = await DeliveryAgent.create([{ user: user._id, hub: hub._id, phone: data.phone }], { session });
      result = agent;
    });
    res.status(201).json(result);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Account already exists' });
    if (err.statusCode === 404) return res.status(404).json({ message: 'Hub not found' });
    next(err);
  } finally { if (session) await session.endSession(); }
});

router.get('/', async (req, res, next) => {
  try {
    const agents = await DeliveryAgent.find()
      .populate('user', 'name email role')
      .populate('hub', 'name code city')
      .limit(100);
    const agentIds = agents.map(a => a._id);
    const workloadAgg = agentIds.length
      ? await Shipment.aggregate([
          {
            $match: {
              assignedAgent: { $in: agentIds },
              status: { $nin: ['delivered', 'cancelled'] }
            }
          },
          { $group: { _id: '$assignedAgent', count: { $sum: 1 } } }
        ])
      : [];
    const workloadMap = new Map(workloadAgg.map(w => [String(w._id), w.count]));
    res.json(agents.map(a => {
      const doc = a.toObject();
      doc.activeWorkload = workloadMap.get(String(a._id)) || 0;
      return doc;
    }));
  } catch (err) { next(err); }
});

router.patch('/:id', async (req, res, next) => {
  try {
    if (!id.safeParse(req.params.id).success) return res.status(400).json({ message: 'Invalid agent ID' });
    const parsed = z.object({ phone, hub: id, active: z.boolean() }).partial().strict().safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data).length) return res.status(400).json({ message: 'Invalid update' });
    if (parsed.data.hub && !await Hub.exists({ _id: parsed.data.hub, active: true })) {
      return res.status(404).json({ message: 'Hub not found' });
    }
    const agent = await DeliveryAgent.findByIdAndUpdate(
      req.params.id,
      { $set: parsed.data },
      { new: true, runValidators: true }
    );
    if (!agent) return res.status(404).json({ message: 'Agent not found' });
    res.json(agent);
  } catch (err) { next(err); }
});

module.exports = router;
