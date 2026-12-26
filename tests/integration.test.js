require('dotenv').config({quiet:true});
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('crypto');
const mongoose=require('mongoose');
const bcrypt=require('bcrypt');
const User=require('../src/models/User');

test('Courier API: all 25 endpoints and permissions',async()=>{
  const base='http://localhost:'+(process.env.PORT||5002)+'/api/v1';
  const tag=crypto.randomUUID();
  const password=crypto.randomBytes(16).toString('hex');
  let admin;
  let checks=0;
  async function request(path,method='GET',body,token,expected=200){
    const multipart=body instanceof FormData;
    const r=await fetch(base+path,{
      method,
      headers:{...(!multipart?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},
      ...(body?{body:multipart?body:JSON.stringify(body)}:{})
    });
    assert.equal(r.status,expected,method+' '+path);
    checks++;
    return r.json();
  }
  const login=async email=>request('/auth/login','POST',{email,password});
  try{
    const health=await request('/health');
    assert.equal(health.status,'ok');
    await mongoose.connect(process.env.MONGODB_URI,{dbName:'courier_tracking_db'});
    const ae='regression-admin-'+tag+'@example.com';
    admin=await User.create({name:'Test Admin',email:ae,role:'admin',passwordHash:await bcrypt.hash(password,12)});
    const ad=(await login(ae)).token;
    const se='regression-sender-'+tag+'@example.com';
    const sender=await request('/auth/register','POST',{name:'Demo Sender',email:se,password,role:'admin'},null,201);
    assert.equal(sender.role,'sender');
    const logged=await login(se);
    const st=logged.token;
    assert.equal((await request('/auth/me','GET',null,st)).role,'sender');
    await request('/auth/me','GET',null,null,401);
    const rotated=await request('/auth/refresh','POST',{refreshToken:logged.refreshToken});
    assert.notEqual(rotated.refreshToken,logged.refreshToken);
    await request('/auth/refresh','POST',{refreshToken:logged.refreshToken},null,401);

    const hub=await request('/hubs','POST',{code:'R'+tag.slice(0,8),name:'Demo Hub',city:'Hyderabad',address:'Synthetic address'},ad,201);
    await request('/hubs','GET',null,ad);
    await request('/hubs','GET',null,st,403);
    await request('/hubs/'+hub._id,'PATCH',{name:'Updated Hub'},ad);
    const ge='regression-agent-'+tag+'@example.com';
    const agent=await request('/agents','POST',{name:'Demo Agent',email:ge,password,hub:hub._id,phone:'9000000000'},ad,201);
    const agentLogin=await login(ge);
    assert.equal(agentLogin.role,'delivery_agent');
    const at=agentLogin.token;
    await request('/agents','GET',null,ad);
    await request('/agents/'+agent._id,'PATCH',{phone:'9000000001'},ad);

    const booking={receiverName:'Demo Receiver',receiverPhone:'9000000000',origin:'Hyderabad',destination:'Bengaluru',deliveryAddress:'Synthetic address',weightKg:3};
    const s=await request('/shipments','POST',booking,st,201);
    const p='/shipments/'+s._id;
    const list=await request('/shipments?status=booked&limit=1','GET',null,st);
    assert.equal(list.total,1);
    await request(p,'GET',null,st);
    await request(p,'PATCH',{weightKg:4},st);
    await request(p,'PATCH',{status:'delivered'},st,400);
    const other=await request('/shipments','POST',booking,st,201);
    const cancelled=await request('/shipments/'+other._id+'/cancel','PATCH',{},st);
    assert.equal(cancelled.status,'cancelled');
    await request(p+'/assign','PATCH',{agentId:agent._id},st,403);
    await request(p+'/events','POST',{status:'in_transit',location:'Hyderabad'},at,404);
    await request(p+'/assign','PATCH',{agentId:agent._id},ad);
    for(const status of ['in_transit','at_hub','out_for_delivery']){
      await request(p+'/events','POST',{status,location:'Demo City'},at,201);
    }
    await request(p+'/proof','POST',{receivedBy:'Demo Receiver',location:'Demo City'},at,201);
    await request(p+'/proof','GET',null,st);
    const events=await request(p+'/events','GET',null,st);
    assert.equal(events.length,4);
    const tracking=await request('/tracking/'+s.trackingNumber);
    assert.equal(tracking.status,'delivered');
    assert.equal(tracking.receiverPhone,undefined);

    const csv='receiverName,receiverPhone,origin,destination,deliveryAddress,weightKg\nDemo CSV,9000000000,Hyderabad,Bengaluru,Synthetic address,2\nBad,abc,Hyderabad,Bengaluru,Synthetic address,-1';
    const form=new FormData();
    form.append('file',new Blob([csv],{type:'text/csv'}),'sample.csv');
    const job=await request('/shipments/import','POST',form,st,201);
    assert.equal(job.imported,1);
    assert.equal(job.rejected,1);
    await request('/imports/'+job._id,'GET',null,st);
    await request('/hubs/'+hub._id,'DELETE',null,ad);
    console.log('Verified HTTP assertions:',checks);
  }finally{
    if(admin)await User.deleteOne({_id:admin._id});
    await mongoose.disconnect();
  }
});
