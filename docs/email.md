# Email notifications (SFT-85 to SFT-89)

Sift emails a registered user once a day when a card on their shortlist changes in a way that matters. This page covers how it works, how to set it up, and what to know about sending email (the SFT-87 learning note).

## How it works

| Step     | Where                                                  | What happens                                                                                                                                                                                                                                                        |
| -------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Register | `app/[locale]/register/actions.ts`                     | The account is created unverified and a confirmation email is sent. If sending fails, the account still exists and the account page offers "Send the confirmation email again".                                                                                     |
| Confirm  | `/[locale]/verify-email?token=…`                       | Opening the link only checks it. Pressing "Confirm my email" uses it up, so a mail scanner that opens links cannot. The link works once and for 24 hours. Confirming turns notifications on, because the email asked "confirm so Sift can email you about changes". |
| Approve  | S-50 (admin review)                                    | Approving a change writes `card_change` rows (field, old value, new value). Emails fire on approval, never on detection.                                                                                                                                            |
| Digest   | `GET /api/cron/digest`, daily 05:00 UTC (08:00 Riyadh) | One email per user per day listing every shortlisted card with an approved **material** change. Only users with a confirmed email, no bounce and notifications on.                                                                                                  |
| Stop     | Account page, or the link in every digest              | One click, no sign-in. The shortlist is never touched, and changes still show on the cards. Gmail and Outlook also show their own Unsubscribe button (RFC 8058 `List-Unsubscribe` headers).                                                                         |
| Bounce   | `POST /api/email/webhook`                              | A hard bounce marks the address unverified and stops all mail. A spam complaint turns notifications off. A soft bounce changes nothing.                                                                                                                             |

**Material changes** (`lib/email/material.ts`): the seven fee fields, reward rate, reward cap, minimum income and eligibility, Sharia status, and withdrawal. A reworded description or a fixed typo sends nothing.

**Never twice.** Before sending, the digest claims a `digest_send` row that is unique per user and day. A repeated run finds the claim and skips that user. The provider also gets an idempotency key, which covers a crash between sending and recording. A change is marked `notified_at` only once everyone who should get it has been sent it. A change approved after someone's digest for the day waits until the next day for that person only.

**Code:** `apps/web/lib/email/`

- `mailer.ts`: the provider interface, Resend, and a log-only mailer.
- `verification.ts`, `digest.ts`, `material.ts`, `webhook.ts`, `preferences.ts`.
- `layout.ts`: the email HTML.

The tests run against a real in-memory PostgreSQL (PGlite) with every migration applied.

## Setting it up (SFT-85)

This needs a person with access to the domain and the Vercel project.

1. **A domain we control.** Email cannot be authenticated from `*.vercel.app`, because we cannot add DNS records to Vercel's domain. Buy or use a domain, and use a subdomain for sending, for example `mail.sift-example.com`, so its reputation is separate from the website's.
2. **Resend account.** Create an account at resend.com. Under Domains, add the sending subdomain. Resend lists DNS records to add at the domain's DNS provider:
   - **SPF**: a TXT record that lists who may send for the domain.
   - **DKIM**: a TXT record with Resend's public key. Each email is signed with the matching private key.
   - **MX** for the bounce subdomain, so bounces come back to Resend.

   Then add **DMARC** yourself: a TXT record at `_dmarc.<domain>` with the value `v=DMARC1; p=none; rua=mailto:<your address>`. Start with `p=none`, check the reports, then move to `p=quarantine`.

   Wait until Resend shows the domain as **Verified**. DNS can take from minutes to a day.

3. **API key.** In Resend, create an API key with "Sending access" only. In Vercel, go to Project, then Settings, then Environment Variables, and add these for Production:
   - `RESEND_API_KEY` = the key. Never commit it.
   - `EMAIL_FROM` = `Sift <notifications@mail.sift-example.com>`.
   - `NEXT_PUBLIC_SITE_URL` = the public site address. Links in emails use it.
   - `CRON_SECRET` = the output of `openssl rand -base64 32`. Vercel Cron sends it to the digest endpoint, and the endpoint refuses calls without it.
