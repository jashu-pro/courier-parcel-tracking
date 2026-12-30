const { randomUUID } = require('crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const Shipment = require('../models/Shipment');
const Hub = require('../models/Hub');
const DeliveryAgent = require('../models/DeliveryAgent');

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/);
const normalizeCity = value => String(value || '').trim().toLowerCase();

const booking = z.object({
  receiverName: z.string().trim().min(2).max(100),
  receiverPhone: z.string().regex(/^\+?[0-9]{7,15}$/),
  origin: z.string().trim().min(2).max(100),
  destination: z.string().trim().min(2).max(100),
  deliveryAddress: z.string().trim().min(5).max(500),
  weightKg: z.number().positive().max(1000)
});

const ownerFilter = req => req.user.role === 'admin' ? {} : { sender: req.user._id };

async function findActiveHubByCity(city, session) {
  const escaped = Array.from(String(city || '').trim())
    .map(c => '\\^$.*+?()[]{}|'.includes(c) ? '\\' + c : c)
    .join('');
  if (!escaped) return null;
  return Hub.findOne({ active: true, city: new RegExp('^' + escaped + '$', 'i') }).session(session || null);
}

function populateShipment(query) {
  return query
    .populate('currentHub', 'code name city address')
    .populate('destinationHub', 'code name city address')
    .populate({
      path: 'assignedAgent',
      select: 'phone hub active user',
      populate: [
        { path: 'user', select: 'name email' },
        { path: 'hub', select: 'code name city' }
      ]
    })
    .populate({
      path: 'assignmentHistory.agent',
      select: 'phone user',
      populate: { path: 'user', select: 'name email' }
    })
    .populate('assignmentHistory.hub', 'code name city')
    .populate('assignmentHistory.assignedBy', 'name email role');
}

exports.create = async (req, res, next) => {
  try {
    const result = booking.safeParse(req.body);
    if (!result.success) return res.status(400).json({ message: 'Invalid shipment details' });
    const [originHub, destHub] = await Promise.all([
      findActiveHubByCity(result.data.origin),
      findActiveHubByCity(result.data.destination)
    ]);
    const shipment = await Shipment.create({
      ...result.data,
      sender: req.user._id,
      trackingNumber: 'CPT-' + randomUUID().replace(/-/g, '').toUpperCase(),
      status: 'booked',
      assignmentStage: 'unassigned',
      currentHub: originHub ? originHub._id : null,
      destinationHub: destHub ? destHub._id : null
    });
    res.status(201).json(await populateShipment(Shipment.findById(shipment._id)));
  } catch (err) { next(err); }
};

exports.list = async (req, res, next) => {
  try {
    const shipments = await populateShipment(
      Shipment.find(ownerFilter(req)).sort({ createdAt: -1 }).limit(100)
    );
    res.json(shipments);
  } catch (err) { next(err); }
};

