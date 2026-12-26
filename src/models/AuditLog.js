const mongoose=require('mongoose');
const schema=new mongoose.Schema({
  actor:{type:mongoose.Schema.Types.ObjectId,ref:'User'},
  method:{type:String,required:true},
  route:{type:String,required:true},
  statusCode:{type:Number,required:true}
},{timestamps:true,collection:'audit_logs'});
schema.index({createdAt:1},{expireAfterSeconds:90*24*60*60});
module.exports=mongoose.model('AuditLog',schema);
