# MentorLagbe API Server

REST API powering the **MentorLagbe** tuition and mentorship marketplace. Built with Node.js (ESM), Express, the MongoDB Native Driver, JWT authentication, and Stripe Checkout.

- **Production Client:** https://mentorlagbe-five.vercel.app
- **Production API:** https://mentorlagbe-server.onrender.com

## Architecture & Security

- **Authentication:** JWT (`Authorization: Bearer <token>` or cookie) with bcryptjs password hashing, Google Identity Services ID-token verification (`aud` + `email_verified`), and startup fail-fast when `JWT_SECRET` is missing in `NODE_ENV=production`.
- **Role-Based Access Control:** Middleware guards (`verifyToken`, `optionalAuth`, `verifyStudent`, `verifyTutor`, `verifyAdmin`) backed by live MongoDB user lookups so plan upgrades and role changes take effect immediately.
- **CORS & Request Hardening:** Strict origin allowlist (`CLIENT_URL` + optional comma-separated `ALLOWED_ORIGINS`), `100kb` JSON body cap, security response headers, ReDoS-safe search escaping, and rate limiting on login/register routes.
- **Payment Integrity:** Stripe Checkout sessions validate caller ownership (`client_reference_id` / email) and reject offline mock session IDs whenever a live/test Stripe secret key is configured. Unique indexing on `payments.stripeSessionId` prevents replay and duplicate-insert race conditions.
- **Privacy & Guarded Contact Reveal:** Public tuition listings redact tutor email and phone numbers. Contact details and direct messaging unlock only after a tutor marks a student's application as `accepted`.

## Database Collections

1. **`users`**: Accounts, roles (`student` | `tutor` | `admin`), plans (`free` | `pro`), profile info, and bookmarks.
2. **`tuitions`**: Mentorship listings with moderation state (`pending` | `approved` | `rejected`), `isActive`, and optional structured `scheduleSlots`.
3. **`applications`**: Student applications with a unique compound index on `(tuitionId, studentEmail)`.
4. **`payments`**: Verified Stripe payment records with a unique index on `stripeSessionId`.
5. **`reviews`**: Verified student reviews (1–5 rating + comment) restricted to students with an `accepted` application, unique per `(tuitionId, studentEmail)`.
6. **`messages`**: Direct message threads scoped strictly to `accepted` applications.

## API Reference

### Auth (`/api/auth`)
- `POST /api/auth/register` — Register a student or tutor account.
- `POST /api/auth/login` — Authenticate with email/password and receive a JWT.
- `POST /api/auth/google` — Verify a Google ID token and sign in or create an account.
- `GET /api/auth/me` — Fetch the authenticated user profile.

### Tuitions (`/api/tuitions`)
- `GET /api/tuitions/summary` — Live MongoDB counts (`totalActive`, Online/Offline counts, verified tutors, per-subject breakdown, and review averages).
- `GET /api/tuitions` — Search, filter (`subject`, `classLevel`, `mode`), sort, and paginate approved listings (PRO tutors prioritized by default).
- `GET /api/tuitions/featured` — Latest 6 approved listings with rating metadata.
- `GET /api/tuitions/:id` — Single listing detail with guarded tutor contact reveal.
- `GET /api/tuitions/tutor/my-tuitions` — Authenticated tutor's listings.
- `POST /api/tuitions` — Create listing (`verifyTutor`; Free plan capped at 2 active listings).
- `PUT /api/tuitions/:id` — Update own listing (resubmits rejected listings to `pending`).
- `DELETE /api/tuitions/:id` — Delete own listing.
- `PATCH /api/tuitions/:id/toggle-active` — Toggle active/closed state.

### Applications (`/api/applications`)
- `POST /api/applications` — Apply to an approved, active tuition (`verifyStudent`).
- `GET /api/applications/student/my-applications` — Student's applications (includes tutor contact details for accepted matches).
- `DELETE /api/applications/:id` — Cancel a pending application.
- `GET /api/applications/tutor/applicants` — Incoming applicants for a tutor.
- `PATCH /api/applications/:id/status` — Mark application `accepted` or `rejected`.

### Reviews (`/api/reviews`)
- `GET /api/reviews/recent` — Latest verified student reviews.
- `GET /api/reviews/tuition/:tuitionId` — Reviews and average rating for a tuition.
- `POST /api/reviews` — Create or update a review (`verifyStudent`, requires an `accepted` application).
- `DELETE /api/reviews/:id` — Delete own review (or admin moderation).

### Accepted-Match Messages (`/api/messages`)
- `GET /api/messages/:applicationId` — Fetch messages for an accepted application (participants only).
- `POST /api/messages/:applicationId` — Send a message in an accepted application thread.

### Payments (`/api/payments`)
- `POST /api/payments/create-checkout-session` — Create a Stripe Checkout session.
- `POST /api/payments/verify-session` — Verify Stripe payment, enforce session ownership, and upgrade plan to `pro`.

### Users (`/api/users`)
- `PUT /api/users/profile` — Update profile fields (validates `http(s)` image URLs).
- `GET /api/users/bookmarks` — List saved tuitions.
- `POST /api/users/bookmarks/:tuitionId` — Atomic toggle bookmark (Free plan capped at 5).
- `GET /api/users/stats/student` & `GET /api/users/stats/tutor` — Dashboard metrics.

### Admin (`/api/admin`)
- `GET /api/admin/stats`, `GET /api/admin/users`, `PATCH /api/admin/users/:id/role`, `GET /api/admin/tuitions`, `PATCH /api/admin/tuitions/:id/status`, `GET /api/admin/transactions`.

## Local Development

```bash
npm install
cp .env.example .env
npm run seed
npm run dev
```

## Integration Tests

```bash
TEST_API_URL=http://localhost:5000 node test-suite.js
```

### Seeded Accounts (Development)
| Role | Email | Password |
|---|---|---|
| Admin | `admin@mentorlagbe.com` | `Admin@12345` |
| Tutor (PRO) | `tutor@mentorlagbe.com` | `Tutor@12345` |
| Tutor (Free) | `rafiq.tutor@mentorlagbe.com` | `Tutor@12345` |
| Student | `student@mentorlagbe.com` | `Student@12345` |
