# Add a Pawl — Vercel preview and real-email checklist

Run on a preview only. Nothing here activates Resend or changes login in production.

## What could be inspected (2026-11-01)

| Item | Finding |
|---|---|
| Vercel access | Stored CLI token has expired, by its own date. It was not used, and not refreshed, because that rewrites a credential. No CLI, no `.vercel` link in the worktree |
| Vercel variables | **Not read.** Whether `RESEND_API_KEY` is set in production is still unconfirmed |
| Live service worker | Public `https://pawls.club/sw.js` is the old version (`pawls-v2-1789573386029`), which stores private responses. The upgrade path in this branch was tested from that exact file |
| DNS, public | `pawls.club` SPF is mail forwarding only. No `resend._domainkey`, no `send.` records, no DMARC. So Resend is not set up for this domain under its default names. A custom setup or another sending domain cannot be ruled out |
| Resend account | No access |

## Traps

- **Do not use `go-live.sh`.** It always deploys with `--prod` and points `pawls.club` at the result. A
  preview needs `bash build-vercel.sh`, then `bunx vercel deploy --prebuilt`, with no `--prod`.
- **Scope every variable to Preview.** A key added to Production blocks unverified users at once.
- **`PUBLIC_SITE_URL` must be the preview URL.** Emails build links from it and fall back to
  `https://pawls.club`, so without it a preview email sends the tester to production.
- **Do not reuse production's `DATABASE_URL`.** Confirm the preview's value is the Neon branch.
- **Vercel deployment protection** may stop a phone from opening the QR link. Allow the test device;
  do not turn protection off for production.

## Prerequisites

- [ ] Vercel access restored by the owner (`vercel login`, or a new token).
- [ ] Neon branch created, migrated, and `pawl-db-check.mjs` passing (handoff, Rollout).
- [ ] T1 decided in the [owner checklist](PAWLS_ADD_A_PAWL_OWNER_CHECKLIST.md), because option C changes
  the migration and needs a key on the preview.
- [ ] A Resend key usable for the test, and a sender. Confirm in Resend's current documentation what
  an unverified domain may send, and to whom.
- [ ] Preview-scoped: `DATABASE_URL`, `RESEND_API_KEY`, `RESEND_FROM`, `PUBLIC_SITE_URL`.
- [ ] `POSTHOG` variables absent (D3).

## Preview runtime

Pass means every box is ticked on the deployed URL, not on localhost.

- [ ] `/` loads, and `/sw.js` shows `pawls-v3-` with a stamped number, not a placeholder.
- [ ] Login sets one session cookie and it survives a reload: one `Set-Cookie` on auth responses.
- [ ] An `/api/*` response has `Cache-Control: no-store`.
- [ ] `/my-qr` shows a code, and the same code again on a second device.
- [ ] Before migrating, or on a branch without 013: messaging and login work, `/pawl/*` answers 503.

## Real email

Use addresses you own. Note the time of each message.

- [ ] Register through a QR link in a clean browser. The email arrives, not in spam.
- [ ] The link points at the preview host.
- [ ] Open it in a **different** browser, with no invitation cookie: account verified, same invitation
  shown, confirm, first Pawl.
- [ ] Headers show SPF and DKIM passing for the sending domain.
- [ ] Refused login shows the recovery page, and a new link arrives.
- [ ] An expired or reused link offers a new one.
- [ ] Four requests within the hour for one address send three messages.
- [ ] A verified or unknown address gets the same page and no mail.
- [ ] Removing the variable on the preview returns login to `allow-unverified` with no deploy.
- [ ] Verification emails are English only: owner accepts, or they are translated first.

## Phone camera

- [ ] iPhone and Android camera apps open the printed-on-screen QR at normal distance and in daylight.
- [ ] Mail-app in-app browser: the verification link still reaches the invitation.
- [ ] A dark-mode screen and a screenshot of the code both scan.

## Service worker on a real upgrade

Needs one deploy of the old build and then this one on the same preview host, or check at production
release.

- [ ] Application → Cache Storage shows only `pawls-v3-…`, holding public paths only.
- [ ] After logout, with the network off, `/friends` and `/match` show no earlier data.

## Stop conditions

Any of these: stop, and do not continue towards production. A mail link reaching production, a
preview touching the production database, a second `Set-Cookie`, or `pawl-db-check.mjs` failing.
