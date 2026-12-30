# Courier Parcel Tracking System

A REST API for courier parcel booking, tracking, hub/agent management, proof of delivery, and CSV bulk imports — built with **Node.js**, **Express 5**, **MongoDB (Mongoose)**, and **JWT authentication**.

---

## Tech Stack

- **Runtime & Framework:** Node.js, Express 5
- **Database:** MongoDB Atlas (Mongoose)
- **Auth & Security:** JWT (access + rotating refresh tokens), bcrypt, Helmet, `express-rate-limit`, Zod validation
- **File Uploads & Streams:** Multer + `fs` (proof-of-delivery photos stored securely on disk) + `csv-parser` (streaming CSV imports)
- **Testing:** Node.js built-in test runner (`node --test`)

---

## Getting Started

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Update `.env` with your MongoDB Atlas URI and a generated JWT secret:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
   > **Note:** Never commit `.env` or share database credentials.

3. **Run the server:**
   ```bash
   npm start        # production
   npm run dev      # watch mode
   ```

4. **Verify it's running:**
   Open `http://localhost:5002/api/v1/health`.

---

## Roles & Permissions

| Role | Capabilities |
|---|---|
| **Sender** | Register, book parcels, view own shipments & tracking history (auto-refreshes every 4s), edit/cancel unassigned booked parcels, CSV bulk import, view proof & photo |
| **Admin** | Manage hubs & agents, monitor all shipments, inspect Hub Operations (parcels, pending handovers, available agents, workload), assign eligible pickup & final-delivery agents. Admin cannot post routine tracking events or proof on behalf of an agent. |
| **Delivery Agent** | Mobile-friendly **My Jobs** portal showing only personally assigned active Pickup and Final-Delivery jobs, one-click status updates, and mandatory proof-of-delivery photo upload for `Delivered` |

---

## API Endpoints

Base URL: `http://localhost:5002/api/v1`

Protected routes require the header:
```http
Authorization: Bearer <ACCESS_TOKEN>
```

### Health & Authentication
| Method | Route | Access |
|---|---|---|
| `GET` | `/health` | Public |
| `POST` | `/auth/register` | Public (sender only) |
| `POST` | `/auth/login` | Public |
| `GET` | `/auth/me` | Authenticated |
| `POST` | `/auth/refresh` | Refresh token |

### Shipments
| Method | Route | Access |
|---|---|---|
| `POST` | `/shipments` | Sender |
| `GET` | `/shipments` | Sender / Admin |
| `GET` | `/shipments/:id` | Sender / Admin |
| `PATCH` | `/shipments/:id` | Sender / Admin |
| `PATCH` | `/shipments/:id/cancel` | Sender / Admin |
| `PATCH` | `/shipments/:id/assign` | Admin |

**Search & filtering example:**
```http
GET /api/v1/shipments?q=Demo&status=booked&page=1&limit=10&sort=weightKg&order=desc
```
Optional filters: `origin`, `destination`, `from`, `to` (ISO timestamps).

### Hubs & Agents
| Method | Route | Access |
|---|---|---|
| `POST` | `/hubs` | Admin |
| `GET` | `/hubs` | Admin |
| `GET` | `/hubs/:id/overview` | Admin (current parcels, pending final-delivery assignments, available agents & workload) |
| `PATCH` | `/hubs/:id` | Admin |
| `DELETE` | `/hubs/:id` | Admin (deactivation) |
| `POST` | `/agents` | Admin |
| `GET` | `/agents` | Admin (includes `activeWorkload`) |
| `PATCH` | `/agents/:id` | Admin |
| `GET` | `/agents/me/jobs` | Delivery Agent (separate `pickupJobs` and `finalDeliveryJobs` arrays) |

### Tracking & Proof of Delivery
| Method | Route | Access |
|---|---|---|
| `POST` | `/shipments/:id/events` | Assigned delivery agent only (Admin blocked with `403`) |
| `GET` | `/shipments/:id/events` | Authorized user (previous agent revoked after handover) |
| `GET` | `/tracking/:number` | Public (limited data, no PII) |
| `POST` | `/shipments/:id/proof` | Assigned final-delivery agent only (`multipart/form-data` with **required** `photo`) |
| `GET` | `/shipments/:id/proof` | Authorized user |
| `GET` | `/shipments/:id/proof/photo` | Authorized user (streams private proof photo from disk) |

Proof-of-delivery photo uploads **must** include a valid **JPG, PNG, or WebP** image up to **5 MB** (verified by extension, MIME type, and file-header magic bytes) and are stored privately under `uploads/proofs/` (blocked from public static access). Invalid or missing uploads are rejected before marking the shipment as `delivered`.

### Bulk CSV Imports
| Method | Route | Access |
|---|---|---|
| `POST` | `/shipments/import` | Sender |
| `GET` | `/imports/:id` | Sender / Admin |

**CSV columns:**
```csv
receiverName,receiverPhone,origin,destination,deliveryAddress,weightKg
```
- Maximum **5 MB** and **5,000 rows** per upload (streamed in batches of 100).
- Invalid rows are reported separately; valid rows are still imported.
- Sample file: [docs/sample-shipments.csv](docs/sample-shipments.csv)

