require('dotenv').config();
const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const AuditLog=require('./src/models/AuditLog');
const audit=require('./src/middleware/audit');
const User = require('./src/models/User');
const Shipment = require('./src/models/Shipment');
const shipmentRoutes = require('./src/routes/shipments');
const Hub = require('./src/models/Hub');
const DeliveryAgent = require('./src/models/DeliveryAgent');
const hubRoutes = require('./src/routes/hubs');
const agentRoutes = require('./src/routes/agents');
const TrackingEvent = require('./src/models/TrackingEvent');
const ProofOfDelivery = require('./src/models/ProofOfDelivery');
const trackingRoutes = require('./src/routes/tracking').router;
const ImportJob = require('./src/models/ImportJob');
const importRoutes = require('./src/routes/imports');
const authRoutes = require('./src/routes/auth');

const app = express();
const PORT = process.env.PORT || 5002;

app.use(helmet());
app.use(audit);
app.use(rateLimit({windowMs:60*1000,limit:300,standardHeaders:true,legacyHeaders:false}));
app.use('/api/v1/auth',rateLimit({windowMs:15*60*1000,limit:60,standardHeaders:true,legacyHeaders:false}));
app.use(express.json({ limit: '100kb' }));
app.use('/uploads', (req, res) => res.status(404).json({ message: 'Not found' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/v1/health', (req, res) => {
  const connected = mongoose.connection.readyState === 1;
  res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'error',
    database: connected ? 'connected' : 'disconnected'
  });
});

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/hubs', hubRoutes);
app.use('/api/v1/agents', agentRoutes);
app.use('/api/v1', trackingRoutes);
app.use('/api/v1', importRoutes);
app.use('/api/v1/shipments', shipmentRoutes);

app.use((err, req, res, next) => {
  if(err.name==='MulterError') return res.status(err.code==='LIMIT_FILE_SIZE'?413:400).json({message:'Invalid or oversized upload'});
  console.error(err.name);
  res.status(err.status === 400 ? 400 : 500).json({ message: err.status === 400 ? 'Invalid request' : 'Internal server error' });
});

async function start() {
  try {
    if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET missing');
    const dbName = process.env.MONGODB_DB_NAME || 'courier_tracking_db';
    await mongoose.connect(process.env.MONGODB_URI, { dbName });
    await User.init();
    await Shipment.init();
    await Hub.init();
    await DeliveryAgent.init();
    await TrackingEvent.init();
    await ProofOfDelivery.init();
    await ImportJob.init();
    await AuditLog.init();
    console.log('MongoDB connected successfully');
    app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
  } catch (err) {
    console.error('Startup failed:', err.name, err.message);
    process.exit(1);
  }
}
start();
