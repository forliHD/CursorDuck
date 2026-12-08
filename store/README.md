# Store release

Texts for the next release (here: 1.11.0). Not part of the extension package.

| File | Chrome Web Store | Edge Add-ons | Firefox AMO |
|---|---|---|---|
| `description-en.txt`, `description-de.txt` | dashboard, by hand | Partner Center, by hand | by hand (the API could do it) |
| `release-notes-en.txt`, `release-notes-de.txt` | part of the description | part of the description | sent by `store-publish.mjs` |

Neither the Chrome Web Store API nor the Edge Add-ons API edits listing texts.
The summaries (short descriptions) stay as they are.

## Reviewer notes (Edge and AMO)

> 1.11.0 keeps the duck out of playing videos (only the position of the picture
> is read, locally), adds the setting "stays at the edge", optional names for the
> ducklings (stored locally) and two plain links in the popup. No new
> permissions, no network access, no data collection. No build step: the package
> holds the source as written.

## Privacy answers

PRIVACY.md changes with 1.11.0 (video position is looked at, duckling names and
the edge setting are stored). Nothing leaves the device, so these stay as they are:

- Chrome Web Store, data usage: no data category ticked; the three
  certifications stay ticked. Single purpose and the justifications for
  `storage`, `activeTab` and the content script on all sites are unchanged.
- Edge Add-ons: no personal information accessed, collected or transmitted.
- Firefox: `data_collection_permissions: none` (set by `tools/build.py`).

## Publishing by API

`node tools/store-publish.mjs <chrome|edge|firefox> <zip>` is a dry run and
sends nothing. `--submit` uploads and submits for review. In GitHub, run the
workflow "Store release" (manual only); it takes the zips from the GitHub
release of the tag.

Not yet tried against the real stores. First run: one store at a time.

### Credentials (created by the owner, stored as secrets of the GitHub environment `stores`)

| Secret | Where it comes from |
|---|---|
| `CWS_SERVICE_ACCOUNT_JSON` | Google Cloud project with "Chrome Web Store API" enabled, a service account without roles, a JSON key for it; add its e-mail in the developer dashboard under Account. 2-step verification must be on. |
| `CWS_PUBLISHER_ID` | developer dashboard, publisher settings |
| `EDGE_PRODUCT_ID` | Partner Center, the extension's overview ("Product ID", a GUID, not the store ID) |
| `EDGE_CLIENT_ID`, `EDGE_API_KEY` | Partner Center, "Publish API". The key expires after a few weeks (see the Expiry column) and has to be renewed. |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | addons.mozilla.org/developers/addon/api/key/ |

Give the environment `stores` yourself as required reviewer, so no run starts
without your click.
