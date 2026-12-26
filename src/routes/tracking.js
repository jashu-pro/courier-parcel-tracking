const express = require('express');
const mongoose = require('mongoose');
const { z } = require('zod');
const Shipment = require('../models/Shipment');
const TrackingEvent = require('../models/TrackingEvent');
const DeliveryAgent = require('../models/DeliveryAgent');
const Hub = require('../models/Hub');
const { authenticate, authorize } = require('../middleware/auth');
const router = express.Router();

const validId = id => /^[0-9a-fA-F]{24}$/.test(id);
const transitions = {
  booked: ['in_transit'],
  in_transit: ['at_hub'],
  at_hub: ['in_transit','out_for_delivery'],
  out_for_delivery: ['failed'],
  failed: ['out_for_delivery']
};
const eventSchema = z.object({
  status: z.enum(['in_transit','at_hub','out_for_delivery','failed']),
  location: z.string().trim().min(2).max(100),
  note: z.string().max(500).optional()
}).strict();

async function shipmentFilter(req, session) {
  const filter = { _id: req.params.id };
  if (req.user.role === 'sender') filter.sender = req.user._id;
  if (req.user.role === 'delivery_agent') {
    const agent = await DeliveryAgent.findOne({user:req.user._id,active:true}).session(session || null);
    if (!agent || !await Hub.exists({_id:agent.hub,active:true}).session(session || null)) return null;
    filter.assignedAgent = agent._id;
  }
  return filter;
}
exports.shipmentFilter = shipmentFilter;

router.post('/shipments/:id/events', authenticate, authorize('admin','delivery_agent'), async (req,res,next) => {
  const parsed = eventSchema.safeParse(req.body);
  if (!parsed.success || !validId(req.params.id)) return res.status(400).json({message:'Invalid tracking event'});
  let session;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async()=>{
      const filter = await shipmentFilter(req,session);
      const s = filter && await Shipment.findOne(filter).session(session);
      if (!s) { result={status:404,message:'Shipment not found'}; return; }
      if (!(transitions[s.status] || []).includes(parsed.data.status)) {
        result={status:409,message:'Invalid status transition'}; return;
      }
      s.status=parsed.data.status;
      await s.save({session});
      const [event]=await TrackingEvent.create([{
        shipment:s._id,...parsed.data,actor:req.user._id
      }],{session});
      result={status:201,event};
    });
    res.status(result.status).json(result.event || {message:result.message});
  } catch(err) { next(err); }
  finally { if(session) await session.endSession(); }
});

router.get('/shipments/:id/events', authenticate, authorize('admin','sender','delivery_agent'), async(req,res,next)=>{
  try {
    if(!validId(req.params.id)) return res.status(400).json({message:'Invalid shipment ID'});
    const filter=await shipmentFilter(req);
    if(!filter || !await Shipment.exists(filter)) return res.status(404).json({message:'Shipment not found'});
    res.json(await TrackingEvent.find({shipment:req.params.id}).sort({createdAt:1}).limit(500));
  }catch(err){next(err);}
});

router.get('/tracking/:number', async(req,res,next)=>{
  try {
    const s=await Shipment.findOne({trackingNumber:req.params.number.toUpperCase()}).select('trackingNumber status createdAt updatedAt');
    if(!s) return res.status(404).json({message:'Tracking number not found'});
    const events=await TrackingEvent.find({shipment:s._id}).sort({createdAt:1}).select('status createdAt -_id').limit(500);
    res.json({trackingNumber:s.trackingNumber,status:s.status,bookedAt:s.createdAt,updatedAt:s.updatedAt,events});
  }catch(err){next(err);}
});

exports.router = router;

const ProofOfDelivery=require('../models/ProofOfDelivery');

router.post('/shipments/:id/proof', authenticate, authorize('admin','delivery_agent'), async(req,res,next)=>{
  const parsed=z.object({
    receivedBy:z.string().trim().min(2).max(100),
    location:z.string().trim().min(2).max(100),
    note:z.string().max(500).optional()
  }).strict().safeParse(req.body);
  if(!parsed.success || !validId(req.params.id)) return res.status(400).json({message:'Invalid delivery proof'});
  let session;
  try{
    session=await mongoose.startSession();
    let result;
    await session.withTransaction(async()=>{
      const filter=await shipmentFilter(req,session);
      const s=filter && await Shipment.findOne(filter).session(session);
      if(!s){result={status:404,message:'Shipment not found'};return;}
      if(s.status!=='out_for_delivery'){result={status:409,message:'Shipment not ready for delivery'};return;}
      const [proof]=await ProofOfDelivery.create([{
        shipment:s._id,receivedBy:parsed.data.receivedBy,note:parsed.data.note,recordedBy:req.user._id
      }],{session});
      s.status='delivered';
      await s.save({session});
      await TrackingEvent.create([{
        shipment:s._id,status:'delivered',location:parsed.data.location,actor:req.user._id
      }],{session});
      result={status:201,proof};
    });
    res.status(result.status).json(result.proof || {message:result.message});
  }catch(err){
    if(err.code===11000)return res.status(409).json({message:'Delivery proof already exists'});
    next(err);
  }finally{if(session)await session.endSession();}
});

router.get('/shipments/:id/proof', authenticate, authorize('admin','sender','delivery_agent'), async(req,res,next)=>{
  try{
    if(!validId(req.params.id))return res.status(400).json({message:'Invalid shipment ID'});
    const filter=await shipmentFilter(req);
    if(!filter || !await Shipment.exists(filter))return res.status(404).json({message:'Shipment not found'});
    const proof=await ProofOfDelivery.findOne({shipment:req.params.id});
    if(!proof)return res.status(404).json({message:'Proof not found'});
    res.json(proof);
  }catch(err){next(err);}
});
