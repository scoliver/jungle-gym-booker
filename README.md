# 🐒 Jungle Gym Booker

This books the Port Moody Rec Complex **Sunday 8:45am Jungle Gym** for you. Booking opens 25 hours before class, which is **Saturday 7:45am**.

- **On your phone:** open the web app and tap **Book** on any Sunday, weeks or months ahead.
- **In the cloud:** each Saturday morning a free GitHub robot wakes up. If a queued Sunday is coming up, it signs in to PerfectMind a couple of minutes early. At exactly 7:45 it registers your child and confirms. If the Book button isn't there yet, it keeps trying for 15 minutes.
- When it finishes, the app shows **✓ Booked** or what went wrong. If a run fails, GitHub also emails you.

Your phone doesn't need to be on, and neither does any computer.

---

## One-time setup (about 10 minutes; you can do it all on your phone)

### 1. Make the repository
1. Sign in at github.com (a free account is fine).
2. Create a **new public repository** called `jungle-gym-booker`.
3. Add every file from this folder, keeping the folder structure. The workflow file must end up at `.github/workflows/book.yml`. On a phone, use **Add file → Create new file**, type that full path as the name, and paste in the contents.

> Public repos get free GitHub Pages and unlimited robot minutes. Only class dates are visible in it. Your password and your child's name go in encrypted secrets that nobody can read.

### 2. Add your PerfectMind login (encrypted)
Go to **Settings → Secrets and variables → Actions → New repository secret** and add these three:

| Name | Value |
|---|---|
| `PM_EMAIL` | the email you use to sign in to Port Moody registration |
| `PM_PASSWORD` | your password there |
| `PARTICIPANTS` | your child's first name as it appears on your account, e.g. `Mia` (for more than one child: `Mia,Leo`) |

### 3. Turn on the app page
**Settings → Pages → Build and deployment:** Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`, then **Save**.
About a minute later the app is live at `https://YOUR-USERNAME.github.io/jungle-gym-booker/`.

### 4. Make a token so the app can save your choices
1. Go to github.com → your photo → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Repository access: **Only select repositories** → `jungle-gym-booker`.
3. Permissions: **Contents → Read and write** and **Actions → Read and write**.
4. Set the expiration to a year, generate the token, and copy it.

### 5. Open the app
Open the app link on your phone. Paste the token and save. Then use **Share → Add to Home Screen** so it works like an app.

---

## Using it
- **Book**: queues that Sunday. The card shows when the robot will book it.
- **Book now**: appears once booking is open (within 25 hours of class). Tap it if you added a Sunday late.
- **Test run**: also appears once booking is open. The robot goes through every step but **stops before the final confirm button**, so you can check that it works.
- **Try again / Remove**: for a Sunday that didn't book.
- **Robot activity**: tap a run to see its log. Each run also saves **screenshots** of every page it saw, under *Artifacts* at the bottom of the run page.

## Good to know
- **Fees:** the class shows a $2.35 program fee. If your account has a pass or membership that covers it, checkout is $0 and the robot completes it. If checkout asks for **card details**, the robot stops and the app shows **Needs you**. It never types a card number. If your account has a saved card and you're OK with it being charged, add a repository *variable* (not a secret) `ALLOW_PAYMENT` = `true`.
- **Time zone:** B.C. has been on Pacific Time (UTC-7) year-round since 2026, and the robot uses that.
- **GitHub timing:** scheduled runs can start late when GitHub is busy. The robot is scheduled to start checking from 5am every Saturday, and whichever run wakes up first waits for 7:45:00 exactly.
- **Other classes or times:** edit `defaults` in `bookings.json` (classId and time). If booking opens at a different time of day, also change the `cron` line in `.github/workflows/book.yml` (it's in UTC, so local time + 7 hours).
- If the repo goes 60 days with no activity, GitHub pauses scheduled robots. Using the app counts as activity.
