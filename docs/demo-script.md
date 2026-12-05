# Final demo script

**15 minutes of demo, on the deployed public site, never localhost.** The Sprint Review slot is 30 minutes, so this leaves 15 for questions. Two people: a **driver** at the keyboard and a **narrator**. Rehearse it twice with a timer; if a part overruns, cut the "if time allows" lines, never a requirement.

Every one of the sixteen functional requirements is shown at least once. The table at the end maps each to the minute it appears.

## Before the demo (the day before)

1. **Real data is in** (S-38, SFT-78): the three demo banks were crawled in production, their cards reviewed and published. Every published figure was checked by hand against the bank's page.
2. **Something waits in the queue.** Crawl one demo bank so **Admin → Requests** holds at least one new-card request and, if possible, a change request:
   `railway ssh -- node /app/apps/ingest/dist/main.js --bank <slug>` (see [runbook](runbook.md#re-run-a-crawl)). A crawl takes several minutes: never start one live.
3. **Accounts:** a visitor account that is already verified (for the shortlist), and the admin account. Sign both out. Have the passwords in a password manager, not on screen.
4. **Browser:** a clean profile, zoom 125%, two tabs: `https://<production-domain>/ar` and `https://<production-domain>/en/admin/login`. Turn off notifications. Have the phone (or devtools mobile view) ready for the comparison table.
5. **Fallback:** screenshots of every step in `sift-screenshots/` in case the network fails. Say so if you switch to them.

## The script

### 0:00 – 1:00 · The problem (narrator)

> Saudi banks publish credit-card terms across dozens of pages, in two languages, and change them without notice. Sift is one bilingual catalogue where every figure links back to the page the bank published it on, and the catalogue keeps itself current.

### 1:00 – 5:00 · A visitor finds a card (driver, Arabic first)

| Time | Do                                                                                         | Say                                                                                                            | FR  |
| ---- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | --- |
| 1:00 | Open `/ar`. Scroll the catalogue.                                                          | No sign-in needed. Real cards from three banks. The whole layout is right-to-left, not mirrored text.          | FR1 |
| 1:40 | Filter **cashback**. Point at a card that offers cashback and points.                      | A card with two reward types shows under each.                                                                 | FR3 |
| 2:00 | Add **annual fee** max and **Sharia-compliant**.                                           | Sharia status is only what the bank publishes; we never infer it.                                              | FR4 |
| 2:20 | Clear filters. Search a bank name, then a card name.                                       |                                                                                                                | FR5 |
| 2:40 | Sort by **annual fee**, then by **reward rate**.                                           |                                                                                                                | FR6 |
| 3:00 | Switch to English (language toggle). Open one card.                                        | Fees, rewards as structured tiers, conditions, eligibility.                                                    | FR2 |
| 3:40 | Point at the **official source** link and the **verified on** date. Click the source link. | Every figure traces back to the bank. The date is refreshed every time we re-check, even when nothing changed. | FR8 |
| 4:10 | Back. Tick **compare** on four cards, open the comparison. Try a fifth: it refuses.        | Side by side, up to four.                                                                                      | FR7 |
| 4:40 | _If time allows:_ show the comparison on the phone.                                        |                                                                                                                |     |

### 5:00 – 6:30 · An account and a shortlist

| Time | Do                                                                                   | Say                                               | FR   |
| ---- | ------------------------------------------------------------------------------------ | ------------------------------------------------- | ---- |
| 5:00 | Open **Register**: show the form (do not submit; email verification takes a minute). | Registration verifies the email address.          | FR9  |
| 5:20 | **Sign in** with the prepared visitor account.                                       |                                                   | FR9  |
| 5:40 | Save two cards to the shortlist. Sign out, sign in again, open **Shortlist**.        | It's still there on a later visit, on any device. | FR10 |

### 6:30 – 13:00 · The administrator and the pipeline

| Time  | Do                                                                                                                                   | Say                                                                                                                                                                                                      | FR         |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 6:30  | Sign out. Open `/en/admin` as the visitor: refused. Sign in as the admin.                                                            | The role is checked on the server for every admin page.                                                                                                                                                  | FR11       |
| 7:00  | **Admin → Banks → New**: fill in a bank with its official URLs, save. (Or open an existing demo bank's page.)                        | A bank is registered by its official site. The crawler only ever visits those hosts.                                                                                                                     | FR13       |
| 7:40  | **Admin → Crawl runs**. Open the demo bank's latest run.                                                                             | The worker runs on its own on Railway. This run fetched N pages, found M card pages, compared with the previous run. Every error with its URL.                                                           | FR14, FR16 |
| 8:40  | **Admin → Requests**. Open a new-card request.                                                                                       | It found the card page and an open-weight model extracted it into a draft. Nothing is public yet: every card waits here.                                                                                 | FR14, FR15 |
| 9:20  | Review field by field: accept most, correct one value, show the page text beside it.                                                 | Each field is accepted or corrected against the page the bank published.                                                                                                                                 | FR15       |
| 10:00 | **Approve**. Open the public site in the other tab: the card is there, with today's verification date.                               | Only now is it public.                                                                                                                                                                                   | FR15, FR8  |
| 10:40 | Back in **Requests**: show a change request (or a "Found on a re-check" badge).                                                      | Re-checks flag new, changed and withdrawn cards for review. A changed card shows only the fields that differ.                                                                                            | FR16       |
| 11:30 | Explain the guards, pointing at a run marked **Suspect**, if there is one, or at the run list.                                       | A card missing once is not archived. Three successful runs in a row without it raise a withdrawal request. A run that finds 40% fewer cards is stopped, so one broken crawl never empties the catalogue. | FR16       |
| 12:20 | **Admin → Cards**: edit a card's fee, save; archive a card; show it is gone from the public catalogue; restore and publish it again. | Everything the pipeline does, an admin can also do by hand.                                                                                                                                              | FR12       |

### 13:00 – 15:00 · How it is built (narrator, one slide)

> Two services that share only the database: the web app on Vercel, and a long-running worker on Railway that crawls politely, renders JavaScript pages in a headless browser, and calls the model. Every merge passes CI before it deploys. The AI is behind an interface; the model is an open-weight one and can be swapped by changing two variables.

Close with the URL on screen.

## Coverage

| FR  | Requirement                                                                                   | Shown at           |
| --- | --------------------------------------------------------------------------------------------- | ------------------ |
| 1   | Browse available credit cards from supported banks                                            | 1:00               |
| 2   | View each card's fees, benefits, reward conditions and eligibility                            | 3:00               |
| 3   | Filter by reward type, with multi-type cards under each                                       | 1:40               |
| 4   | Filter by annual fee and Sharia compliance                                                    | 2:00               |
| 5   | Search by card name or issuing bank                                                           | 2:20               |
| 6   | Sort by annual fee or reward rate                                                             | 2:40               |
| 7   | Compare up to four selected cards side by side                                                | 4:10               |
| 8   | View each card's official source link and last verification date                              | 3:40, 10:00        |
| 9   | Register an account and sign in                                                               | 5:00               |
| 10  | Save cards to a personal shortlist and return to it later                                     | 5:40               |
| 11  | Authenticate as an authorised administrator                                                   | 6:30               |
| 12  | Add, edit, publish and archive card listings                                                  | 12:20              |
| 13  | Register a supported bank by its official website URL                                         | 7:00               |
| 14  | Discover every card on a registered bank site and extract each into a draft with an AI API    | 7:40, 8:40         |
| 15  | Hold every discovered card as a pending request an administrator must approve before display  | 8:40 – 10:00       |
| 16  | Periodically re-check registered bank sites for new, changed or withdrawn cards and flag them | 7:40, 10:40, 11:30 |

## If something goes wrong live

- **The site is slow or down:** switch to the screenshots and say so. Check Vercel → Deployments afterwards.
- **No request waiting in the queue:** say the queue was cleared during rehearsal, and show FR15 with **Admin → Cards → New** instead: a card saved as a draft is not on the public site until it is published.
- **Asked to "crawl now":** don't. Say a crawl takes several minutes and show the last run's record; offer to start one after the demo with the `--bank` command.
