# Bank of Dad

A small family web app for expense claims. It runs on **Cloudflare Workers** (free plan). **To put it online, follow [SETUP.md](SETUP.md).** It can also run on your own computer with Node.

- **Kids** log what they've spent and want paying back, in one of two ways:
  - **Snap the receipt:** take a photo and the app reads the shop, total, date and category from it. The kid checks the details and sends.
  - **⌨️ Type it in:** fill in what it was, how much, a category and the date (a photo is optional).

  They can see what's waiting, approved, paid or declined, and how much they're owed.
- **Parents** review claims (approve, approve a smaller amount, or decline with a note), then **pay up**: pay however you like (bank transfer, cash, pocket money) and tick off which claims that payment covered. Mistakes can be undone.
- **Currencies:** the family has a home currency (**AUD** by default), and all balances, payments and insights are in it. A claim can be made in any of about 30 currencies. It's converted at the official exchange rate for the day the money was spent, or at a rate you enter (e.g. from your bank statement). The currency picker remembers the last currency each person used.
- **Push notifications:** parents are notified when a claim comes in. Kids are notified when a claim is approved or declined and when they're paid. A daily or weekly **balances outstanding** reminder goes out at a time you choose.
- **Insights** show spending per month, by category and by child, plus approval rate, average claim, biggest purchases and what's still owed, for any period. You can export everything to CSV.

It works on phones. Open it in the browser and use "Add to Home Screen" to get an app icon.

## Quick start (on your own computer)

Requires **Node.js 22.13 or newer**. Locally it uses Node's built-in SQLite instead of Cloudflare D1, so there's no database to install. `npx wrangler dev` runs the Cloudflare version locally instead (see SETUP.md).

```bash
npm install
npm start            # http://localhost:3000
```

The first visit asks you to set up your family and the first parent account. Then add your kids on the **Family** page. Each kid gets a username and a PIN or password.

### Try it with demo data

```bash
npm run demo         # seeds ./data-demo and starts the server
```

Log in as `dad` / `password123` (Dave), `mel` / `password123` (Mel, who runs the shopping list), or as a kid: `lana` / `1111`, `izzy` / `2222`, `sam` / `3333`.

### Tests

```bash
npm test
```

## Getting around

Everyone starts on **Home**: a greeting with the family's animal avatars, tiles for what needs attention (claims to approve, the shopping list, what's owed, booking requests), recent activity and quick actions. The menu sits at the bottom of the screen: **Home**, **Expenses**, **Taxi**, **Cabana**, **Shop**, and **Family** for parents. Inside Expenses, a row of buttons at the top switches between its pages (To review, Pay up, All claims, Payments, Stats for parents; My claims, New claim, Payments, My spending for kids). Badges show what's waiting for you.

**Avatars.** Everyone starts as an animal: Mel a giraffe, Dave an elephant, Lana a koala and Izzy a rabbit; anyone else gets a fox, panda, lion or bear. There are also eight people to choose from: long blonde hair or a blonde ponytail, strawberry blonde long or braided, a Clubhouse cap with or without sunnies, and long dark hair loose or over one shoulder. Anyone can also **upload a photo** as their avatar (a parent can for anyone, from the Family page). Photos are shrunk to a small square on the phone and stored privately with the family's receipts; they're only served to people logged in to that family, never as public files. A PNG with a see-through background keeps it, and you can choose the colour that shows behind the photo. Change your own on your account page (tap your avatar, top right), or anyone's on the Family page by tapping their avatar.

## Dad's Taxi and the Cabana

- **Taxi page layout.** Upcoming trips sit at the top as one compact line each (tap a line for notes and the Cancel button; parents can confirm or decline straight from the line). Below the booking form, **Done this week** lists finished trips; they drop off a week later, or a parent can tap **Clear trips**.

- **Dad's Taxi.** A kid asks for a lift **ASAP** or for a chosen day and time, with from, to, an optional return trip and notes. Parents get a notification and **Confirm** or **Decline** it, with an optional message, and the kid is told the answer. Kids can cancel their own requests, and parents can cancel a confirmed lift. A lift a parent books for a kid is confirmed straight away. The menu button shows how many requests are waiting.
- **The Cabana.** Booked by the night, first come, first served: check in at 6pm, check out at 8am the morning after the last night (both times can be changed on the Family page). Everyone sees the same calendar, colour-coded by person, where each square is a night. Overlapping nights are refused with a message saying who has it; someone can still check in on the evening another person checks out. Kids can cancel their own bookings; parents can cancel any booking and can book it for anyone. Parents are notified of new bookings and cancellations, and whoever a booking is for is told if someone else changes it.
- **Late checkout.** When booking, or later from the booking, a kid can ask to leave later, any time up to an hour before the next check-in (5pm by default). Parents get a notification and **Allow** it or say **No**, with an optional message, and the kid is told. Until it's allowed, check-out stays at 8am. A parent's own late checkout is approved straight away. Waiting requests are counted on the Book button.

