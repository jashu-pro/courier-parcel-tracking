const AuditLog=require('../models/AuditLog');

module.exports=(req,res,next)=>{
  if(['POST','PATCH','DELETE','PUT'].includes(req.method)){
    res.on('finish',()=>{
      AuditLog.create({
        actor:req.user?._id,
        method:req.method,
        route:String(req.route?.path || 'unmatched'),
        statusCode:res.statusCode
      }).catch(()=>console.error('Audit logging failed'));
    });
  }
  next();
};
