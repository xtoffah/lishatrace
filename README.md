# Lishatrace

Fresh produce traceability from farm or market to F4E kitchen. Pilot version, December 2026.

## What is here

- The repository root: the installable web app (works offline, GPS, camera, sync queue), served by GitHub Pages.
- `backend/Code.gs`: the Google Apps Script that stores everything in the "Lishatrace Pilot Data" Sheet and saves photos to the Drive folder "Lishatrace photos".
- `test/`: a local copy of the backend and an end-to-end test (`node test/mock-server.js`, then `python3 test/e2e.py`).

## Roles

| Role | Sees |
| --- | --- |
| staff, broker | Their assigned kitchens; Collect, Load, Deliver; their own delivery notes |
| admin | Everything: assignments, trace, recall, sources, impact, activity log, F4E preview |
| f4e | Summary, masked trace and impact. No farmer names, phones, photos or staff names |

Logins live in the Staff tab of the Sheet. Set `active` to `no` to switch a login off. Changing a PIN logs that person out everywhere.

## Configuration

`config.js` holds the Apps Script Web app URL. Bump `CACHE` in `sw.js` when releasing, so phones pick up the new version.
