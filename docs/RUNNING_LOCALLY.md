# Running the attendance app on your own machine

Windows + VS Code + PowerShell, which is what you are on. Every command goes in
VS Code's own terminal: **Terminal → New Terminal**, or `` Ctrl+` ``.

---

## 1. Get the code

You already have this repository cloned. The attendance work is on a branch, so
you need to fetch it and switch to it:

```powershell
git fetch origin claude/friendly-hypatia-sm6v6h
git checkout claude/friendly-hypatia-sm6v6h
git pull origin claude/friendly-hypatia-sm6v6h
```

If `git checkout` complains that you have local changes, stash them first with
`git stash`, then run the checkout again.

If you do **not** have it cloned, or want a clean copy somewhere else:

```powershell
git clone https://github.com/helium33/Optical-Solution.git
cd Optical-Solution
git checkout claude/friendly-hypatia-sm6v6h
code .
```

`code .` opens the folder in VS Code. If PowerShell says `code` is not
recognised, open VS Code, press `Ctrl+Shift+P`, and run
**Shell Command: Install 'code' command in PATH**.

---

## 2. Install the dependencies

```powershell
npm install
```

Once, after every `git pull` that changed `package.json`.

---

## 3. Create `.env`

The app needs your Firebase keys, and `.env` is deliberately **not** in git —
this repository is public, so it must never carry project configuration.

```powershell
npm run setup:env
```

That copies `.env.example` to `.env` and then tells you exactly which values are
still blank. It also catches the Windows trap where Notepad silently saves the
file as `.env.txt`.

Fill in the six `VITE_FIREBASE_*` values from the Firebase console:
**Project settings → General → Your apps → SDK setup and configuration.**

Then check it:

```powershell
npm run check:env
```

### For running before the Cloud Functions exist

The functions that verify PINs and write punches are not deployed yet. To run
the app anyway, add these lines to the bottom of `.env`:

```ini
VITE_ALLOW_CLIENT_PUNCH=true
VITE_DEV_BRANCH_PINS=win:1111,pwint:2222,yangon:3333

# Skips the 50 m geofence, so you can test from home rather than the shop.
VITE_DEV_MODE=true
```

`/` already opens the kiosk by default — nothing to add for that.

Your three real PINs then work exactly as they will in production. They are safe
in `.env` because `.env` is gitignored — **never** put them in `.env.example`,
in the code, or in a commit message.

Two things have to be done in Firebase before any of this works. **Both** of
them, and the second is the one that is easy to miss.

---

## 3b. Two things to switch on in Firebase

### a. Anonymous sign-in

**Authentication → Sign-in method → Anonymous → Enable.**

Firestore refuses every read from a browser with no identity at all. The real
app mints a branch-scoped token from a Cloud Function; until that exists the
kiosk signs in anonymously instead.

### b. Deploy the security rules

This is the one that produces **"Missing or insufficient permissions."** on the
roster screen *after* the branch PIN is accepted. The PIN worked and the tablet
is signed in — Firestore is simply refusing to hand over `staff`, because no
rule grants it. A Firebase project denies everything it has not been told to
allow.

You cannot just deploy this repo's `firestore.rules`:
`firebase deploy --only firestore:rules` **replaces the entire ruleset**, and
this Firebase project is shared with the storefront. Deploying would delete the
storefront's rules.

So merge them:

```powershell
# 1. Firebase Console -> Firestore Database -> Rules.
#    Select everything in the editor, copy it, and save it in this folder as:
#       firestore.rules.existing

# 2. Merge this app's rules into yours:
npm run merge:rules

# 3. Read firestore.rules.merged, then paste it back into the console
#    rules editor and press Publish.
```

`merge:rules` copies your blocks through untouched, renames any helper function
whose name collides with yours (so it cannot redefine `isAdmin()` for the
storefront), warns if both rulesets claim the same collection, and refuses to
write a file that does not parse or that calls a helper nobody defines.

**After publishing, open `/attendance/diagnostics` on the running app.** It is
not a set of instructions to follow — it runs the actual checks: which Firebase
project the bundle is pointed at, what identity the browser currently holds
(signed out / anonymous / named, with its token claims), a live read against
every collection the kiosk needs, and — separately — a live **write** check
that mirrors exactly what "Add staff" does. Reading and writing are gated by
two different rules (`signedIn()` vs `isAdmin()`) evaluated against the same
token, so a roster that loads proves nothing about whether Add Staff will
work; test both. The write check creates and immediately deletes one
throwaway document at `staff/__diagnostics_probe__` — nothing else is
touched. Signed in as an admin, the page also computes whether your token's
email, `email_verified` flag and any `admin` custom claim actually satisfy
`isAdmin()` as written in this repo, so it can tell you *why* a write will
fail before you even click the button.

Neither `firestore.rules.existing` nor `firestore.rules.merged` is committed —
they are your project's access control, and this repository is public.

Once the Cloud Functions are deployed, re-run it as `npm run merge:rules -- --prod`
to switch from the development rules to the real ones.

> **What the development rules give up:** an anonymous session carries no
> claims, so they can only ask "is anyone signed in?". Anyone who can reach your
> Firebase project can read every branch's roster. That is fine for a week of
> testing with fake staff. It is not fine once real people's hours are in there.

---

## 4. Start it

```powershell
npm run dev
```

VS Code will show a "Open in Browser" popup, or Ctrl+click the address it
prints. Three screens:

| What | URL |
|---|---|
| **Kiosk** (staff clock in/out) | http://localhost:5173/attendance/kiosk |
| **Admin dashboard** | http://localhost:5173/attendance/admin |
| Storefront (the old project) | http://localhost:5173/feature |
| Diagnostics | http://localhost:5173/attendance/diagnostics |

