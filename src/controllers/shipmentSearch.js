const { z } = require('zod');
const Shipment = require('../models/Shipment');

const querySchema=z.object({
  q:z.string().trim().max(100).optional(),
  status:z.enum([
    'booked',
    'picked_up',
    'in_transit',
    'reached_hub',
    'at_hub',
    'picked_up_from_hub',
    'out_for_delivery',
    'delivered',
    'cancelled',
    'failed'
  ]).optional(),
  origin:z.string().trim().max(100).optional(),
  destination:z.string().trim().max(100).optional(),
  from:z.string().datetime().optional(),
  to:z.string().datetime().optional(),
  page:z.coerce.number().int().min(1).max(10000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(20),
  sort:z.enum(['createdAt','updatedAt','weightKg']).default('createdAt'),
  order:z.enum(['asc','desc']).default('desc')
}).strict();

const literal=value=>new RegExp(Array.from(value).map(c=>'\\^$.*+?()[]{}|'.includes(c)?'\\'+c:c).join(''),'i');

exports.list=async(req,res,next)=>{
  try{
    const parsed=querySchema.safeParse(req.query);
    if(!parsed.success)return res.status(400).json({message:'Invalid search query'});
    const {q,status,origin,destination,from,to,page,limit,sort,order}=parsed.data;
    if(from && to && new Date(from)>new Date(to))return res.status(400).json({message:'Invalid date range'});
    const filter=req.user.role==='admin'?{}:{sender:req.user._id};
    if(status)filter.status=status;
    if(origin)filter.origin=literal(origin);
    if(destination)filter.destination=literal(destination);
    if(q)filter.$or=[{trackingNumber:literal(q)},{receiverName:literal(q)}];
    if(from||to)filter.createdAt={...(from?{$gte:new Date(from)}:{}),...(to?{$lte:new Date(to)}:{})};
    const direction=order==='asc'?1:-1;
    const [items,total]=await Promise.all([
      Shipment.find(filter)
        .sort({[sort]:direction,_id:direction})
        .skip((page-1)*limit)
        .limit(limit)
        .populate('currentHub','code name city')
        .populate('destinationHub','code name city')
        .populate({
          path:'assignedAgent',
          select:'phone hub user',
          populate:[
            {path:'user',select:'name email'},
            {path:'hub',select:'code name city'}
          ]
        }),
      Shipment.countDocuments(filter)
    ]);
    res.json({items,total,page,limit,totalPages:Math.ceil(total/limit)});
  }catch(err){next(err);}
};
