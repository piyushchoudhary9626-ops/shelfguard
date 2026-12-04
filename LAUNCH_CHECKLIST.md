# ShelfGuard — Complete Production Launch Checklist

Everything in code is already wired and ready. Follow these 3 quick one-time account setups using your own credentials:

---

## 1. Connect Cloud Database (Supabase — Free Tier)
1. Go to https://supabase.com → Create a new project (`shelfguard`).
2. Open **SQL Editor → New Query**, paste the full contents of `supabase-schema.sql`, and click **Run**.
3. Go to **Project Settings → API** and copy:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon public key**
4. Open `public/config.js`, paste `SUPABASE_URL` and `SUPABASE_ANON_KEY`, commit & push to GitHub.
5. **Result:** Multi-device login works, data never gets lost, and your private `admin.html` shows live counts across ALL mobile users!
   *(Immediately change the default cloud Admin passcode from `202699` inside `admin.html` → Admin Security!)*

---

## 2. Enable 24/7 Automatic WhatsApp Notifications (`server.js` on Render)
1. Go to https://developers.facebook.com → Create App → **Business** → Add **WhatsApp**.
2. Copy your **Temporary/System User Access Token** (`WHATSAPP_TOKEN`) and **Phone Number ID** (`WHATSAPP_PHONE_NUMBER_ID`).
3. Go to https://render.com → **New + → Blueprint** (or Web Service) and connect this GitHub repo (`render.yaml` is already included!).
4. Add environment variables in Render:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` (from Supabase Project Settings → API)
   - `WHATSAPP_TOKEN`
   - `WHATSAPP_PHONE_NUMBER_ID`
5. Paste your Render URL (e.g. `https://shelfguard-backend.onrender.com`) into `BACKEND_URL` in `public/config.js` and push.
6. **Result:** `server.js` sweeps Supabase every 60s and sends automatic WhatsApp alerts at each user's scheduled `alertTime`.

---

## 3. Publish to Google Play Store (`.aab` Android Package)
### Option A: PWABuilder (Fastest — 15 Minutes)
1. Go to https://www.pwabuilder.com and enter your live URL:
   `https://piyushchoudhary9626-ops.github.io/shelfguard/`
2. Click **Package for Stores → Android → Generate Package** (Package ID: `in.shelfguard.app`).
3. Download the `.aab` file + `assetlinks.json`.
4. Update `public/.well-known/assetlinks.json` with your Play Console **App Signing SHA-256** fingerprint and push so the address bar disappears cleanly in the Android app.
5. Upload the `.aab` to **Google Play Console** (one-time \$25 developer registration fee).

### Option B: Capacitor Native Build (Offline Native Alarms)
`capacitor.config.json` is already configured (`appId: in.shelfguard.app`, `webDir: public`). Run locally with Android Studio installed:
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npx cap sync
npx cap open android
```
