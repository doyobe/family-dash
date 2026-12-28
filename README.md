# Family Dash

A household hub for phones and a shared kitchen screen: today at a glance, calendars, meals, shopping, medicines, to-dos and chores.
Your data stays in one SQLite database on your own computer.

## Start it

Needs Node 24 or newer.

```sh
npm install
npm run build
npm start
```

Open http://localhost:3000 and enter the setup code printed in the terminal. The computer has to stay on and awake for the hub to work.

## Use it on phones and tablets

The hub only accepts connections from its own computer until you put HTTPS in front of it. [Tailscale](https://tailscale.com) is a simple way to do that without opening your home network to the internet:

1. Install Tailscale on the computer and on each phone or tablet, signed in to the same tailnet.
2. Run `tailscale serve --bg 3000`. It prints an `https://….ts.net` address.
3. Put that address in `.env` as `PUBLIC_URL` (copy `.env.example`) and restart the hub.
4. Open the address on each device, sign in with the household password and pick a profile. Then use **Add to Home Screen** in the browser's share or main menu.

## Connect Google Calendar

1. In [Google Cloud Console](https://console.cloud.google.com), create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen for **External** users. Publish it to **production**: while it is in testing, Google ends each connection after 7 days. You will see an "unverified app" warning when connecting, because the app is your own.
3. Create an OAuth client of type **Web application**. Add the redirect address `<PUBLIC_URL>/api/google/callback`, for example `http://localhost:3000/api/google/callback`. Google needs HTTPS for anything other than localhost.
4. Put the client ID and secret in `.env` and restart.
5. In the hub, go to **Settings → Calendars → Connect Google account**. Each person connects their own while using their own profile. Only their main calendar is shown until you switch others on.

Changes made in the hub go to Google straight away. Changes made in Google appear within about two minutes.

## Who can do what

| | See | Tick off, add shopping | Change everything |
|---|---|---|---|
| Guest | ✓ | | |
| Child | ✓ | ✓ | |
| Adult (needs a PIN) | ✓ | ✓ | ✓ |

Notes and calendars marked "adults only" are hidden from children and guests. A kitchen screen left on an adult profile shows them to everyone, so use a child or guest profile there.

## Meals

Save recipes with one ingredient on each line, then pick them for each day. **Shop for meals** puts the ingredients on the shopping list, added to whatever is already there, after you untick what you have.

## Medicines

For adults only. Add each medicine with its active ingredients and the limits printed on the packet. When you record a dose, the hub warns you if it is too soon or over the most allowed in 24 hours. Combined products can list several ingredients, such as "Paracetamol 500mg, caffeine 65mg". Medicines that share any ingredient are counted together for that ingredient, so list every one and spell it the same way each time. The form shows what a medicine will be counted as and which others share it.

It is a memory aid, not medical advice. It counts doses, not how much was in each one, and it knows only what has been recorded and the limits you typed in.

Marking something as running low adds it to the pharmacy list. Expiry dates show on adults' Today screen from 30 days before.

## Siri and Shortcuts

Make a key in **Settings → Siri and Shortcuts**; the hub then shows the steps. The same endpoint works from anything:

```sh
curl https://your-address/api/capture -H "Authorization: Bearer fd_…" \
  -H "Content-Type: application/json" -d '{"type":"shopping","text":"milk, 2x bread"}'
```

`type` is `shopping`, `task` or `note`. A task can end with a day, such as "Ring the dentist tomorrow".

## Backups

A copy of the database is saved in `data/backups` every day and the last 14 are kept. They are on the same disk, so copy them elsewhere now and then. To restore, stop the hub, delete `data/family.db`, `data/family.db-wal` and `data/family.db-shm`, copy a backup to `data/family.db`, and start again.

`data/secret.key` protects the saved Google access. Without it, a restored hub works but Google accounts must be reconnected.

## Development

Run `npm run dev:server` and `npm run dev:web` in two terminals, then open http://localhost:5173. Check with `npm run typecheck` and `npm test`.

## Still to build

- **Phase 2:** pantry and freezer stock, repeat prescriptions, health and pet records.
- **Phase 3:** documents, bills and renewals, home and vehicle maintenance, contacts, gift lists, reminders by push or email, kiosk mode with night dimming.