4. **Webhook.** In Resend, under Webhooks, add the endpoint `https://<site>/api/email/webhook` with the events `email.bounced` and `email.complained`. Copy its signing secret into Vercel as `RESEND_WEBHOOK_SECRET`.
5. **Redeploy**, then check:
   - Register with a real inbox. The confirmation email arrives in the inbox, not spam. In Gmail, "Show original" should say `SPF: PASS`, `DKIM: PASS` and `DMARC: PASS`.
   - In Vercel, under Settings, then Cron Jobs, `/api/cron/digest` is listed. "Run" it once. The function log shows `[digest] {...}`.

Until steps 1 to 3 are done, nothing breaks: emails are written to the server log instead of sent. In production, a warning is logged for each email.

**Local development:** with no `RESEND_API_KEY`, the dev server prints each email, including the confirmation link, to the terminal. To run the digest locally, set any `CRON_SECRET` and call `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/digest`.

## Learning note: sending email that arrives (SFT-87)

**Why unauthenticated mail disappears.** Anyone can write any `From:` address, so receiving servers check whether the sender is allowed to use that domain. Mail that fails the checks goes to spam or is dropped without telling anyone. A notification that lands in spam is the same as no notification.

- **SPF** (Sender Policy Framework): a DNS TXT record listing the servers allowed to send for the domain. The receiver checks the connecting server's IP against it. SPF breaks when mail is forwarded.
- **DKIM** (DomainKeys Identified Mail): the sender signs headers and body with a private key, and the public key is published in DNS. The signature survives forwarding and proves the message was not changed.
- **DMARC**: tells receivers what to do when SPF and DKIM fail _for the domain in the visible From address_ (alignment): `none`, `quarantine` or `reject`. It also sends you reports. Since 2024, Gmail and Yahoo require SPF, DKIM and DMARC for bulk senders, and a one-click unsubscribe for marketing-style mail.

**Reputation.** A new domain has none. Send a few real emails first, keep the bounce rate low (verify addresses: S-53), and never send to people who did not ask. Complaints ("Report spam") hurt most, which is why every digest has a one-click unsubscribe and a complaint turns notifications off.

**Bounces.**

- A _hard_ bounce means the address does not exist. Stop sending to it at once: repeated hard bounces get a domain blocked.
- A _soft_ bounce (mailbox full, server busy) is temporary, and the provider retries it.
- A _complaint_ is the user pressing "Report spam".

Resend reports all three by webhook. The webhook is signed, and an unsigned request must be ignored, or anyone could unsubscribe or unverify users.

**HTML email is not the web.** Clients strip `<style>` and `<link>`, ignore flexbox and grid, and Outlook on Windows renders with Word. So:

- Lay out with tables, at most 600px wide.
- Put every style inline.
- Make buttons table cells with a link inside.
- Always send a plain-text part as well.
- Escape every value that is inserted.

**Arabic and right-to-left.** Gmail and some Outlook versions ignore `dir="rtl"` on `<body>`. So `lib/email/layout.ts`:

- repeats `dir` on `<html>`, on every table and on every cell;
- adds inline `direction:rtl; text-align:right` to every text cell;
- wraps left-to-right values such as email addresses and URLs in `<span dir="ltr">`, so the bidi algorithm does not reorder them;
- keeps digits Western, as on the site (`lib/format.ts`);
- writes amounts as "450 ريال" or "SAR 450", because the new riyal sign is not in most email fonts yet.

**Testing.** For each layout change, check the email in Gmail on the web and on a phone, in Outlook, and in Apple Mail, in both languages. Tools such as Litmus or Email on Acid show many clients at once, and the free tier of mail-tester.com scores authentication and spam risk.
