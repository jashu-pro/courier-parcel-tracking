const express = require('express');
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const multer = require('multer');
const { z } = require('zod');
const Shipment = require('../models/Shipment');
const TrackingEvent = require('../models/TrackingEvent');
const DeliveryAgent = require('../models/DeliveryAgent');
const Hub = require('../models/Hub');
const ProofOfDelivery = require('../models/ProofOfDelivery');
const { authenticate, authorize } = require('../middleware/auth');

const router = express.Router();

const validId = id => /^[0-9a-fA-F]{24}$/.test(id);
const normalizeCity = value => String(value || '').trim().toLowerCase();

const PICKUP_TRANSITIONS = {
  booked: ['picked_up'],
  picked_up: ['in_transit'],
  in_transit: ['reached_hub']
};

const FINAL_TRANSITIONS = {
  reached_hub: ['picked_up_from_hub'],
  at_hub: ['picked_up_from_hub'],
  picked_up_from_hub: ['out_for_delivery'],
  out_for_delivery: ['failed'],
  failed: ['out_for_delivery']
};

const eventSchema = z.object({
  status: z.enum(['picked_up', 'in_transit', 'reached_hub', 'picked_up_from_hub', 'out_for_delivery', 'failed']),
  location: z.string().trim().min(2).max(100),
  note: z.string().trim().max(500).optional(),
  destinationHubId: z.string().regex(/^[0-9a-fA-F]{24}$/).optional()
}).strict();

async function findActiveHubByCity(city, session) {
  const escaped = Array.from(String(city || '').trim())
    .map(c => '\\^$.*+?()[]{}|'.includes(c) ? '\\' + c : c)
    .join('');
  if (!escaped) return null;
  return Hub.findOne({ active: true, city: new RegExp('^' + escaped + '$', 'i') }).session(session || null);
}

async function shipmentFilter(req, session) {
  const filter = { _id: req.params.id };
  if (req.user.role === 'sender') filter.sender = req.user._id;
  if (req.user.role === 'delivery_agent') {
    const agent = await DeliveryAgent.findOne({ user: req.user._id, active: true }).session(session || null);
    if (!agent || !await Hub.exists({ _id: agent.hub, active: true }).session(session || null)) return null;
    filter.assignedAgent = agent._id;
  }
  return filter;
}
exports.shipmentFilter = shipmentFilter;

// Routine tracking updates are restricted to the currently assigned delivery agent.
// Admin assigns agents and monitors shipments, but must not update events on behalf of an agent.
router.post('/shipments/:id/events', authenticate, authorize('delivery_agent'), async (req, res, next) => {
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success || !validId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid tracking event' });
  }

  let session;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      const filter = await shipmentFilter(req, session);
      const s = filter && await Shipment.findOne(filter).session(session);
      if (!s) {
        result = { status: 404, message: 'Assigned shipment not found' };
        return;
      }

      const leg = s.assignmentStage;
      const allowedMap = leg === 'pickup'
        ? PICKUP_TRANSITIONS
        : leg === 'final_delivery'
          ? FINAL_TRANSITIONS
          : {};
      if (!(allowedMap[s.status] || []).includes(parsed.data.status)) {
        result = { status: 409, message: 'Invalid status transition for this assignment leg' };
        return;
      }

      let eventHubId = s.currentHub || null;
      let eventNote = parsed.data.note;

      if (parsed.data.status === 'reached_hub') {
        let destHub = null;
        if (parsed.data.destinationHubId) {
          destHub = await Hub.findOne({ _id: parsed.data.destinationHubId, active: true }).session(session);
          if (!destHub) {
            result = { status: 404, message: 'Destination hub not found' };
            return;
          }
          if (normalizeCity(destHub.city) !== normalizeCity(s.destination)) {
            result = { status: 409, message: `Destination hub must be in ${s.destination}` };
            return;
          }
        } else if (s.destinationHub) {
          destHub = await Hub.findOne({ _id: s.destinationHub, active: true }).session(session);
        }
        if (!destHub) {
          destHub = await findActiveHubByCity(s.destination, session);
        }
        if (!destHub) {
          result = { status: 409, message: `No active destination hub found for ${s.destination}` };
          return;
        }

        eventHubId = destHub._id;
        s.currentHub = destHub._id;
        s.destinationHub = destHub._id;
        s.status = 'reached_hub';
        s.assignmentStage = 'awaiting_final_assignment';

        // Complete pickup leg and release first agent
        const now = new Date();
        for (const entry of s.assignmentHistory) {
          if (entry.leg === 'pickup' && entry.status === 'active') {
            entry.status = 'completed';
            entry.completedAt = now;
          }
        }
        s.assignedAgent = null;

        if (!eventNote) {
          eventNote = `Arrived at ${destHub.name} (${destHub.city}) — awaiting final-delivery assignment (academic simulation).`;
        }
      } else {
        s.status = parsed.data.status;
      }

      await s.save({ session });
      const [event] = await TrackingEvent.create([{
        shipment: s._id,
        status: parsed.data.status,
        location: parsed.data.location,
        ...(eventNote ? { note: eventNote } : {}),
        hub: eventHubId,
        leg,
        actor: req.user._id
      }], { session });

      result = {
        status: 201,
        event,
        shipmentStatus: s.status,
        assignmentStage: s.assignmentStage,
        releasedAgent: parsed.data.status === 'reached_hub'
      };
    });

    if (result.status !== 201) {
      return res.status(result.status).json({ message: result.message });
    }
    res.status(201).json(result.event);
  } catch (err) {
    next(err);
  } finally {
    if (session) await session.endSession();
  }
});

