# Courier Parcel Tracking System

A REST API for courier parcel booking, tracking, hub/agent management, proof of delivery, and CSV bulk imports — built with **Node.js**, **Express 5**, **MongoDB (Mongoose)**, and **JWT authentication**.

---

## Tech Stack

- **Runtime & Framework:** Node.js, Express 5
- **Database:** MongoDB Atlas (Mongoose)
- **Auth & Security:** JWT (access + rotating refresh tokens), bcrypt, Helmet, `express-rate-limit`, Zod validation
- **File Uploads:** Multer + `csv-parser` (streaming CSV imports)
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
| **Sender** | Register, book parcels, view own shipments, edit/cancel booked parcels, CSV bulk import |
| **Admin** | Manage hubs, agents, shipment assignments, and tracking events |
| **Delivery Agent** | Update assigned shipments and record proof of delivery |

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
| `PATCH` | `/hubs/:id` | Admin |
| `DELETE` | `/hubs/:id` | Admin (deactivation) |
| `POST` | `/agents` | Admin |
| `GET` | `/agents` | Admin |
| `PATCH` | `/agents/:id` | Admin |

### Tracking & Proof of Delivery
| Method | Route | Access |
|---|---|---|
| `POST` | `/shipments/:id/events` | Admin / Assigned agent |
| `GET` | `/shipments/:id/events` | Authorized user |
| `GET` | `/tracking/:number` | Public (limited data) |
| `POST` | `/shipments/:id/proof` | Admin / Assigned agent |
| `GET` | `/shipments/:id/proof` | Authorized user |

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

## Shipment Status Flow

```text
booked -> in_transit -> at_hub -> out_for_delivery -> delivered
```

- `delivered` requires a saved proof of delivery.
- `booked` shipments can be cancelled.
- Failed deliveries can be retried.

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

## Testing

Start the server in one terminal, then run:
```bash
npm test
```

A Postman collection is included at [postman/Courier.postman_collection.json](postman/Courier.postman_collection.json).
