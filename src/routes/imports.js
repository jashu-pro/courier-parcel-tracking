const express=require('express');
const multer=require('multer');
const csv=require('csv-parser');
const fs=require('fs');
const os=require('os');
const {pipeline}=require('stream/promises');
const {randomUUID}=require('crypto');
const {z}=require('zod');
const Shipment=require('../models/Shipment');
const ImportJob=require('../models/ImportJob');
const {authenticate,authorize}=require('../middleware/auth');
const router=express.Router();
const upload=multer({dest:os.tmpdir(),limits:{fileSize:5*1024*1024,files:1,fields:0,parts:2}});
const columns=['receiverName','receiverPhone','origin','destination','deliveryAddress','weightKg'];

const rowSchema=z.object({
  receiverName:z.string().trim().min(2).max(100),
  receiverPhone:z.string().trim().regex(/^\+?[0-9]{7,15}$/),
  origin:z.string().trim().min(2).max(100),
  destination:z.string().trim().min(2).max(100),
  deliveryAddress:z.string().trim().min(5).max(500),
  weightKg:z.coerce.number().positive().max(1000)
}).strict();

router.post('/shipments/import',authenticate,authorize('sender'),upload.single('file'),async(req,res,next)=>{
  if(!req.file)return res.status(400).json({message:'CSV file is required'});
  let job;
  const stats={totalRows:0,imported:0,rejected:0,rowErrors:[]};
  let batch=[];
  try{
    job=await ImportJob.create({sender:req.user._id});
    if(!req.file.originalname.toLowerCase().endsWith('.csv'))throw Error('Only CSV files are allowed');
    let headerOK=false;
    const parser=csv({strict:true,maxRowBytes:65536,mapHeaders:({header})=>header.replace(/^\uFEFF/,'').trim()});
    parser.on('headers',headers=>{
      headerOK=headers.length===columns.length && new Set(headers).size===columns.length && columns.every(c=>headers.includes(c));
    });
    async function flush(){
      if(!batch.length)return;
      const inserted=await Shipment.insertMany(batch,{ordered:true});
      stats.imported+=inserted.length;
      batch=[];
      await ImportJob.findByIdAndUpdate(job._id,{$set:stats});
    }
    await pipeline(fs.createReadStream(req.file.path),parser,async source=>{
      for await(const row of source){
        if(!headerOK)throw Error('Invalid CSV columns');
        if(stats.totalRows>=5000)throw Error('Maximum 5000 rows per upload');
        stats.totalRows++;
        const parsed=rowSchema.safeParse(row);
        if(!parsed.success){
          stats.rejected++;
          if(stats.rowErrors.length<100)stats.rowErrors.push({row:stats.totalRows+1,message:'Invalid shipment details'});
          continue;
        }
        batch.push({...parsed.data,sender:req.user._id,importJob:job._id,status:'booked',trackingNumber:'CPT-'+randomUUID().replace(/-/g,'').toUpperCase()});
        if(batch.length>=100)await flush();
      }
      if(!headerOK)throw Error('Invalid CSV columns');
      await flush();
    });
    const result=await ImportJob.findByIdAndUpdate(job._id,{$set:{...stats,status:'completed'}},{new:true});
    res.status(201).json(result);
  }catch(err){
    if(!job)return next(err);
    stats.imported=await Shipment.countDocuments({importJob:job._id});
    const result=await ImportJob.findByIdAndUpdate(job._id,{$set:{...stats,status:'failed',failureReason:'Import stopped. Previously imported rows are retained.'}},{new:true});
    res.status(422).json(result);
  }finally{
    await fs.promises.unlink(req.file.path).catch(()=>{});
  }
});

router.get('/imports/:id',authenticate,authorize('sender','admin'),async(req,res,next)=>{
  try{
    if(!/^[0-9a-fA-F]{24}$/.test(req.params.id))return res.status(400).json({message:'Invalid job ID'});
    const filter={_id:req.params.id,...(req.user.role==='sender'?{sender:req.user._id}:{})};
    const job=await ImportJob.findOne(filter);
    if(!job)return res.status(404).json({message:'Import job not found'});
    res.json(job);
  }catch(err){next(err);}
});

module.exports=router;