router.get('/shipments/:id/events', authenticate, authorize('admin', 'sender', 'delivery_agent'), async (req, res, next) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid shipment ID' });
    const filter = await shipmentFilter(req);
    if (!filter || !await Shipment.exists(filter)) return res.status(404).json({ message: 'Shipment not found' });
    const events = await TrackingEvent.find({ shipment: req.params.id })
      .sort({ createdAt: 1 })
      .limit(500)
      .populate('hub', 'code name city');
    res.json(events);
  } catch (err) { next(err); }
});

router.get('/tracking/:number', async (req, res, next) => {
  try {
    const s = await Shipment.findOne({ trackingNumber: req.params.number.toUpperCase() })
      .select('trackingNumber status origin destination currentHub destinationHub createdAt updatedAt')
      .populate('currentHub', 'code name city')
      .populate('destinationHub', 'code name city');
    if (!s) return res.status(404).json({ message: 'Tracking number not found' });
    const events = await TrackingEvent.find({ shipment: s._id })
      .sort({ createdAt: 1 })
      .select('status location createdAt -_id')
      .limit(500);
    res.json({
      trackingNumber: s.trackingNumber,
      status: s.status,
      origin: s.origin,
      destination: s.destination,
      currentHub: s.currentHub || null,
      destinationHub: s.destinationHub || null,
      bookedAt: s.createdAt,
      updatedAt: s.updatedAt,
      events
    });
  } catch (err) { next(err); }
});

const PROOF_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'proofs');
const MAX_PROOF_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp']
};

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROOF_PHOTO_BYTES, files: 1, fields: 5 }
});

function maybeUploadProofPhoto(req, res, next) {
  if (req.is('multipart/form-data')) return proofUpload.single('photo')(req, res, next);
  next();
}

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function validateProofPhoto(file) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const allowedExts = ALLOWED_PHOTO_TYPES[file.mimetype];
  if (!allowedExts || !allowedExts.includes(ext)) {
    return { error: 'Only JPG, PNG, and WebP images are allowed' };
  }
  const detected = detectImageType(file.buffer);
  if (!detected || detected.mime !== file.mimetype) {
    return { error: 'Invalid image file content' };
  }
  return {
    mime: detected.mime,
    ext: detected.ext,
    originalName: path.basename(file.originalname || 'proof' + detected.ext).slice(0, 255),
    size: file.size
  };
}

function serializeProof(proof, shipmentId) {
  const doc = proof.toObject ? proof.toObject() : { ...proof };
  delete doc.photoFilename;
  const hasPhoto = Boolean(doc.photoMimeType);
  return {
    ...doc,
    hasPhoto,
    photoUrl: hasPhoto ? `/api/v1/shipments/${shipmentId}/proof/photo` : null
  };
}