exports.getOne = async (req, res, next) => {
  try {
    if (!objectId.safeParse(req.params.id).success) {
      return res.status(400).json({ message: 'Invalid shipment ID' });
    }
    const shipment = await populateShipment(
      Shipment.findOne({ ...ownerFilter(req), _id: req.params.id })
    );
    if (!shipment) return res.status(404).json({ message: 'Shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    if (!objectId.safeParse(req.params.id).success) {
      return res.status(400).json({ message: 'Invalid shipment ID' });
    }
    const result = booking.partial().strict().safeParse(req.body);
    if (!result.success || !Object.keys(result.data).length) {
      return res.status(400).json({ message: 'Invalid update details' });
    }
    const updateFields = { ...result.data };
    if (result.data.origin) {
      const originHub = await findActiveHubByCity(result.data.origin);
      updateFields.currentHub = originHub ? originHub._id : null;
    }
    if (result.data.destination) {
      const destHub = await findActiveHubByCity(result.data.destination);
      updateFields.destinationHub = destHub ? destHub._id : null;
    }
    const shipment = await populateShipment(
      Shipment.findOneAndUpdate(
        { ...ownerFilter(req), _id: req.params.id, status: 'booked', assignmentStage: 'unassigned' },
        { $set: updateFields },
        { new: true, runValidators: true }
      )
    );
    if (!shipment) return res.status(404).json({ message: 'Editable shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.cancel = async (req, res, next) => {
  try {
    if (!objectId.safeParse(req.params.id).success) {
      return res.status(400).json({ message: 'Invalid shipment ID' });
    }
    const shipment = await populateShipment(
      Shipment.findOneAndUpdate(
        { ...ownerFilter(req), _id: req.params.id, status: 'booked' },
        { $set: { status: 'cancelled', assignedAgent: null, assignmentStage: 'cancelled' } },
        { new: true, runValidators: true }
      )
    );
    if (!shipment) return res.status(404).json({ message: 'Cancellable shipment not found' });
    res.json(shipment);
  } catch (err) { next(err); }
};

exports.assign = async (req, res, next) => {
  const parsed = z.object({
    agentId: objectId,
    destinationHubId: objectId.optional()
  }).strict().safeParse(req.body);
  if (!parsed.success || !objectId.safeParse(req.params.id).success) {
    return res.status(400).json({ message: 'Invalid assignment IDs' });
  }

  let session;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      const shipment = await Shipment.findById(req.params.id).session(session);
      if (!shipment) {
        result = { status: 404, message: 'Shipment not found' };
        return;
      }

      const agent = await DeliveryAgent.findOne({ _id: parsed.data.agentId, active: true }).session(session);
      if (!agent) {
        result = { status: 404, message: 'Active delivery agent not found' };
        return;
      }

      const agentHub = await Hub.findOne({ _id: agent.hub, active: true }).session(session);
      if (!agentHub) {
        result = { status: 404, message: 'Active hub for agent not found' };
        return;
      }

      // Prevent duplicate active assignment
      const hasActiveLeg =
        Boolean(shipment.assignedAgent) ||
        shipment.assignmentHistory.some(entry => entry.status === 'active');
      if (hasActiveLeg) {
        result = { status: 409, message: 'Shipment already has an active agent assignment' };
        return;
      }

      let leg;
      let destHubId = shipment.destinationHub;

      if (shipment.status === 'booked') {
        leg = 'pickup';
        if (normalizeCity(agentHub.city) !== normalizeCity(shipment.origin)) {
          result = {
            status: 409,
            message: `Pickup agent must belong to an active hub in ${shipment.origin}`
          };
          return;
        }
        if (parsed.data.destinationHubId) {
          const requestedDestHub = await Hub.findOne({
            _id: parsed.data.destinationHubId,
            active: true
          }).session(session);
          if (!requestedDestHub) {
            result = { status: 404, message: 'Selected destination hub not found' };
            return;
          }
          if (normalizeCity(requestedDestHub.city) !== normalizeCity(shipment.destination)) {
            result = {
              status: 409,
              message: `Destination hub must be in ${shipment.destination}`
            };
            return;
          }
          destHubId = requestedDestHub._id;
        } else if (!destHubId) {
          const autoDestHub = await findActiveHubByCity(shipment.destination, session);
          if (autoDestHub) destHubId = autoDestHub._id;
        }
        shipment.currentHub = agentHub._id;
        shipment.destinationHub = destHubId || null;
        shipment.assignmentStage = 'pickup';
      } else if (shipment.status === 'reached_hub' || shipment.status === 'at_hub') {
        leg = 'final_delivery';
        if (normalizeCity(agentHub.city) !== normalizeCity(shipment.destination)) {
          result = {
            status: 409,
            message: `Final-delivery agent must belong to an active hub in ${shipment.destination}`
          };
          return;
        }
        if (shipment.currentHub && String(shipment.currentHub) !== String(agentHub._id)) {
          result = {
            status: 409,
            message: 'Final-delivery agent must belong to the hub where the parcel is currently held'
          };
          return;
        }
        shipment.currentHub = agentHub._id;
        shipment.destinationHub = agentHub._id;
        shipment.assignmentStage = 'final_delivery';
      } else {
        result = {
          status: 409,
          message: 'Shipment is not in an assignable state'
        };
        return;
      }

      shipment.assignedAgent = agent._id;
      shipment.assignmentHistory.push({
        leg,
        agent: agent._id,
        hub: agentHub._id,
        assignedBy: req.user._id,
        assignedAt: new Date(),
        status: 'active'
      });

      await shipment.save({ session });
      result = { status: 200, id: shipment._id };
    });

    if (result.status !== 200) {
      return res.status(result.status).json({ message: result.message });
    }
    res.json(await populateShipment(Shipment.findById(result.id)));
  } catch (err) {
    next(err);
  } finally {
    if (session) await session.endSession();
  }
};