---

## Shipment Status Flow (Two-Agent Handover)

```text
Pickup Leg (Origin Hub Agent):
  booked -> picked_up -> in_transit -> reached_hub   [completes leg 1 & releases Agent 1]

Destination Hub Handover (Admin assigns Destination Hub Agent):
  reached_hub (awaiting_final_assignment) -> same shipment & tracking number

Final-Delivery Leg (Destination Hub Agent):
  reached_hub -> picked_up_from_hub -> out_for_delivery -> delivered [requires proof photo; releases Agent 2]
```

> **Academic Simulation Note:** `reached_hub` represents arrival at the designated destination hub (e.g., Chennai hub for a Hyderabad → Chennai parcel) and does not imply live GPS tracking or real-time physical telemetry.

- **JWT** is authentication; the **AWB / tracking number** (`CPT-...`) is the shipment identifier, not an API key.
- Failed deliveries (`out_for_delivery -> failed`) may be retried (`failed -> out_for_delivery`).
- Both handovers are preserved in `assignmentHistory` for auditability.
- Unassigned `booked` shipments may be cancelled.

---

## Project Structure

```text
.
├── server.js                      # App entry point & middleware setup
├── src/
│   ├── controllers/               # Route handlers & search logic
│   ├── middleware/                # Auth & audit logging middleware
│   ├── models/                    # Mongoose schemas (8 collections)
│   └── routes/                    # Express route modules
├── docs/
│   └── sample-shipments.csv       # Example CSV for bulk import
├── postman/
│   └── Courier.postman_collection.json
├── uploads/
│   └── proofs/                    # Private proof-of-delivery photos (git-ignored)
└── tests/
    └── integration.test.js
```

**MongoDB collections:** `users`, `shipments`, `hubs`, `delivery_agents`, `tracking_events`, `proofs_of_delivery`, `import_jobs`, `audit_logs`.

---

## Security

- Bcrypt password hashing
- 1-hour JWT access tokens + rotating 7-day refresh tokens
- Helmet security headers & rate limiting (stricter on `/api/v1/auth`)
- Zod request validation, ownership checks, and audit logs

> This is a development prototype; additional review and hardening are recommended before production deployment.

---

## Syllabus Module Mapping (10 Modules)

| # | Module | Source Files & Examples |
|---|---|---|
| 1 | **Node.js Runtime & Environment Setup** | [server.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/server.js), [package.json](file:///Users/jaswanth/Desktop/courier-parcel-tracking/package.json), `.env.example` (`dotenv`, `crypto.randomUUID`, `node --test`) |
| 2 | **Express 5 REST API & Middleware** | [server.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/server.js), [src/routes/](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/), [src/middleware/audit.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/middleware/audit.js) |
| 3 | **MongoDB & Mongoose Schema Modeling** | 8 collections in [src/models/](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/models/) (`User`, `Shipment`, `Hub`, `DeliveryAgent`, `TrackingEvent`, `ProofOfDelivery`, `ImportJob`, `AuditLog`) |
| 4 | **CRUD Operations & Validation (Zod)** | [src/controllers/shipmentController.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/controllers/shipmentController.js), [src/routes/hubs.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/hubs.js), [src/routes/agents.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/agents.js) |
| 5 | **Authentication & Password Security** | [src/controllers/authController.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/controllers/authController.js), [src/middleware/auth.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/middleware/auth.js) (`bcrypt` hashes, 1h JWTs, rotating 7d refresh tokens) |
| 6 | **Role-Based Access Control (RBAC)** | `authorize()` middleware across [src/routes/shipments.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/shipments.js), [src/routes/hubs.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/hubs.js), [src/routes/agents.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/agents.js), [src/routes/tracking.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/tracking.js) |
| 7 | **Transactions & Multi-Leg State Machine** | `session.withTransaction` in [src/controllers/shipmentController.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/controllers/shipmentController.js) (`assign`), [src/routes/agents.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/agents.js), and [src/routes/tracking.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/tracking.js) (two-agent handover & release) |
| 8 | **Advanced Search, Filter, Sort & Pagination** | [src/controllers/shipmentSearch.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/controllers/shipmentSearch.js) (`q`, `status`, `origin`, `destination`, `from`, `to`, `sort`, `order`, `page`, `limit`) |
| 9 | **Streams, File Uploads & Private Storage** | [src/routes/imports.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/imports.js) (streaming CSV import, batches of 100), [src/routes/tracking.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/src/routes/tracking.js) (validated proof photo upload & streaming outside `public/`) |
| 10 | **Security Hardening, Testing & Postman** | Helmet, rate limiting, audit logs, [tests/integration.test.js](file:///Users/jaswanth/Desktop/courier-parcel-tracking/tests/integration.test.js) (60 HTTP assertions), [postman/Courier.postman_collection.json](file:///Users/jaswanth/Desktop/courier-parcel-tracking/postman/Courier.postman_collection.json) |

---

## Testing

Start the server in one terminal, then run:
```bash
npm test
```

A Postman collection is included at [postman/Courier.postman_collection.json](postman/Courier.postman_collection.json).
