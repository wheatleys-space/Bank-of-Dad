# Bank of Dad

A family app for expenses, cabana bookings and Dad's Taxi.

- **Expenses:** kids add what they spent (with an optional receipt photo); a parent approves or declines.
- **Cabana:** a calendar for day and night bookings. Kids ask for sleepovers, parents book the indoor trainer. No double bookings.
- **Dad's Taxi:** kids request a lift, Dad accepts or declines.
- **Trips:** a shared holiday planner (`trips/`) for itineraries, flights, points and budgets. Everyone in the family can see it; parents can edit, and wider family can be added just for trips.
- **Family:** parents add or remove family members, including wider family who only see Trips.

## How it's built

- Two web pages, `index.html` (Bank of Dad) and `trips/index.html` (Trips), hosted on GitHub Pages.
- Data and logins live in the shared MoveWell Supabase project. Everything this app creates starts with `bod_` (tables, functions, and the `bod-receipts` storage bucket), and nothing belonging to MoveWell is touched.
- `supabase/setup.sql` creates the tables and the access rules. It's safe to run more than once.
- `config.js` holds the Supabase project URL and publishable (anon) key. These are meant to be public; the access rules in the database decide who can see what. Never put the service role key or database password here.

## First run

1. Run `supabase/setup.sql` in the Supabase SQL Editor.
2. Add the project URL and publishable key to `config.js`.
3. The first person to sign in becomes a parent. Add the rest of the family in the Family tab; they then choose **Create account** with that email.
4. To make email confirmation links come back to this app, add the app's link under Supabase > Authentication > URL Configuration > Redirect URLs.
