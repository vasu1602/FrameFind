# FrameFind Deployment Guide

All components run on free tiers: Supabase Free (Postgres + pgvector + Auth + Edge Functions), Google Drive API v3, and Cloudflare Pages or Vercel.

## 1. Create a Google Cloud OAuth Client (Free)

1. Go to [Google Cloud Console](https://console.cloud.google.com/).
2. Create a project and enable **Google Drive API**.
3. Open **Google Auth Platform** -> **OAuth consent screen**:
   - Configure **External** audience.
   - Add scopes: `openid`, `email`, `profile`, and `https://www.googleapis.com/auth/drive.readonly`.
   - While in Testing mode, add your Google email as a **Test user**.
4. Open **Clients** -> **Create OAuth client ID** -> **Web application**:
   - **Authorized JavaScript origins:**
     - `http://localhost:5173`
     - `https://your-production-domain.pages.dev`
   - **Authorized redirect URIs:**
     - `https://<your-supabase-ref>.supabase.co/auth/v1/callback`
5. Save the **Client ID** and **Client Secret**.

## 2. Create a Supabase Project (Free)

1. Create a new project in [Supabase](https://supabase.com/dashboard).
2. In **Authentication -> Providers -> Google**:
   - Enable Google and enter your **Client ID** and **Client Secret**.
3. In **Authentication -> URL Configuration**:
   - Set **Site URL** to your production URL (or `http://localhost:5173` for local testing).
   - Add Redirect URLs:
     - `http://localhost:5173/admin`
     - `https://your-production-domain.pages.dev/admin`
4. Run the database migration (`supabase/migrations/20261225000001_initial_schema.sql`) via the SQL Editor or CLI:
   ```bash
   supabase link --project-ref <your-supabase-ref>
   supabase db push
   ```

## 3. Configure Edge Function Secrets & Deploy

Generate two strong random secrets (32+ characters each) and set all secrets:

```bash
supabase secrets set \
  GOOGLE_CLIENT_ID="<google-client-id>" \
  GOOGLE_CLIENT_SECRET="<google-client-secret>" \
  TOKEN_ENCRYPTION_KEY="<random-32-plus-char-secret>" \
  PHOTO_SIGNING_SECRET="<different-random-32-plus-char-secret>"
```

Deploy all three Edge Functions:

```bash
supabase functions deploy drive-admin --no-verify-jwt
supabase functions deploy match-faces --no-verify-jwt
supabase functions deploy photo-proxy --no-verify-jwt
```

## 4. Configure Frontend Environment & Run Locally

Copy `.env.example` to `.env`:

```env
VITE_SUPABASE_URL=https://<your-supabase-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

Install and start:

```bash
npm install
npm run copy-models
npm run dev
```

## 5. Deploy Frontend (Free)

- **Cloudflare Pages** or **Vercel**:
  - Build command: `npm run copy-models && npm run build`
  - Output directory: `dist`
  - Environment variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`
  - SPA routing configs are already included (`public/_redirects` and `vercel.json`).

## 6. First Event Workflow

1. Open `/admin` and sign in with Google.
2. Click **New event**, browse and select a private Google Drive folder, set a code and optional passcode.
3. Click **Index** to sync the folder and compute face embeddings in your browser.
4. Copy the `/e/<event-code>` link or download the printable QR code from **Settings**.
