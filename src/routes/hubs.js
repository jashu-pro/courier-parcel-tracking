const express = require('express');
const { z } = require('zod');
const Hub = require('../models/Hub');
const Shipment = require('../models/Shipment');
const DeliveryAgent = require('../models/DeliveryAgent');
const { authenticate, authorize } = require('../middleware/auth');
const router = express.Router();

const objectId = /^[0-9a-fA-F]{24}$/;
const schema = z.object({
  code: z.string().trim().min(2).max(20),
  name: z.string().trim().min(2).max(100),
  city: z.string().trim().min(2).max(100),
  address: z.string().trim().min(5).max(500)
}).strict();

router.use(authenticate, authorize('admin'));

router.post('/', async (req, res, next) => {
  try {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Invalid hub details' });
    res.status(201).json(await Hub.create(parsed.data));
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Hub code already exists' });
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try { res.json(await Hub.find({ active: true }).sort({ name: 1 }).limit(100)); }
  catch (err) { next(err); }
});

router.get('/:id/overview', async (req, res, next) => {
  try {
    if (!objectId.test(req.params.id)) return res.status(400).json({ message: 'Invalid hub ID' });
    const hub = await Hub.findOne({ _id: req.params.id, active: true });
    if (!hub) return res.status(404).json({ message: 'Hub not found' });

    const [currentParcels, agents] = await Promise.all([
      Shipment.find({
        currentHub: hub._id,
        status: { $in: ['booked', 'picked_up', 'in_transit', 'reached_hub', 'at_hub', 'picked_up_from_hub', 'out_for_delivery', 'failed'] }
      })
        .sort({ updatedAt: -1 })
        .limit(200)
        .populate('currentHub', 'code name city')
        .populate('destinationHub', 'code name city')
        .populate({
          path: 'assignedAgent',
          select: 'phone hub user',
          populate: { path: 'user', select: 'name email' }
        }),
      DeliveryAgent.find({ hub: hub._id, active: true })
        .populate('user', 'name email role')
        .populate('hub', 'code name city')
        .limit(100)
    ]);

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

    const agentsWithWorkload = agents.map(a => {
      const doc = a.toObject();
      doc.activeWorkload = workloadMap.get(String(a._id)) || 0;
      return doc;
    });

    const pendingAssignments = currentParcels.filter(
      p => (p.status === 'reached_hub' || p.status === 'at_hub') && p.assignmentStage === 'awaiting_final_assignment'
    );
    const availableAgents = agentsWithWorkload.filter(a => a.activeWorkload === 0);

    res.json({
      hub,
      currentParcels,
      pendingAssignments,
      agents: agentsWithWorkload,
      availableAgents
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', async (req, res, next) => {
  try {
    if (!objectId.test(req.params.id)) return res.status(400).json({ message: 'Invalid hub ID' });
    const parsed = schema.partial().safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data).length) return res.status(400).json({ message: 'Invalid details' });
    const hub = await Hub.findOneAndUpdate({ _id: req.params.id, active: true }, { $set: parsed.data }, { new: true, runValidators: true });
    if (!hub) return res.status(404).json({ message: 'Hub not found' });
    res.json(hub);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Hub code already exists' });
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!objectId.test(req.params.id)) return res.status(400).json({ message: 'Invalid hub ID' });
    const hub = await Hub.findOneAndUpdate({ _id: req.params.id, active: true }, { $set: { active: false } }, { new: true });
    if (!hub) return res.status(404).json({ message: 'Hub not found' });
    res.json({ message: 'Hub deactivated' });
  } catch (err) { next(err); }
});

module.exports = router;