// Delivered requires the assigned final-delivery agent AND a valid proof-of-delivery photo.
router.post('/shipments/:id/proof', authenticate, authorize('delivery_agent'), maybeUploadProofPhoto, async (req, res, next) => {
  const rawBody = {
    receivedBy: req.body?.receivedBy,
    location: req.body?.location,
    ...(req.body?.note !== undefined && req.body?.note !== '' ? { note: req.body.note } : {})
  };
  const parsed = z.object({
    receivedBy: z.string().trim().min(2).max(100),
    location: z.string().trim().min(2).max(100),
    note: z.string().trim().max(500).optional()
  }).strict().safeParse(rawBody);
  if (!parsed.success || !validId(req.params.id)) {
    return res.status(400).json({ message: 'Invalid delivery proof details' });
  }

  if (!req.file) {
    return res.status(400).json({ message: 'A valid proof-of-delivery photo (JPG, PNG, or WebP) is required to mark Delivered' });
  }

  const validated = validateProofPhoto(req.file);
  if (validated.error) return res.status(400).json({ message: validated.error });
  const photoMeta = { ...validated, storageFilename: randomUUID() + validated.ext };

  let session;
  let writtenFilePath = null;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      const filter = await shipmentFilter(req, session);
      const s = filter && await Shipment.findOne(filter).session(session);
      if (!s) { result = { status: 404, message: 'Assigned shipment not found' }; return; }
      if (s.assignmentStage !== 'final_delivery' || s.status !== 'out_for_delivery') {
        result = { status: 409, message: 'Shipment must be out for delivery on the final-delivery leg' };
        return;
      }

      if (!writtenFilePath) {
        await fs.promises.mkdir(PROOF_UPLOAD_DIR, { recursive: true });
        writtenFilePath = path.join(PROOF_UPLOAD_DIR, photoMeta.storageFilename);
        await fs.promises.writeFile(writtenFilePath, req.file.buffer);
      }

      const [proof] = await ProofOfDelivery.create([{
        shipment: s._id,
        receivedBy: parsed.data.receivedBy,
        note: parsed.data.note,
        recordedBy: req.user._id,
        photoFilename: photoMeta.storageFilename,
        photoOriginalName: photoMeta.originalName,
        photoMimeType: photoMeta.mime,
        photoSize: photoMeta.size
      }], { session });

      const now = new Date();
      for (const entry of s.assignmentHistory) {
        if (entry.leg === 'final_delivery' && entry.status === 'active') {
          entry.status = 'completed';
          entry.completedAt = now;
        }
      }
      s.status = 'delivered';
      s.assignmentStage = 'completed';
      s.assignedAgent = null; // Release final-delivery agent
      await s.save({ session });

      await TrackingEvent.create([{
        shipment: s._id,
        status: 'delivered',
        location: parsed.data.location,
        ...(parsed.data.note ? { note: parsed.data.note } : {}),
        hub: s.currentHub || null,
        leg: 'final_delivery',
        actor: req.user._id
      }], { session });

      result = { status: 201, proof: serializeProof(proof, s._id) };
    });

    if (result.status !== 201 && writtenFilePath) {
      await fs.promises.unlink(writtenFilePath).catch(() => {});
    }
    res.status(result.status).json(result.proof || { message: result.message });
  } catch (err) {
    if (writtenFilePath) await fs.promises.unlink(writtenFilePath).catch(() => {});
    if (err.code === 11000) return res.status(409).json({ message: 'Delivery proof already exists' });
    next(err);
  } finally {
    if (session) await session.endSession();
  }
});

router.get('/shipments/:id/proof', authenticate, authorize('admin', 'sender', 'delivery_agent'), async (req, res, next) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid shipment ID' });
    const filter = await shipmentFilter(req);
    if (!filter || !await Shipment.exists(filter)) return res.status(404).json({ message: 'Shipment not found' });
    const proof = await ProofOfDelivery.findOne({ shipment: req.params.id });
    if (!proof) return res.status(404).json({ message: 'Proof not found' });
    res.json(serializeProof(proof, req.params.id));
  } catch (err) { next(err); }
});

router.get('/shipments/:id/proof/photo', authenticate, authorize('admin', 'sender', 'delivery_agent'), async (req, res, next) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ message: 'Invalid shipment ID' });
    const filter = await shipmentFilter(req);
    if (!filter || !await Shipment.exists(filter)) return res.status(404).json({ message: 'Shipment not found' });
    const proof = await ProofOfDelivery.findOne({ shipment: req.params.id }).select('+photoFilename');
    if (!proof || !proof.photoFilename || !proof.photoMimeType) {
      return res.status(404).json({ message: 'Proof photo not found' });
    }
    const safeName = path.basename(proof.photoFilename);
    const resolved = path.resolve(PROOF_UPLOAD_DIR, safeName);
    if (!resolved.startsWith(PROOF_UPLOAD_DIR + path.sep)) {
      return res.status(404).json({ message: 'Proof photo not found' });
    }
    try {
      await fs.promises.access(resolved, fs.constants.R_OK);
    } catch {
      return res.status(404).json({ message: 'Proof photo not found' });
    }
    res.setHeader('Content-Type', proof.photoMimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=0, no-store');
    res.setHeader('Content-Disposition', 'inline; filename="' + safeName + '"');
    const stream = fs.createReadStream(resolved);
    stream.on('error', err => {
      if (!res.headersSent) next(err);
      else res.destroy(err);
    });
    stream.pipe(res);
  } catch (err) { next(err); }
});

exports.router = router;
