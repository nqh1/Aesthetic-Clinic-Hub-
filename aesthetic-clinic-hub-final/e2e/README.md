# Browser end-to-end tests

Test tooling only — nothing here is part of the app bundle. Each test file starts its own servers on
free ports with explicit settings (no `.env` file is read), so the tests never touch your
development database or a running dev server.

```bash
npm run e2e:install      # once: puppeteer-core and axe-core in e2e/ only
npm run test:e2e         # all files below (≈ 5 minutes)
npm run ui:audit         # the layout/accessibility audit with per-page detail
```

Needs Google Chrome (set `CHROME_PATH` if it is not in the default location) and, for
`api-mode.test.js`, a local MongoDB.

| File | What it proves |
| --- | --- |
| `mock-mode.test.js` | Demo mode with **no API server**: public pages, all four demo accounts sign in through the demo panel and are kept out of other roles' areas, the full booking workflow (request → clinic accepts → patient cancels), password reset and sign-up say nothing was sent, **zero `/api` or `/media` requests**, no console errors. |
| `api-mode.test.js` | The **production build** (`VITE_USE_MOCK_API=false`) against the Express API and a disposable database: no demo accounts or mock data, booking/accept/cancel stored in MongoDB, a failed booking (503) is shown as a failure and stores nothing, reset via the development outbox (token kept out of the address bar), sign-up without a fake SMS step (Argon2id hash, not a demo account). With the **API down**: errors are shown, no demo data appears, sign-in fails visibly. |
| `ui-quality.test.js` | 36 pages (public, patient, clinic, doctor, admin) at 390, 768 and 1440 px: no sideways scrolling and no serious/critical axe-core WCAG 2.1 AA violations (decorative `aria-hidden` text is the one documented exception); a visible focus indicator on every element reached with Tab. |

**Database safety.** `api-mode.test.js` uses `MONGODB_URI_E2E` (default
`mongodb://127.0.0.1:27017/aesthetic_clinic_hub_e2e_test`) and refuses anything that is not on this
machine or whose name does not end in `_test`. It resets that database with the seed CLI (with the
explicit `--confirm=<name>`) and drops it at the end.