**In your phone's calendar.** The Taxi and Cabana pages have an **Add to iPhone Calendar** button. It subscribes your phone's Calendar app to a private feed of the lifts and Cabana stays, which updates by itself (iPhone checks about every hour). Kids get their own lifts plus everyone's Cabana stays; parents get everything. Waiting lift requests show as tentative. The same link works in Google Calendar (Other calendars → From URL). Each person's link is private, and can be replaced from the same place if it's shared by mistake.

Booking notifications can be switched off on the account page like the others.
- **Mornings and evenings.** On the Cabana calendar each day square is split corner to corner: the top-left half is the morning (until check-out) and the bottom-right half the evening (from check-in), so a booked night fills the evening you book and the next morning. Tick **Morning use only** (for example, the trainer) to hold the night before so nobody sleeps there; that evening shows striped, booked but not occupied. Each half shows the person's initial, with a colour key of names under the calendar; tap a booked day to see who has it, the dates and times, any note or late checkout, and (if allowed) cancel it or book the free evening.

## Mum's Shopping List

The **Shop** button opens one shared shopping list for the whole family.

- Anyone (kids and parents) can add an item, with an optional quantity and note. Items already on the list can't be added twice.
- **Mel decides** what goes on. Items from everyone else wait under "Waiting for Mel", and Mel gets a notification. Mel taps **Add to list** or **Not this time** (with an optional message), and whoever added the item is told. Mel can change her mind about a declined item. Items Mel adds herself go straight on.
- **Next delivery.** Mel taps the day the shopping is coming on a small calendar at the top of the list, picks the time, and saves. Everyone sees "Shopping arrives Thursday 26 December, 10:30am · In 4 days" at the top and gets a notification. She can change it any time with **Change**.
- **Delivered.** The day after the delivery, everything that was on the list moves into a **Delivered** section and the calendar comes back for Mel to pick next week's delivery. Delivered items can be added again, drop off after two weeks, and parents can **Clear delivered** sooner.
- Parents tick items off while shopping, then **Clear ticked items**. Declined and ticked items drop off the list after two weeks.
- Kids can remove their own items while they're still waiting; parents can remove anything on the list.
- **Who decides** is set on the Family page ("Shopping list run by"). Left on Automatic, it's the parent called Mel (or Mum); if there's no such parent, any parent can decide.

## Trips

Holiday planners the whole family opens with their Bank of Dad login. Each trip is its own little app at `/trip/<id>`, with its own name and Home Screen icon and no Bank of Dad screens around it; parents manage trips from Family → Trips (add, upload the page, copy the link). Someone who isn't signed in gets the Bank of Dad login and then goes straight back to the trip.

- A parent adds a trip and uploads its planner page: a self-contained `.html` file, such as a planner Claude made. The page is kept in the family's private storage (like receipt photos), never in this repository, and only logged-in family members can open it.
- The page runs as it is, but its browser storage is swapped for the trip's shared saved state (`public/trip-bridge.js`), so everyone sees the same plan. Parents' changes are saved for everyone, merged setting by setting; kids can look and try things, but their changes aren't saved.
- **Import settings** brings in choices made in another copy of the planner (paste what its *Copy settings for the web app* button copied).
- The page gets its own content security policy: its inline script runs with a one-time nonce, and it may load Google Fonts, but it can only talk to Bank of Dad.

## Configuration

On Cloudflare, these are set under **Settings → Variables and Secrets**. With Node, they're environment variables.

| Variable   | Default   | Purpose                                                      |
|------------|-----------|--------------------------------------------------------------|
| `VAPID_SUBJECT` | `mailto:bank-of-dad@example.com` | Contact address sent to push services. Set this to your own email address |
| `SETUP_CODE` | none    | If set, the first-time setup form asks for this code (stops a stranger setting up your bank first) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated | Push keys. Generated on first use and stored in the database unless you set them |
| `FX_RATES` | on        | Set to `off` to disable automatic exchange rates (rates must then be typed in) |
| `FX_API_URL` | `https://api.frankfurter.dev/v1` | Exchange-rate service (any Frankfurter-compatible API) |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Node only: where to listen |
| `DATA_DIR` | `./data`  | Node only: where the SQLite database and receipt photos are stored. **Back it up** |

The family's **time zone** (used for reminder times and for "today") is set on the Family page.

## Notifications

