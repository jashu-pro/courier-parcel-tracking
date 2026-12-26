const { randomUUID } = require('crypto');
const { z } = require('zod');
const Shipment = require('../models/Shipment');

const booking = z.object({
  receiverName: z.string().trim().min(2).max(100),
  receiverPhone: z.string().regex(/^\+?[0-9]{7,15}$/),
  origin: z.string().trim().min(2).max(100),
  destination: z.string().trim().min(2).max(100),
  deliveryAddress: z.string().trim().min(5).max(500),
  weightKg: z.number().positive().max(1000)
});

const ownerFilter = req => req.user.role === 'admin' ? {} : { sender: req.user._id };

exports.create = async (req, res, next) => {
  try {
    const result = booking.safeParse(req.body);
    if (!result.success) return res.status(400).json({ message: 'Invalid shipment details' });
    const shipment = await Shipment.create({
      ...result.data,
      sender: req.user._id,
      trackingNumber: 'CPT-' + randomUUID().replace(/-/g, '').toUpperCase(),
      status: 'booked'
    });
    res.status(201).json(shipment);
  } catch (err) { next(err); }
};

exports.list = async (req, res, next) => {
  try {
    const shipments = await Shipment.find(ownerFilter(req)).sort({ createdAt: -1 }).limit(100);
    res.json(shipments);
  } catch (err) { next(err); }
};

exports.getOne = async (req, res, next) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) return res.status(400).json({ message: 'Invalid shipment ID' });
    const shipment = await Shipment.findOne({ ...ownerFilter(req), _id: req.params.id });
    if (!shipment) return res.status(404).json({ message: 'Shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
      return res.status(400).json({ message: 'Invalid shipment ID' });
    }
    const result = booking.partial().strict().safeParse(req.body);
    if (!result.success || !Object.keys(result.data).length) {
      return res.status(400).json({ message: 'Invalid update details' });
    }
    const shipment = await Shipment.findOneAndUpdate(
      { ...ownerFilter(req), _id: req.params.id, status: 'booked' },
      { $set: result.data },
      { new: true, runValidators: true }
    );
    if (!shipment) return res.status(404).json({ message: 'Editable shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.cancel = async (req, res, next) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
      return res.status(400).json({ message: 'Invalid shipment ID' });
    }
    const shipment = await Shipment.findOneAndUpdate(
      { ...ownerFilter(req), _id: req.params.id, status: 'booked' },
      { $set: { status: 'cancelled' } },
      { new: true, runValidators: true }
    );
    if (!shipment) return res.status(404).json({ message: 'Cancellable shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.assign = async (req,res,next) => {
  try {
    const id = z.string().regex(/^[0-9a-fA-F]{24}$/);
    const parsed = z.object({agentId:id}).strict().safeParse(req.body);
    if (!parsed.success || !id.safeParse(req.params.id).success) return res.status(400).json({message:'Invalid IDs'});
    const DeliveryAgent = require('../models/DeliveryAgent');
    const Hub = require('../models/Hub');
    const agent = await DeliveryAgent.findOne({_id:parsed.data.agentId,active:true});
    if (!agent || !await Hub.exists({_id:agent.hub,active:true})) return res.status(404).json({message:'Active agent or hub not found'});
    const shipment = await Shipment.findOneAndUpdate(
      {_id:req.params.id,status:{$in:['booked','in_transit','at_hub']}},
      {$set:{assignedAgent:agent._id}}, {new:true,runValidators:true}
    );
    if (!shipment) return res.status(404).json({message:'Assignable shipment not found'});
    res.json(shipment);
  } catch (err) { next(err); }
};
