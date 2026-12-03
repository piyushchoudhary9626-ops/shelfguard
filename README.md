# ShelfGuard — Smart QR & Barcode Expiry Reminder

A mobile-first PWA and Node.js app with **Sign Up / Log In onboarding**, separate **Home / Personal** and **Shop / Business** accounts, and an **automatic expiry notification scheduler**.

## Automatic Notifications (No Manual Clicking Needed)
- **Browser / Phone OS Push Alerts**: Once permission is granted during Sign Up (or via the Notification Center), `app.js` + `sw.js` automatically fire system notifications at your configured daily alert time (e.g., `09:00`) and whenever an urgent item enters its reminder window.
- **Server Background Sweep & WhatsApp Cloud API (`server.js`)**:
  - `server.js` runs an automatic scheduler every 60 seconds and checks every account's `alertTime` and `defaultReminderDays`.
  - To send **100% automatic WhatsApp messages in the background** without opening WhatsApp manually, set `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` from Meta's WhatsApp Cloud API (or `ALERT_WEBHOOK_URL`) in your environment variables (see `.env.example`).

## Run Locally
```bash
cd shelfguard-app
npm start
```
Open `http://localhost:3000`.