`/` opens the kiosk directly — this repo holds both apps, but the attendance
system is the one actively worked on, so it is what "/" opens. Set
`VITE_DEFAULT_APP=storefront` in `.env` if you need the storefront back at `/`
(a real public deployment, say).

### Getting into the admin dashboard

The admin link is hidden on purpose. On the kiosk screen, **type `7860`** — on
the keypad or the keyboard, either works — and the sign-in appears. Then sign in
with Google as `kyawwinhtun564@gmail.com`.

### Seeing it without Firebase at all

```powershell
npm run preview:dev
```

Runs everything against an in-memory fake: no Firebase, no `.env`, no network.
The branch PIN there is `1234`, any 4 digits work as a staff PIN, and the
dashboard is filled with sample data. Good for looking at the design; useless
for testing anything real.

---

## 5. Checks you can run

```powershell
npm run test:logic    # 58 assertions: geofence, overtime, monthly roll-up
npm run check:i18n    # English and Myanmar have the same keys
npm run check:env     # .env has everything Firebase needs
npm run merge:rules   # merge this app's rules into your project's
npm run lint          # ESLint
npm run build         # production build
```

`npm run lint` reports 9 errors in `src/Feature/Public/` and
`src/Component/NotFound.jsx`. Those are in the original storefront code and
predate the attendance app — not something you broke.

---

## When something goes wrong

| What you see | What it means |
|---|---|
| "Firebase is not configured" | No `.env`, or it is missing keys. Run `npm run setup:env`. |
| "Missing or insufficient permissions" | Open `/attendance/diagnostics` — it names the exact collection and cause. Usually: rules not deployed, or deployed to the wrong project. See 3b. |
| Unlock fails, mentioning Anonymous sign-in | Authentication → Sign-in method → Anonymous → Enable. |
| "That is not the PIN for this branch" | `VITE_DEV_BRANCH_PINS` is not set, so it is still expecting `1234`. |
| "PIN checking is not set up on the server yet" | `VITE_ALLOW_CLIENT_PUNCH=true` is missing from `.env`. |
| Page is blank / 404 on a deep link | Restart `npm run dev`. Vite does not pick up `.env` changes while running. |
| `firebase : The term 'firebase' is not recognized` | Use `npm run firebase -- <command>`, e.g. `npm run firebase -- login`. |

**Any change to `.env` needs the dev server restarted.** Vite reads it once at
startup. Stop with `Ctrl+C`, run `npm run dev` again.

---

## Deploying the rules

See **3b** above — `npm run merge:rules`.

The Firestore rules are deliberately **not** listed in `firebase.json`, so that
a stray `firebase deploy` can never replace the storefront's ruleset by
accident. Deploy the merged file by name, or paste it into the console.

## Attendance sync to Muse POS

The apps use separate Firebase projects. Run the bridge on a trusted server
using Application Default Credentials with Firestore access to both projects.
It reads Optical `attendance` and creates Muse POS `attendance_logs`. Keep the
worker credentials and staff mapping outside both web apps.

Create a JSON mapping of Optical staff document IDs to Muse POS staff document
IDs, for example `{"optical-staff-id":"muse-pos-staff-id"}`. Use a one-to-one
mapping. Staff names are never used to match payroll records.

From Optical-Solution, check a small date range first:

```sh
node scripts/sync-muse-attendance.mjs ecommerce-f2834 store-b8644 2026-12-01 2026-12-31 /path/to/staff-map.json
```

The default is a dry run. Check the eligible and unmapped counts. Add
`--write` for a one-time transfer or `--write --watch` for a supervised worker
that listens for new logs within that date range. Roll the date range forward
before it expires. Start the worker from a service that restarts it after a
failure. Each punch has a stable destination ID, so retries do not create
duplicates. Existing POS records with those IDs, including POS admin edits,
are kept. Corrections made in Optical after an event has already been mirrored
need review in POS.

The bridge skips location bypasses and client-unverified entries by default.
Use the verified source workflow for live payroll.

### Keep imported punches on the shop computer

On the shop computer running Node 24, point the bridge at a SQLite file on
a persistent local disk. The SQLite file contains employee attendance records.
Keep it in a private folder outside Git and include it in the shop's backups.

```sh
export ATTENDANCE_OUTBOX_PATH="$HOME/attendance-sync/attendance.sqlite"
node scripts/sync-muse-attendance.mjs ecommerce-f2834 store-b8644 2026-12-01 2026-12-31 /path/to/staff-map.json --write --watch
```

The bridge uses Attendance staff IDs as the source of the mapping. It saves
each source record to SQLite before it reads or writes Muse POS. With the
outbox enabled, a Muse POS failure leaves records pending and the worker tries
again every five minutes. Unmapped staff stay pending until a corrected mapping
is loaded. The existing verification checks still determine whether a punch is
eligible for payroll.

Open the local history on the same computer using the same database path:

```sh
node scripts/view-local-attendance.mjs
```

Visit `http://127.0.0.1:3217` on that computer. The page reads SQLite, so Muse POS
quota does not affect it. Data already on disk remains after the computer is
turned off. The worker and local page need the computer to be running to serve
requests. Start both again after reboot.

When the destination recovers, drain saved records without reading Attendance
Firebase again:

```sh
node scripts/sync-muse-attendance.mjs ecommerce-f2834 store-b8644 2026-12-01 2026-12-31 /path/to/staff-map.json --write --retry-local
```

These commands persist punches that the bridge has already fetched from
Attendance Firebase. The kiosk still needs its own local/offline capture to
accept punches while the source Firebase is unavailable. The public Muse POS
site does not read this computer's loopback history page.
