# 🏦 Bank of Dad

A small, self-hosted family web app for expense claims:

- **Kids** log what they've spent and want paying back: what it was, how much, a category, the date, notes and an optional receipt photo. They can see what's waiting, approved, paid or declined, and how much they're owed.
- **Parents** review claims (approve, approve a smaller amount, or decline with a note), then **pay up**: pay however you like (bank transfer, cash, pocket money) and tick off which claims that payment covered. Mistakes can be undone.
- **Insights** show spending per month, by category and by child, plus approval rate, average claim, biggest purchases and what's still owed, for any period. You can export everything to CSV.

It works on phones. Open it in the browser and use "Add to Home Screen" to get an app icon.

## Quick start

Requires **Node.js 22.13 or newer**. It uses Node's built-in SQLite, so there's no database to install.

```bash
npm install
npm start            # http://localhost:3000
```

The first visit asks you to set up your family and the first parent account. Then add your kids on the **Family** page. Each kid gets a username and a PIN or password.

### Try it with demo data

```bash
npm run demo         # seeds ./data-demo and starts the server
```

Log in as `dad` / `password123`, or as a kid: `amy` / `1111`, `ben` / `2222`, `cleo` / `3333`.

### Tests

```bash
npm test
```

## Configuration

| Variable   | Default   | Purpose                                                      |
|------------|-----------|--------------------------------------------------------------|
| `PORT`     | `3000`    | Port to listen on                                            |
| `HOST`     | `0.0.0.0` | Interface to bind                                            |
| `DATA_DIR` | `./data`  | Where the SQLite database and receipt photos are stored      |

**Back up `DATA_DIR`.** It holds everything.

## Running it for the family

To use it from everyone's phones, run it somewhere they can all reach:

- **At home:** run it on any always-on machine (a Raspberry Pi, a NAS or an old laptop), then open `http://<that-machine's-IP>:3000` on your home Wi‑Fi.
- **Over the internet:** deploy to any Node host that has a persistent disk (Fly.io, Railway, Render with a disk, or a small VPS), and point `DATA_DIR` at the persistent volume. Put it behind **HTTPS**. Most hosts do this for you. Session cookies are marked `Secure` automatically when the request arrives over HTTPS. If you use your own reverse proxy, adjust `trust proxy` in `src/app.js`.

## How it works

- `server.js` is the entry point. `src/app.js` holds the Express API and `src/db.js` the SQLite schema.
- `public/` is a dependency-free single-page front end (vanilla JS modules, hand-drawn SVG charts).
- Amounts are stored as integer pennies. A claim moves through **pending → approved / declined → paid**. A payment groups one or more approved claims. Undoing a payment sets those claims back to approved.
- Security: passwords are hashed with scrypt, sessions use HttpOnly cookies, login attempts are rate-limited, kids can only see their own claims, writes must be JSON, there is a strict Content-Security-Policy, and receipts are only served to the family.

## Not included (yet)

- **Real money movement.** The app records that you paid and how you paid. It doesn't connect to your bank. Adding that would need an Open Banking payment provider.
- Notifications (e.g. an email when a claim arrives).
