const mongoose=require('mongoose');

const jobSchema=new mongoose.Schema({
  sender:{type:mongoose.Schema.Types.ObjectId,ref:'User',required:true,index:true},
  status:{type:String,enum:['processing','completed','failed'],default:'processing'},
  totalRows:{type:Number,default:0},
  imported:{type:Number,default:0},
  rejected:{type:Number,default:0},
  rowErrors:[{row:Number,message:String}],
  failureReason:String
},{timestamps:true,collection:'import_jobs'});

module.exports=mongoose.model('ImportJob',jobSchema);
