# Putting Bank of Dad online (Cloudflare)

Bank of Dad runs on **Cloudflare Workers**, the same way as Move Well. Cloudflare's free plan is plenty for a family. Cloudflare holds three things:

- **The app itself:** a Worker, served at `https://bank-of-dad.<your-account>.workers.dev`.
- **A D1 database** for claims, payments and logins.
- **A KV store** for receipt photos.

The first deploy creates the database and the photo store for you. There are no IDs to copy anywhere.

## 1. Connect the repository

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com), using the same account as Move Well.
2. Go to **Workers & Pages → Create → Import a repository**. Choose GitHub, then pick **wheatleys-space/Bank-of-Dad**.
3. Check the settings:

   | Setting | Value |
   |---|---|
   | Project name | `bank-of-dad` (it must match `name` in `wrangler.jsonc`) |
   | Production branch | `main` (once this work has been merged), or the branch it's on |
   | Build command | leave empty. The deploy step runs `node scripts/vendor.js` itself |
   | Deploy command | `npx wrangler deploy` |

4. Click **Deploy**. The first build takes a couple of minutes. In the build log you should see it **create** the `bank-of-dad` D1 database and a KV namespace.

After that, every push to the production branch redeploys automatically. Your data is kept between deploys.

## 2. Settings (optional, but recommended)

In **Workers & Pages → bank-of-dad → Settings → Variables and Secrets**:

| Name | Type | Value | Why |
|---|---|---|---|
| `VAPID_SUBJECT` | Text | `mailto:you@yourdomain` | Push services (Apple, Google, Mozilla) use it to contact you if there's a problem with your notifications |
| `SETUP_CODE` | Secret | any phrase | Until the family is set up, anyone who finds the address could set it up first. With this set, the setup form asks for the code |

Nothing else is needed:

- The push notification keys are generated on first use and stored in the database.
- Exchange rates come from a free service that needs no key.

## 3. Open your bank

1. Open the `…workers.dev` address shown on the Worker's page. Set up the family straight away, or set `SETUP_CODE` first.
2. On the **Family** page, add each child with a username and PIN.
3. On the same page, check the **time zone** (it's taken from your browser) and the reminder schedule.
4. Send the kids the link:
   - **iPhone:** open the link in Safari, then **Share → Add to Home Screen**. Open the app from the Home Screen icon, then turn notifications on.
   - **Android:** in Chrome, use **Install app** or **Add to Home screen**.

## Backups

- D1 keeps a point-in-time history automatically: 7 days on the free plan, 30 on paid. You can restore from **Storage & Databases → D1 → bank-of-dad → Time Travel**.
- For your own copy, run:
  ```bash
  npx wrangler d1 export bank-of-dad --remote --output bank-of-dad-backup.sql
  ```
- Receipt photos in KV aren't included in that export. The claims themselves are.

## Good to know

- **The repository is public, but your data isn't in it.** Claims, logins and photos live only in your Cloudflare account.
- **Free-plan limits** are well beyond what a family uses:
  - 100,000 requests a day.
  - 5 GB of database.
  - 1 GB of photos, with up to 1,000 new photos a day.
- **Passwords:** the free plan allows only 10 ms of server work per request, which is too little for a strong password hash. So the slow hashing step runs in the browser (PBKDF2, 300,000 rounds). The server stores only a hash of that result, never the password itself.
- **Receipt reading** runs on the phone itself. The reader (about 7 MB) downloads from your own Worker the first time and is cached afterwards. Photos are never sent to a third party.
- **Reminders** are checked every 10 minutes by a Cloudflare Cron Trigger. Each family's reminder goes out in its chosen hour, in its own time zone.

## Deploying from a computer instead

With just a Cloudflare API token (permissions: Workers Scripts, Workers KV Storage and D1 set to **Edit**, plus Account Settings set to **Read**), you can deploy without connecting GitHub:

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/deploy-direct.js
```

This creates the database and storage if they're missing and puts the site's files in a KV namespace, which the Worker serves itself. Run it again to update the site. Your data is kept. The family's copy at `bank-of-dad.bank-of-dad.workers.dev` was deployed this way.

## Trying the Cloudflare version on your computer

```bash
npm install
npx wrangler dev          # http://localhost:8787, with a local copy of the database and photo store
SEED_URL=http://localhost:8787 node scripts/seed-demo.js   # optional: load the demo family
```
