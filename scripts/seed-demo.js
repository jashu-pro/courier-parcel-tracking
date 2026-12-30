require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../src/models/User');
const Hub = require('../src/models/Hub');
const Shipment = require('../src/models/Shipment');
const TrackingEvent = require('../src/models/TrackingEvent');
const ProofOfDelivery = require('../src/models/ProofOfDelivery');

const DEMO_HUBS = [
  {
    code: 'DEMO-HYD',
    name: 'Hyderabad Central Hub',
    city: 'Hyderabad',
    address: 'Plot 12, Uppal Industrial Area, Hyderabad',
    active: true
  },
  {
    code: 'DEMO-BLR',
    name: 'Bengaluru South Hub',
    city: 'Bengaluru',
    address: '45 Hosur Main Road, Bengaluru',
    active: true
  }
];

const DEMO_SHIPMENTS = [
  {
    trackingNumber: 'CPT-DEMO-01-BOOKED',
    receiverName: 'Ravi Kumar',
    receiverPhone: '9876543210',
    origin: 'Hyderabad',
    destination: 'Vijayawada',
    deliveryAddress: '12-3 MG Road, Vijayawada',
    weightKg: 1.5,
    status: 'booked',
    events: []
  },
  {
    trackingNumber: 'CPT-DEMO-02-TRANSIT',
    receiverName: 'Priya Sharma',
    receiverPhone: '9876543211',
    origin: 'Hyderabad',
    destination: 'Bengaluru',
    deliveryAddress: '28 Indiranagar 100ft Rd, Bengaluru',
    weightKg: 2.2,
    status: 'in_transit',
    events: [
      { status: 'in_transit', location: 'Hyderabad', note: 'Picked up from sender' }
    ]
  },
  {
    trackingNumber: 'CPT-DEMO-03-ATHUB',
    receiverName: 'Arjun Reddy',
    receiverPhone: '9876543212',
    origin: 'Hyderabad',
    destination: 'Chennai',
    deliveryAddress: '19 Anna Salai, Chennai',
    weightKg: 3.0,
    status: 'at_hub',
    events: [
      { status: 'in_transit', location: 'Hyderabad', note: 'Dispatched from origin' },
      { status: 'at_hub', location: 'Hyderabad Central Hub', note: 'Sorted and ready for linehaul' }
    ]
  },
  {
    trackingNumber: 'CPT-DEMO-04-OFD',
    receiverName: 'Sneha Nair',
    receiverPhone: '9876543213',
    origin: 'Hyderabad',
    destination: 'Bengaluru',
    deliveryAddress: '77 Koramangala 4th Block, Bengaluru',
    weightKg: 1.8,
    status: 'out_for_delivery',
    events: [
      { status: 'in_transit', location: 'Hyderabad', note: 'Dispatched from origin' },
      { status: 'at_hub', location: 'Bengaluru South Hub', note: 'Arrived at destination hub' },
      { status: 'out_for_delivery', location: 'Koramangala, Bengaluru', note: 'Assigned for doorstep delivery' }
    ]
  },
  {
    trackingNumber: 'CPT-DEMO-05-DELIVERED',
    receiverName: 'Kiran Verma',
    receiverPhone: '9876543214',
    origin: 'Hyderabad',
    destination: 'Visakhapatnam',
    deliveryAddress: '5 Beach Road, Visakhapatnam',
    weightKg: 2.5,
    status: 'delivered',
    events: [
      { status: 'in_transit', location: 'Hyderabad', note: 'Dispatched from origin' },
      { status: 'at_hub', location: 'Visakhapatnam Hub', note: 'Arrived at destination hub' },
      { status: 'out_for_delivery', location: 'Beach Road, Vizag', note: 'Out with delivery agent' },
      { status: 'delivered', location: 'Beach Road, Vizag', note: 'Handed over to receiver' }
    ],
    proof: {
      receivedBy: 'Kiran Verma',
      note: 'Delivered safely at front door'
    }
  }
];

async function run() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing in .env');
  }

  await mongoose.connect(process.env.MONGODB_URI, {
    dbName: 'courier_tracking_db',
    serverSelectionTimeoutMS: 8000
  });

  const admin = await User.findOne({ role: 'admin' });
  const sender = (await User.findOne({ role: 'sender' })) || admin;

  if (!admin && !sender) {
    throw new Error('No users found. Register an account in the UI first.');
  }

  const actorId = (admin || sender)._id;
  const senderId = sender._id;

  for (const hubData of DEMO_HUBS) {
    await Hub.updateOne(
      { code: hubData.code },
      { $setOnInsert: hubData },
      { upsert: true }
    );
  }

  for (const item of DEMO_SHIPMENTS) {
    let shipment = await Shipment.findOne({ trackingNumber: item.trackingNumber });
    if (shipment) {
      console.log(`Skipped (already exists): ${item.trackingNumber}`);
      continue;
    }

    shipment = await Shipment.create({
      trackingNumber: item.trackingNumber,
      sender: senderId,
      receiverName: item.receiverName,
      receiverPhone: item.receiverPhone,
      origin: item.origin,
      destination: item.destination,
      deliveryAddress: item.deliveryAddress,
      weightKg: item.weightKg,
      status: item.status
    });

    if (item.events.length) {
      await TrackingEvent.insertMany(
        item.events.map((ev) => ({
          shipment: shipment._id,
          status: ev.status,
          location: ev.location,
          note: ev.note,
          actor: actorId
        }))
      );
    }

    if (item.proof) {
      await ProofOfDelivery.create({
        shipment: shipment._id,
        receivedBy: item.proof.receivedBy,
        note: item.proof.note,
        recordedBy: actorId
      });
    }

    console.log(`Created: ${item.trackingNumber} (${item.status})`);
  }

  console.log('\nDone! Seeded 5 simple demo shipments (1 per status) and 2 demo hubs.');
  await mongoose.disconnect();
}

run().catch((err) => {
  console.error('Seed failed:', err.name, err.message);
  process.exit(1);
});
