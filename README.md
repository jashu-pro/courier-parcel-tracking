# Courier Parcel Tracking System — LG-2

A Node.js and Express REST API with MongoDB Atlas, JWT authentication,
role-based authorization, shipment booking and tracking, delivery proof,
CSV bulk booking, and advanced queries.

## Setup
1. Run npm install.
2. Copy .env.example to .env and enter your own Atlas URI and JWT secret.
3. Generate a secret using Node's crypto.randomBytes(32).
4. Run npm start.
5. Open http://localhost:5002/api/v1/health.

Never share or commit .env. The actual database password stays local.

## Roles
- Sender: register, book parcels, view own shipments, edit/cancel booked parcels, bulk import.
- Admin: manage hubs, agents, assignments and shipment tracking.
- Delivery agent: update assigned shipments and record delivery proof.

## 25 REST endpoints
All paths start with /api/v1.

| Method | Route | Access |
|---|---|---|
| GET | /health | Public |
| POST | /auth/register | Public (sender only) |
| POST | /auth/login | Public |
| GET | /auth/me | Authenticated |
| POST | /auth/refresh | Refresh token |
| POST | /shipments | Sender |
| GET | /shipments | Sender/Admin |
| GET | /shipments/:id | Sender/Admin |
| PATCH | /shipments/:id | Sender/Admin |
| PATCH | /shipments/:id/cancel | Sender/Admin |
| PATCH | /shipments/:id/assign | Admin |
| POST | /hubs | Admin |
| GET | /hubs | Admin |
| PATCH | /hubs/:id | Admin |
| DELETE | /hubs/:id | Admin (deactivation) |
| POST | /agents | Admin |
| GET | /agents | Admin |
| PATCH | /agents/:id | Admin |
| POST | /shipments/:id/events | Admin/Assigned agent |
| GET | /shipments/:id/events | Authorized user |
| GET | /tracking/:number | Public (limited data) |
| POST | /shipments/:id/proof | Admin/Assigned agent |
| GET | /shipments/:id/proof | Authorized user |
| POST | /shipments/import | Sender |
| GET | /imports/:id | Sender/Admin |

## Eight MongoDB collections
users, shipments, hubs, delivery_agents, tracking_events,
proofs_of_delivery, import_jobs, audit_logs.

## CSV format
receiverName,receiverPhone,origin,destination,deliveryAddress,weightKg

5 MB and 5,000 rows maximum per upload. Stream in batches of 100.
Invalid rows are reported separately. Partial successful imports are retained.

## Search
GET /api/v1/shipments?q=Demo&status=booked&page=1&limit=10&sort=weightKg&order=desc

Optional origin, destination, from and to (ISO timestamps) filters.
Access token must be sent as Authorization: Bearer TOKEN.

## Status flow
booked -> in_transit -> at_hub -> out_for_delivery -> delivered.
Delivery requires a saved proof. Booked shipments may be cancelled.
Failed deliveries may be retried.

## Security
Bcrypt password hashes, one-hour JWTs, rotating seven-day refresh tokens,
Helmet, rate limiting, Zod validation, ownership checks and audit logs.
Development prototype; production deployment needs additional review.

## Tests
Start the server, then run npm test in another terminal.
