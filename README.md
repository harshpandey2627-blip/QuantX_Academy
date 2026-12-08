# QuantX Academy — Student Portal + SMS OTP PWA

QuantX Academy is a responsive installable PWA with a Node.js authentication backend, PostgreSQL student database, and SMS one-time-password verification using Twilio Verify.

## Included

- Merged QuantX Academy Advanced PWA and SMS student portal in one Node.js application
- YouTube channel section in the student dashboard, with a configurable channel link and embedded uploads playlist

- Existing QuantX Academy dashboard, course categories, search, theme switcher and PWA installation flow
- Student registration / passwordless sign-in using full name, email and mobile number
- 6-digit SMS OTP delivery and server-side verification through Twilio Verify
- PostgreSQL storage for verified student profiles
- Persistent, HTTP-only server sessions stored in PostgreSQL
- OTP request and verification rate limits
- OTP expiry and attempt handling by Twilio Verify; OTP values are never stored by this app
- Same-origin API protection, security headers and no-cache rules for authentication responses
- Student profile endpoint and logout

## Requirements

- Node.js 20 or newer
- PostgreSQL 13 or newer (or a managed PostgreSQL service)
- A Twilio account and a Twilio Verify Service configured for SMS
- An HTTPS deployment for production PWA installation and secure session cookies

## 1. Configure PostgreSQL

Create an empty database named `quantx_academy` (or choose another name and update `DATABASE_URL`). The `students` table and PostgreSQL-backed session table are created automatically when the server starts. The equivalent student table definition is also provided in `schema.sql`.

Example local database URL:

```text
postgresql://postgres:YOUR_PASSWORD@localhost:5432/quantx_academy
```

## 2. Configure SMS OTP (Twilio Verify)

1. Sign in to the Twilio Console.
2. Create a **Verify Service** and enable the SMS channel.
3. Copy the Account SID, Auth Token and Verify Service SID.
4. Check that the Twilio account is permitted to send SMS to the countries where your students live. Country-specific sender, registration, template or messaging rules may apply.

This project uses Twilio Verify rather than generating OTPs in the browser. Twilio handles code generation, delivery, expiry and verification. The app only creates a student record after Twilio reports the code as approved.

## 3. Configure environment variables

Copy `.env.example` to `.env` and replace every placeholder. Never upload or commit `.env` and never place Twilio credentials in `public/` or frontend JavaScript.

```bash
cp .env.example .env
```

Set these values:

- `DATABASE_URL` — PostgreSQL connection string
- `DATABASE_SSL` — set to `true` only if your database host requires TLS
- `SESSION_SECRET` — generate a unique secret, for example `openssl rand -base64 48`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_VERIFY_SERVICE_SID`
- `NODE_ENV` — use `development` locally and `production` on the live HTTPS host
- `PORT` — optional; defaults to `3000`
- `YOUTUBE_CHANNEL_URL` — your official YouTube channel URL, for example `https://www.youtube.com/@YourChannelHandle`
- `YOUTUBE_CHANNEL_ID` — the channel's ID beginning with `UC`; used to show its uploads playlist automatically
- `YOUTUBE_UPLOADS_PLAYLIST_ID` — optional override if you want to embed a specific playlist instead of the channel uploads

## 4. Install and run locally

From this project folder:

```bash
npm install
npm start
```

Open `http://localhost:3000`. The first screen is the student registration portal. After SMS verification, students enter the dashboard, where they can access courses, learning progress, practice and the QuantX YouTube section. Enter the student's name, email and mobile number, request an SMS OTP, then verify it to enter the dashboard.

For Indian mobile numbers, a 10-digit number is interpreted as `+91`. International numbers should include the `+` country code, such as `+14155550123`.

## 5. Deploy

Deploy the whole project folder to a Node.js host that supports environment variables and a persistent PostgreSQL connection. Configure all `.env` values in the hosting provider's secret/environment-variable settings. Set `NODE_ENV=production`, enable HTTPS, and configure `DATABASE_SSL` according to your database provider. Do not deploy the `.env` file.

The PWA install prompt is browser-controlled and requires HTTPS in production. Authentication API responses are network-only and are deliberately excluded from the service-worker cache.

## API routes

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/public-config` | Public YouTube channel configuration for the dashboard |
| `GET` | `/api/auth/me` | Restore the current student session |
| `POST` | `/api/auth/start` | Validate details and send SMS OTP |
| `POST` | `/api/auth/verify` | Verify OTP and create/update the student record |
| `POST` | `/api/auth/logout` | End the student session |
| `GET` | `/api/student/profile` | Return the signed-in student's profile |

## Student data stored

`students` stores a unique student ID, full name, email, E.164 mobile number, mobile verification timestamp, registration timestamp and last-login timestamp. OTP codes are not stored in this database. The PostgreSQL `user_sessions` table stores server-side session data.

## Important notes

- **Live SMS is not activated until real Twilio credentials and a working Verify Service are configured.** The source package intentionally contains placeholders, not someone else's credentials.
- SMS delivery can incur provider charges and depends on account status, country availability and local regulations. Test with an authorized number before launch.
- Student course selections remain in the browser's local storage in this version; only the verified student profile and login session are stored server-side. Per-student cloud progress, admin tools, course entitlements and password recovery are future backend features.
- Use a managed database with backups and review your privacy notice/consent and data-retention policy before accepting real student registrations.
- This is a PWA, not a native APK or EXE installer.

## YouTube channel setup

The dashboard includes a **QuantX YouTube Channel** section. Add your official channel URL and channel ID to the server environment (or hosting provider's environment settings). The uploads playlist is derived from the channel ID automatically. To show a different playlist, set `YOUTUBE_UPLOADS_PLAYLIST_ID`. If these values are blank, the dashboard displays a setup note instead of a broken video player. The player uses YouTube's privacy-enhanced `youtube-nocookie.com` embed host.

The actual channel has not been hard-coded because the channel URL/ID must be supplied by the academy owner. No YouTube credentials are required for public channel embeds.

## Project structure

```text
QuantX_Academy_Advanced_PWA/
├── public/
│   ├── index.html
│   ├── app.js
│   ├── style.css
│   ├── manifest.json
│   ├── service-worker.js
│   ├── logo.jpeg
│   └── icons/
├── server.js
├── schema.sql
├── package.json
├── .env.example
├── .gitignore
└── README.md
```