Each person turns notifications on per device: on their account page (at the top), or from the prompt on their home screen. On the same page they can choose which notifications they get. Parents set the reminder schedule on the **Family** page and can send reminders immediately.

- **Push notifications need HTTPS** (plain `http://localhost` also works for testing). If the family uses it over the internet, put it behind HTTPS. A home-network-only setup over plain `http://192.168…` can't use push.
- **iPhone/iPad** (iOS 16.4+): open the site in Safari, tap **Share → Add to Home Screen**, open Bank of Dad from the Home Screen icon, then turn on notifications. Apple only allows web push for installed apps.
- **Android, Windows, Mac, Linux:** Chrome, Edge, Firefox and Safari all work directly.

## Currencies & exchange rates

- The **home currency** is chosen at setup (AUD unless you pick another). It can be changed on the Family page until the first claim is made. After that it's locked, because every balance is stored in it.
- Kids choose the currency next to the amount. The form shows the converted amount as they type, e.g. "≈ A$16.51 · 1 EUR = 1.6512 AUD". The claim keeps the original amount, the currency and the rate used. Parents approve and pay in the home currency.
- Rates are the **European Central Bank's daily reference rates**, fetched from the free [Frankfurter](https://frankfurter.dev) API (no API key needed) for the date of the purchase. The ECB doesn't publish at weekends, so Saturday and Sunday use Friday's rate. Rates are cached, so each currency and day is looked up only once.
- Anyone can tap **Use a different rate** to enter the rate they were actually charged. Parents can also correct the rate later by editing the claim.
- If the rate service can't be reached, the form asks for the rate instead of guessing.
- Supported currencies are the ~30 the ECB publishes: AUD, NZD, USD, GBP, EUR, CAD, SGD, JPY, CHF, CNY, HKD, INR, IDR, KRW, MYR, PHP, THB, ZAR and others.
- In photo mode, a receipt with an unambiguous currency sign (€, £, ¥, ₹, …) also sets the currency.

## Receipt reading

Receipt photos are read **on the phone itself** by [Tesseract](https://github.com/naptha/tesseract.js) OCR, compiled to WebAssembly. Photos are never sent to a third-party service and no API key is needed. The reader (about 7 MB) is downloaded from your own site the first time, then cached. After that, a typical photo takes a second or two to read.

The app pulls out:
- the shop name;
- the total (it prefers "Total" or "Amount due" over subtotals and tax);
- the date;
- a likely category.

Anything it can't find is flagged for the kid to type in. It does best with flat, well-lit photos of printed receipts. Handwritten receipts won't read.

## Running it for the family

The easiest way is Cloudflare: see **[SETUP.md](SETUP.md)**. It gives you an HTTPS address that works from everyone's phones, with nothing to keep running at home.

You can also run `npm start` on any always-on machine (a Raspberry Pi, NAS or old laptop). Note that logging in and push notifications need HTTPS (or `localhost`), so a plain `http://192.168…` address on your home Wi-Fi won't work for the family.

## How it works

- **The API:** `src/app.js` is the API, built with [Hono](https://hono.dev). It uses Cloudflare's D1 database API throughout.
  - On Cloudflare, `src/worker.js` runs it with a real D1 database and KV for photos.
  - Locally, `server.js` runs it on Node with an SQLite file (`src/sqlite-d1.js`) and a photo folder.
  - `src/schema.js` holds the database schema, which is applied automatically.
- **Notifications:** `src/notify.js` sends Web Push notifications and works out reminder times. On Cloudflare a Cron Trigger runs it every 10 minutes; under Node, a timer does.
  - Approval notifications are queued in the database and sent a few seconds later as one summary. This way "Approve all" doesn't send a burst.
- **Front end:** `public/` is a dependency-free single-page app (vanilla JS modules, hand-drawn SVG charts).
  - `public/sw.js` is the service worker that shows notifications.
  - `public/ocr.js` and `public/receipt-parse.js` read receipts on the device.
  - `public/kdf.js` stretches passwords before they're sent.
- **Data:** amounts are stored as integer pennies. A claim moves through **pending → approved / declined → paid**. A payment groups one or more approved claims, and undoing a payment sets those claims back to approved.
- **Security:**
  - Passwords are stretched in the browser with PBKDF2 (300,000 rounds), and the server keeps only a SHA-256 hash of the result.
  - Sessions use HttpOnly cookies, and login attempts are rate-limited.
  - Kids can only see their own claims, and receipts are only served to the family.
  - Writes must be JSON, and there's a strict Content-Security-Policy (`public/_headers` on Cloudflare).

## Not included (yet)

- **Real money movement.** The app records that you paid and how you paid. It doesn't connect to your bank. Adding that would need an Open Banking payment provider.
