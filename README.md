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

The hub only accepts connections from its own computer until you put HTTPS in front of it. There are two good ways: Tailscale, where each device joins your private network, or [Cloudflare](#sign-in-with-cloudflare), where people sign in with their email at your own web address. Both can run at once.

With [Tailscale](https://tailscale.com):

1. Install Tailscale on the computer and on each phone or tablet, signed in to the same tailnet.
2. Run `tailscale serve --bg 3000`. It prints an `https://….ts.net` address.
3. Put that address in `.env` as `PUBLIC_URL` (copy `.env.example`) and restart the hub.
4. Open the address on each device, sign in with the household password and pick a profile. Then use **Add to Home Screen** in the browser's share or main menu.

## Sign in with Cloudflare

This puts the hub at your own address, such as `hub.example.com`. A Cloudflare Tunnel connects the hub's computer to Cloudflare without opening your router, and Cloudflare Access only lets through the emails you list. The domain has to be on your Cloudflare account.

Do these in order. **Once step 4 is done the address is on the internet, so Access has to be in place first.**

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **Zero Trust → Integrations → Identity providers** and add **One-time PIN**, which emails people a code. Any other provider that gives Access an email works too.
2. Go to **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private**. Add your public hostname with the path left empty, and a policy that **allows** only your household's **emails**. Set **Session Duration** to a month, the longest there is. Create it, then edit it and copy the **Application Audience (AUD) Tag** from **Additional settings**.
3. Put these in `.env` and restart the hub:
   ```sh
   PUBLIC_URL=https://hub.example.com
   CF_ACCESS_TEAM=your-team.cloudflareaccess.com
   CF_ACCESS_AUD=the-tag-you-copied
   ```
4. Go to **Networking → Tunnels → Create a tunnel** and run the command it shows on the hub's computer. Then, under **Routes → Add route → Published application**, choose your hostname with the service URL `http://localhost:3000`, or whichever port the hub uses.
5. Open the address in a private window. You should see Cloudflare's sign-in page, not the hub.

Then give each person their email in **Settings → People**. Signing in with that email opens their profile, with no household password or PIN. Anyone else you let through picks a profile and needs its PIN.

- The hub checks Cloudflare's signature on every request that arrives through it. If it cannot, it refuses and the server log says why; a wrong team or AUD tag is the usual reason.
- When a sign-in runs out, the app keeps working on its saved copy and shows a **Sign in** button. Changes wait until then.
- **Settings → Signed-in devices → Sign out** makes a device ask for the household password again. To shut someone out completely, also take their email out of the Access policy and revoke their sessions there.
- For a wall display, sign in with an email that is not on anyone's profile if you have one. It needs signing in again when the session ends, and stays a wall display.
- Google Calendar needs the new `<PUBLIC_URL>/api/google/callback` adding in Google Cloud.
- Shortcuts cannot sign in to Cloudflare. To use them, edit the application and under **Destinations → Public path overrides** add `/api/capture`, and nothing else. It still needs a key made in the hub.

## Using it away from the hub

Phones and tablets keep a copy, so the app opens and works without a connection. This needs one of the `https://` addresses above; over plain `http://` only the hub's own computer can do it.

On an iPhone, open the address in Safari, choose **Share → Add to Home Screen**, then open it from the new icon, sign in and wait a few seconds while still connected. The icon keeps its own copy, separate from Safari's.

- **Works offline:** shopping, to-dos, ticking off chores, pantry, notes, countdowns, planned dinners, recipes, recording doses, and the calendar from about 6 weeks back to 8 weeks ahead.
- **Needs the hub:** settings, shops, setting up chores and medicines, **Shop for meals**, Gemini, moving a repeating event or deleting its whole series, and signing in or switching profile.

A bar at the top says when you are not connected and how many changes are waiting. They are sent when the app is open and the hub can be reached; iPhones do not let web apps do this in the background. If two people change the same detail, the one that reaches the hub last wins. Anything the hub turns down is shown in the bar.

Doses recorded on other devices cannot be seen while offline, so ask before giving one. A dose recorded offline is always added to the log, with a notice if it turns out to be too close to another.

The copy includes medicines on adult profiles and opens without a PIN, so keep a passcode on the phone. Signing out removes it. Signing out a lost device in **Settings** takes effect when that device next connects.

## Wall display

For a tablet that stays in the kitchen. On the tablet, open an adult profile and choose **Settings → Wall displays → Make this device a wall display**. The adult profile closes and the tablet belongs to nobody: anyone can tick things off, edit the pantry and add shopping without a PIN, and medicines and anything marked adults only stay hidden.

- Text can be normal, large or largest, and the screen can dim to a faint clock at night. A tap wakes it. Change these from an adult's phone in the same place.
- Left on another page, it goes back to Today after 5 minutes. An open recipe stays for an hour.
- To do something only an adult can, choose **Settings → Use your own profile** and enter your PIN. It goes back after 3 minutes without a touch.

It asks the tablet to stay awake, which on an iPad needs iPadOS 18.4 or later when opened from the Home Screen. Setting **Auto-Lock** to **Never** in the iPad's display settings does the same. Dimming darkens the picture, not the backlight. **Guided Access**, in the iPad's accessibility settings, keeps it on this app.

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

Notes and calendars marked "adults only" are hidden from children and guests. A kitchen screen left on an adult profile shows them to everyone, so make it a wall display instead.

## Meals

Save recipes with one ingredient on each line, then pick them for each day. **Shop for meals** puts the ingredients on the shopping list, added to whatever is already there, after you untick what you have.

## Pantry

List what is worth tracking under **Pantry**, such as freezer meat and staples. Marking something as running low adds it to the shopping list. When you shop for meals, anything in stock starts unticked.

## Meal ideas from Gemini

Optional, and for adult profiles only. With a key set up, **Meals** can plan dinners around your pantry and house rules, swap a meal, suggest dinners from a photo of the fridge, and import or adapt recipes. Everything is a draft until you approve it.

1. Create a key at [Google AI Studio](https://aistudio.google.com) and turn on billing for it.
2. Put it in `.env` as `GEMINI_API_KEY` and restart. Set `GEMINI_MODEL` to use a different model.

Read [Google's terms](https://ai.google.dev/gemini-api/terms) before you do. As of December 2026 they say:

- In the UK, EEA and Switzerland, apps may only use the paid service.
- Users must be 18 or over, and apps must not be aimed at, or likely to be used by, under-18s. The hub keeps these features off child and guest profiles, but whether a family hub is allowed is for you to judge.
- The API is meant for professional or business purposes, not consumer use.

What is sent: pantry items, meal names and ingredients, house rules, and any recipe or photo you choose. Names, calendars, notes and medicines are never sent, so leave them out of the house rules too. The hub asks Google not to store requests, and does not keep the photos.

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

- **Phase 2:** repeat prescriptions, health and pet records.
- **Phase 3:** documents, bills and renewals, home and vehicle maintenance, contacts, gift lists, reminders by push or email.
