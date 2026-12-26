# NOCTURNE // 2027 Planner — Phone & Real-Time Sync Setup

Your planner now works as an installable **PWA** with **real-time sync** between your phone and laptop.

## Step 1 — Host the App (Free, ~2 minutes)
Pick either:
- **Netlify Drop**: Go to `https://app.netlify.com/drop` and drag-and-drop this folder (`index.html`, `styles.css`, `app.js`, `manifest.json`, `icon.svg`, `sw.js`). You'll get an instant `https://...netlify.app` link.
- **GitHub Pages**: Push this folder to a GitHub repo and enable **Settings → Pages → Deploy from branch (`main`)**.

## Step 2 — Install on Your Phone
- **iPhone (Safari)**: Open your hosted link → tap **Share** → **Add to Home Screen**.
- **Android (Chrome)**: Open your hosted link → tap **⋮ Menu** → **Install app / Add to Home screen**.

## Step 3 — Turn On Real-Time Sync (~3 minutes, Free)
1. Go to [Firebase Console](https://console.firebase.google.com/) → **Create a project**.
2. Open **Build → Realtime Database → Create Database** (pick any region, start in test mode or set rules to allow your secret passkey path).
3. Copy your **Database URL** (looks like `https://your-project-default-rtdb.firebaseio.com`).
4. In the app, open the **Me** tab → **REAL-TIME CLOUD SYNC**:
   - Paste your **Firebase Database URL**.
   - Enter a secret **Sync Passkey** (at least 12 random characters, e.g. `nocturne-gym-9482x`).
   - Click **Connect Live Sync**.
5. Repeat Step 4 on your phone with the **exact same URL and Sync Passkey**.

> **Security Tip:** In Firebase Realtime Database **Rules**, lock access to only your secret passkey path or use Firebase Rules so nobody else can guess your path:
> ```json
> {
>   "rules": {
>     "planners": {
>       "your-secret-passkey-here": {
>         ".read": true,
>         ".write": true
>       }
>     }
>   }
> }
> ```
