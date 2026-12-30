require('dotenv').config({ quiet: true });
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const User = require('../src/models/User');

test('Courier API: full two-agent Hyderabad-to-Chennai handover, RBAC, hub checks, proof photo, and CSV', async () => {
  const origin = process.env.TEST_BASE_URL || ('http://localhost:' + (process.env.PORT || 5002));
  const base = origin + '/api/v1';
  const dbUri = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI;
  const dbName = process.env.TEST_MONGODB_DB_NAME || process.env.MONGODB_DB_NAME || 'courier_tracking_db';
  const tag = crypto.randomUUID().slice(0, 8);
  const password = crypto.randomBytes(16).toString('hex');
  let admin;
  let checks = 0;

  async function request(path, method = 'GET', body, token, expected = 200) {
    const multipart = body instanceof FormData;
    const r = await fetch(base + path, {
      method,
      headers: {
        ...(!multipart ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      },
      ...(body !== undefined ? { body: multipart ? body : JSON.stringify(body) } : {})
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    assert.equal(r.status, expected, `${method} ${path} expected ${expected}, got ${r.status}: ${text}`);
    checks++;
    return json;
  }

  const login = async (email) => request('/auth/login', 'POST', { email, password });

  try {
    const health = await request('/health');
    assert.equal(health.status, 'ok');

    await mongoose.connect(dbUri, { dbName });
    const adminEmail = `admin-${tag}@example.com`;
    admin = await User.create({
      name: 'Test Admin',
      email: adminEmail,
      role: 'admin',
      passwordHash: await bcrypt.hash(password, 12)
    });
    const adminToken = (await login(adminEmail)).token;

    // Sender registration ignores role elevation attempt
    const senderEmail = `sender-${tag}@example.com`;
    const sender = await request('/auth/register', 'POST', {
      name: 'Demo Sender',
      email: senderEmail,
      password,
      role: 'admin'
    }, null, 201);
    assert.equal(sender.role, 'sender');

    const senderLogin = await login(senderEmail);
    const senderToken = senderLogin.token;
    assert.equal((await request('/auth/me', 'GET', undefined, senderToken)).role, 'sender');
    await request('/auth/me', 'GET', undefined, null, 401);

    // Refresh token rotation & replay rejection
    const rotated = await request('/auth/refresh', 'POST', { refreshToken: senderLogin.refreshToken });
    assert.notEqual(rotated.refreshToken, senderLogin.refreshToken);
    await request('/auth/refresh', 'POST', { refreshToken: senderLogin.refreshToken }, null, 401);

    // Create Hyderabad & Chennai hubs
    const hydHub = await request('/hubs', 'POST', {
      code: `HYD-${tag.toUpperCase()}`,
      name: 'Hyderabad Central Hub',
      city: 'Hyderabad',
      address: 'Plot 12, Uppal, Hyderabad'
    }, adminToken, 201);
    const cheHub = await request('/hubs', 'POST', {
      code: `CHE-${tag.toUpperCase()}`,
      name: 'Chennai Guindy Hub',
      city: 'Chennai',
      address: '45 Guindy Industrial Estate, Chennai'
    }, adminToken, 201);

    await request('/hubs', 'GET', undefined, senderToken, 403);
    await request(`/hubs/${hydHub._id}`, 'PATCH', { name: 'Hyderabad Main Hub' }, adminToken);

    // Create Hyderabad pickup agent & Chennai final-delivery agent
    const hydAgentEmail = `hyd-agent-${tag}@example.com`;
    const hydAgent = await request('/agents', 'POST', {
      name: 'HYD Pickup Agent',
      email: hydAgentEmail,
      password,
      hub: hydHub._id,
      phone: '9000000011'
    }, adminToken, 201);
    const hydAgentToken = (await login(hydAgentEmail)).token;

    const cheAgentEmail = `che-agent-${tag}@example.com`;
    const cheAgent = await request('/agents', 'POST', {
      name: 'CHE Delivery Agent',
      email: cheAgentEmail,
      password,
      hub: cheHub._id,
      phone: '9000000022'
    }, adminToken, 201);
    const cheAgentToken = (await login(cheAgentEmail)).token;

    // Sender books Hyderabad -> Chennai shipment
    const booking = {
      receiverName: 'Chennai Receiver',
      receiverPhone: '9876543210',
      origin: 'Hyderabad',
      destination: 'Chennai',
      deliveryAddress: '14 Anna Salai, Chennai',
      weightKg: 3.5
    };
    const shipment = await request('/shipments', 'POST', booking, senderToken, 201);
    const p = `/shipments/${shipment._id}`;
    assert.equal(shipment.status, 'booked');
    assert.equal(shipment.assignmentStage, 'unassigned');
    assert.equal(shipment.destinationHub._id, cheHub._id);

    // Search/filter/pagination & forbidden status edit by sender
    const list = await request('/shipments?status=booked&limit=1', 'GET', undefined, senderToken);
    assert.equal(list.total, 1);
    await request(p, 'PATCH', { weightKg: 4 }, senderToken);
    await request(p, 'PATCH', { status: 'delivered' }, senderToken, 400);

    // Cancel separate shipment
    const other = await request('/shipments', 'POST', booking, senderToken, 201);
    const cancelled = await request(`/shipments/${other._id}/cancel`, 'PATCH', {}, senderToken);
    assert.equal(cancelled.status, 'cancelled');

    // Wrong role & wrong city checks
    await request(`${p}/assign`, 'PATCH', { agentId: hydAgent._id }, senderToken, 403);
    await request(`${p}/assign`, 'PATCH', { agentId: cheAgent._id }, adminToken, 409); // wrong origin city
    await request(`${p}/events`, 'POST', { status: 'picked_up', location: 'Hyderabad' }, hydAgentToken, 404); // unassigned
    await request(`${p}/events`, 'POST', { status: 'picked_up', location: 'Hyderabad' }, adminToken, 403); // admin blocked

    // Admin assigns Hyderabad pickup agent
    const afterPickupAssign = await request(`${p}/assign`, 'PATCH', {
      agentId: hydAgent._id,
      destinationHubId: cheHub._id
    }, adminToken);
    assert.equal(afterPickupAssign.assignmentStage, 'pickup');
    assert.equal(afterPickupAssign.assignedAgent._id, hydAgent._id);

    // Duplicate assignment rejected
    await request(`${p}/assign`, 'PATCH', { agentId: hydAgent._id }, adminToken, 409);

    // Agent 1 sees it under pickupJobs ONLY
    const hydJobs1 = await request('/agents/me/jobs', 'GET', undefined, hydAgentToken);
    assert.equal(hydJobs1.pickupJobs.length, 1);
    assert.equal(hydJobs1.finalDeliveryJobs.length, 0);

    // Invalid transition rejected
    await request(`${p}/events`, 'POST', { status: 'reached_hub', location: 'Chennai' }, hydAgentToken, 409);

    // Agent 1 completes pickup leg: picked_up -> in_transit -> reached_hub
    await request(`${p}/events`, 'POST', { status: 'picked_up', location: 'Hyderabad' }, hydAgentToken, 201);
    await request(`${p}/events`, 'POST', { status: 'in_transit', location: 'Hyderabad Highway' }, hydAgentToken, 201);
    await request(`${p}/events`, 'POST', {
      status: 'reached_hub',
      location: 'Chennai Guindy Hub',
      destinationHubId: cheHub._id
    }, hydAgentToken, 201);

    // Verify Agent 1 released & revoked
    const afterHub = await request(p, 'GET', undefined, adminToken);
    assert.equal(afterHub.status, 'reached_hub');
    assert.equal(afterHub.assignmentStage, 'awaiting_final_assignment');
    assert.equal(afterHub.assignedAgent, null);
    assert.equal(afterHub.currentHub._id, cheHub._id);
    assert.equal(afterHub.assignmentHistory.length, 1);
    assert.equal(afterHub.assignmentHistory[0].status, 'completed');

    const hydJobsAfter = await request('/agents/me/jobs', 'GET', undefined, hydAgentToken);
    assert.equal(hydJobsAfter.totalActive, 0);
    await request(`${p}/events`, 'POST', { status: 'picked_up_from_hub', location: 'Chennai' }, hydAgentToken, 404);
    await request(`${p}/events`, 'GET', undefined, hydAgentToken, 404);

    // Hub overview checks: parcel at Chennai hub ONLY
    const cheOverview = await request(`/hubs/${cheHub._id}/overview`, 'GET', undefined, adminToken);
    assert.equal(cheOverview.pendingAssignments.some(x => x._id === shipment._id), true);
    assert.equal(cheOverview.availableAgents.some(a => a._id === cheAgent._id), true);

    const hydOverview = await request(`/hubs/${hydHub._id}/overview`, 'GET', undefined, adminToken);
    assert.equal(hydOverview.pendingAssignments.some(x => x._id === shipment._id), false);

    // Wrong hub/city agent rejected for final delivery
    await request(`${p}/assign`, 'PATCH', { agentId: hydAgent._id }, adminToken, 409);

    // Admin assigns Chennai final-delivery agent (SAME shipment & tracking number!)
    const afterFinalAssign = await request(`${p}/assign`, 'PATCH', { agentId: cheAgent._id }, adminToken);
    assert.equal(afterFinalAssign.trackingNumber, shipment.trackingNumber);
    assert.equal(afterFinalAssign.assignmentStage, 'final_delivery');
    assert.equal(afterFinalAssign.assignedAgent._id, cheAgent._id);
    assert.equal(afterFinalAssign.assignmentHistory.length, 2);

    // Agent 2 sees it under finalDeliveryJobs
    const cheJobs1 = await request('/agents/me/jobs', 'GET', undefined, cheAgentToken);
    assert.equal(cheJobs1.pickupJobs.length, 0);
    assert.equal(cheJobs1.finalDeliveryJobs.length, 1);

    // Agent 2 updates picked_up_from_hub -> out_for_delivery
    await request(`${p}/events`, 'POST', { status: 'picked_up_from_hub', location: 'Chennai Guindy Hub' }, cheAgentToken, 201);
    await request(`${p}/events`, 'POST', { status: 'out_for_delivery', location: 'Anna Salai, Chennai' }, cheAgentToken, 201);

    // Admin blocked from uploading proof
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const adminProofForm = new FormData();
    adminProofForm.append('receivedBy', 'Chennai Receiver');
    adminProofForm.append('location', 'Anna Salai, Chennai');
    adminProofForm.append('photo', new Blob([pngBytes], { type: 'image/png' }), 'delivery.png');
    await request(`${p}/proof`, 'POST', adminProofForm, adminToken, 403);

    // Missing photo rejected
    await request(`${p}/proof`, 'POST', {
      receivedBy: 'Chennai Receiver',
      location: 'Anna Salai, Chennai'
    }, cheAgentToken, 400);

    // Fake image content rejected & shipment stays out_for_delivery
    const badProofForm = new FormData();
    badProofForm.append('receivedBy', 'Chennai Receiver');
    badProofForm.append('location', 'Anna Salai, Chennai');
    badProofForm.append('photo', new Blob(['not a real png'], { type: 'image/png' }), 'fake.png');
    await request(`${p}/proof`, 'POST', badProofForm, cheAgentToken, 400);
    assert.equal((await request(p, 'GET', undefined, senderToken)).status, 'out_for_delivery');

    // Valid proof upload marks Delivered & releases Agent 2
    const proofForm = new FormData();
    proofForm.append('receivedBy', 'Chennai Receiver');
    proofForm.append('location', 'Anna Salai, Chennai');
    proofForm.append('note', 'Signed by receiver');
    proofForm.append('photo', new Blob([pngBytes], { type: 'image/png' }), 'delivery.png');
    const createdProof = await request(`${p}/proof`, 'POST', proofForm, cheAgentToken, 201);
    assert.equal(createdProof.hasPhoto, true);
    assert.equal(createdProof.photoFilename, undefined);

    const finalShipment = await request(p, 'GET', undefined, adminToken);
    assert.equal(finalShipment.status, 'delivered');
    assert.equal(finalShipment.assignmentStage, 'completed');
    assert.equal(finalShipment.assignedAgent, null);
    assert.equal(finalShipment.assignmentHistory.length, 2);
    assert.equal(finalShipment.assignmentHistory.every(h => h.status === 'completed'), true);

    const cheJobsAfter = await request('/agents/me/jobs', 'GET', undefined, cheAgentToken);
    assert.equal(cheJobsAfter.totalActive, 0);

    // Authorized photo retrieval works; unauthenticated & /uploads blocked; Agent 1 blocked
    const photoRes = await fetch(base + `${p}/proof/photo`, { headers: { Authorization: 'Bearer ' + senderToken } });
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers.get('content-type'), 'image/png');
    assert.equal(photoRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Buffer.from(await photoRes.arrayBuffer()).equals(pngBytes), true);
    checks++;

    assert.equal((await fetch(base + `${p}/proof/photo`)).status, 401);
    assert.equal((await fetch(base + `${p}/proof/photo`, { headers: { Authorization: 'Bearer ' + hydAgentToken } })).status, 404);
    assert.equal((await fetch(origin + '/uploads/proofs/test.png')).status, 404);
    checks += 3;

    // Events & public tracking (no PII leak)
    const events = await request(`${p}/events`, 'GET', undefined, senderToken);
    assert.equal(events.length, 6);
    const tracking = await request(`/tracking/${shipment.trackingNumber}`);
    assert.equal(tracking.status, 'delivered');
    assert.equal(tracking.receiverPhone, undefined);

    // CSV bulk import (1 valid, 1 invalid)
    const csv = 'receiverName,receiverPhone,origin,destination,deliveryAddress,weightKg\nDemo CSV,9000000000,Hyderabad,Chennai,Synthetic address,2\nBad,abc,Hyderabad,Chennai,Synthetic address,-1';
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'sample.csv');
    const job = await request('/shipments/import', 'POST', form, senderToken, 201);
    assert.equal(job.imported, 1);
    assert.equal(job.rejected, 1);
    await request(`/imports/${job._id}`, 'GET', undefined, senderToken);

    await request(`/hubs/${hydHub._id}`, 'DELETE', undefined, adminToken);
    console.log('Verified HTTP assertions:', checks);
  } finally {
    if (admin) await User.deleteOne({ _id: admin._id });
    await mongoose.disconnect();
  }
});
