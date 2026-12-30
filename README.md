# Feed planner

A shared baby log for feeds, sleep, diapers, weight and notes, with next-feed predictions, a likely schedule, trends and 12-hours-by-12-weeks readiness. Installs on a phone from the browser (Add to Home Screen) and works offline.

This repository holds code only. The log lives in a Firebase project (Firestore), and people sign in with Google or an email and password. Firestore security rules limit access to a list of member email addresses.

## Setup

1. Hosted with GitHub Pages from the `main` branch.
2. `config.js` holds the Firebase web config (public by design).
3. In Firebase: enable Google and Email/Password sign-in, add the Pages domain to Authorized domains, create Firestore, and set rules that allow only the members' emails.
4. On each phone, open the Pages address, sign in, then Add to Home Screen (iPhone: Share, then Add to Home Screen).

Predictions are patterns from the log, not medical advice.
