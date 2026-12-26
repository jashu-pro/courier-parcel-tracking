const express = require('express');
const { z } = require('zod');
const Hub = require('../models/Hub');
const { authenticate, authorize } = require('../middleware/auth');
const router = express.Router();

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

router.patch('/:id', async (req, res, next) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) return res.status(400).json({message:'Invalid hub ID'});
    const parsed = schema.partial().safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data).length) return res.status(400).json({message:'Invalid details'});
    const hub = await Hub.findOneAndUpdate({_id:req.params.id,active:true},{$set:parsed.data},{new:true,runValidators:true});
    if (!hub) return res.status(404).json({message:'Hub not found'});
    res.json(hub);
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({message:'Hub code already exists'});
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) return res.status(400).json({message:'Invalid hub ID'});
    const hub = await Hub.findOneAndUpdate({_id:req.params.id,active:true},{$set:{active:false}},{new:true});
    if (!hub) return res.status(404).json({message:'Hub not found'});
    res.json({message:'Hub deactivated'});
  } catch (err) { next(err); }
});

module.exports = router;
