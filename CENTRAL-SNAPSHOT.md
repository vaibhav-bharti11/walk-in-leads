# Central snapshot contract (v2)

One contract between the owner dashboard and each of the group's apps. Every app serves the same
JSON from `GET /central/snapshot?from=YYYY-MM-DD&to=YYYY-MM-DD`; the collector writes it into one
table in the central project; the dashboard reads only that table.

Nothing else is exchanged. No app reads another app's database, no app writes into the central
database, and the dashboard never calls an app while a page is loading.

This app, walk-in-leads, owns the guest side of that contract: check-ins, bookings, guest ratings and
the loyalty roster. Every other key is `null` here and comes from the app that owns it.

## Request

```
GET /central/snapshot?from=2026-12-01&to=2026-12-22
Authorization: Bearer <per-app token>
```

- `from` and `to` are inclusive business dates in Asia/Kolkata, `to` not before `from`, at most 400 days.
- The token is per app, held in that app's own environment as `CENTRAL_SNAPSHOT_TOKEN`.
- `401` missing or wrong token, `400` bad range, `503` the app has no token configured.
- `Cache-Control: no-store`.

## Response

```json
{
  "system": "walk-in-leads",
  "contract": 2,
  "from": "2026-12-01",
  "to": "2026-12-22",
  "generated_at": "2026-12-22T20:40:00.000Z",
  "days": [
    {
      "date": "2026-12-20",
      "outlet": "Kampai",
      "metrics": {
        "attendance_pct": null,
        "staff_present": null,
        "walkins": 15,
        "reservations": null,
        "sales": null,
        "rating": null,
        "service_report_completion": null,
        "walkin_guests": 50,
        "repeat_guests": 0,
        "repeat_customers": null,
        "feedback_responses": null,
        "avg_food": null,
        "avg_service": null,
        "customer_numbers_collected": 15,
        "customers_named": 15,
        "loyalty_members_total": 72,
        "loyalty_members_new": 15,
        "loyalty_members_complete": 1,
        "loyalty_points_issued": null,
        "loyalty_points_redeemed": null,
        "loyalty_redemptions": null,
        "loyalty_repeat_visits": null,
        "source_walkin": 9,
        "source_eazydiner": 3,
        "source_district": 2,
        "source_dineout": 1,
        "source_swiggy": null,
        "source_zomato": null,
        "source_calls": null,
        "source_other": null,
        "source_unknown": null,
        "staff_total": null,
        "staff_absent": null,
        "staff_late": null,
        "staff_half_day": null,
        "reports_scheduled": null,
        "reports_submitted": null,
        "reports_missed": null,
        "reports_awaiting": null
      }
    }
  ],
  "totals": [
    {
      "outlet": "Kampai",
      "metrics": {
        "walkins": 123,
        "walkin_guests": 384,
        "repeat_guests": 1,
        "repeat_customers": 1,
        "customer_numbers_collected": 122,
        "customer_numbers_collected_running": 307,
        "customers_named": 123,
        "reservations": 0,
        "rating": 3.8,
        "feedback_responses": 12,
        "avg_food": 3.8,
        "avg_service": 4,
        "loyalty_members_total": 74,
        "loyalty_members_new": 74,
        "loyalty_members_complete": 1,
        "source_walkin": 79,
        "source_eazydiner": 11,
        "source_district": 20,
        "source_dineout": 13,
        "source_swiggy": 0,
        "source_zomato": 0,
        "source_calls": 0,
        "source_other": 0,
        "source_unknown": 0
      }
    }
  ],
  "group": {
    "outlet": "All",
    "metrics": {
      "walkins": 485,
      "walkin_guests": 1604,
      "repeat_guests": 13,
      "repeat_customers": 3,
      "customer_numbers_collected": 482,
      "customer_numbers_collected_running": 1932,
      "customers_named": 485,
      "rating": 4.5,
      "feedback_responses": 44,
      "loyalty_members_total": 285,
      "loyalty_members_complete": 2,
      "source_walkin": 365,
      "source_eazydiner": 31,
      "source_district": 50,
      "source_dineout": 17,
      "source_swiggy": 1,
      "source_zomato": 14,
      "source_other": 7,
      "source_unknown": 0
    }
  }
}
```

Rules:

- Every `metrics` object carries **every key**, with `null` where that app has nothing. A missing
  key and a zero mean different things, so neither is used for "unknown".
- `outlet` is one of `Kampai`, `Basque`, `Embassy Elan`, `Embassy Vasant Kunj`, `Embassy Restaurant`,
  `Embassy Catering`. An app that records Embassy as one place says `Embassy Restaurant` and the
  dashboard shows it as the company line, never as either restaurant.
- `date` is the business date; a day with no activity is simply absent.
- No names, phone numbers, guest details or free text: counts and averages only.

## The seven numbers the owner asked for

| key | meaning | unit | who owns it |
| --- | --- | --- | --- |
| `attendance_pct` | staff present / staff expected | 0–100, 1 dp | geo-attendance |
| `staff_present` | people clocked in | count | geo-attendance |
| `walkins` | guest check-ins recorded | count | walk-in-leads |
| `reservations` | bookings held for that date, not cancelled | count | walk-in-leads |
| `sales` | net sales | INR | nobody yet: the Petpooja sheet already carries it, so every app returns null |
| `rating` | guest rating | 0–5, 1 dp | walk-in-leads (guest feedback) |
| `service_report_completion` | reports filed / reports scheduled | 0–100 | manager dashboard |

## Extra keys, kept because the dashboard already shows them

The Systems tab renders party size, repeat guests, staff totals and report counts. They are part of
the same object, null from every app that does not own them, so no existing tile has to change.

| key | meaning | owner |
| --- | --- | --- |
| `walkin_guests` | sum of party size | walk-in-leads |
| `repeat_guests` | check-ins by a guest who had visited before | walk-in-leads |
| `repeat_customers` | guests with two or more check-ins (window rows only) | walk-in-leads |
| `feedback_responses` | guest ratings collected that day | walk-in-leads |
| `customer_numbers_collected` | distinct phone numbers captured | walk-in-leads |
| `customers_named` | guests who gave a name (the name itself never leaves the app) | walk-in-leads |
| `avg_food`, `avg_service` | mean of the two feedback questions, null when nobody answered them | walk-in-leads |
| `loyalty_members_new` | guests enrolled | walk-in-leads |
| `loyalty_members_total` | running count enrolled on or before that day, per outlet | walk-in-leads |
| `loyalty_members_complete` | running count that satisfy the owner's member rule (see below) | walk-in-leads |
| `loyalty_points_issued` | points awarded by logged visits | walk-in-leads |
| `loyalty_points_redeemed` | points spent | walk-in-leads |
| `loyalty_redemptions` | redemptions | walk-in-leads |
| `loyalty_repeat_visits` | visits by a guest who had an earlier logged visit | walk-in-leads |
| `source_*` | the booking-source split (see below) | walk-in-leads |
| `staff_total` | people expected that day | geo-attendance |
| `staff_absent`, `staff_late`, `staff_half_day` | counts | geo-attendance |
| `reports_scheduled`, `reports_submitted`, `reports_missed`, `reports_awaiting` | counts | manager dashboard |

## Where the guests came from

Nine buckets, one metric key each. They always add up to that row's `walkins`.

| key | the app's own label |
| --- | --- |
| `source_walkin` | `Walk-in` |
| `source_eazydiner` | `EazyDiner` |
| `source_district` | `District` |
| `source_dineout` | `Dineout` |
| `source_swiggy` | a custom label naming Swiggy (`SWIGGY`, `Swiggy`) |
| `source_zomato` | a custom label naming Zomato (`ZOMATO`, `ZOMATO/ED`) |
| `source_calls` | a custom label naming a phone booking (`call`, `phone`, `telephone`) |
| `source_other` | any other custom label, such as a staff member's name |
| `source_unknown` | no source recorded at all: check-ins captured before the app asked for one |

Swiggy, Zomato and Phone are now options on the app's check-in form, alongside Walk-in, District,
EazyDiner and Dineout. Check-ins captured before they were options carry the label staff typed into
the custom box, and the split still recognises those by name (`SWIGGY`, `ZOMATO/ED`, `Phone booking`)
rather than folding them into `other`. Blank is `unknown`, never `other`: an unlabelled historical
row is a gap in the record, not a channel. No existing record was re-labelled.

## Loyalty members under the owner's rule

The owner counts a loyalty member only when the roster holds **a name, a phone number and a birth
date** for that guest. Two keys report the roster:

- `loyalty_members_total` — everyone on the roster.
- `loyalty_members_complete` — only the guests the owner's rule counts.

The birth date itself never leaves the app: the app reports presence, not the date. On real data
(22 Dec 2026) the roster holds 285 guests and only 2 of them carry a birth date, so the two figures
are far apart and both are true. Any screen that says "loyalty members" should say which of the two
it means.

## Window totals

A daily count cannot be added up into a range total: a guest who came on three days is one number in
the range and three in the sum. So the response also carries, per outlet, the exact figure for the
window that was asked for, in `totals`.

- `customer_numbers_collected` — distinct guests in the window.
- `customer_numbers_collected_running` — distinct guests on file from the first record through the
  end of the window, so an outlet with no visits in the window still carries its figure.
- `repeat_customers` — guests with two or more check-ins inside the window.
- `feedback_responses` and `rating` — every response given in the window, averaged.
- Every other count — the exact window total, not a sum of daily rows that might be missing a day.
- `loyalty_members_total` and `loyalty_members_complete` — the running figure at the end of the
  window. They are numbers, including `0`, because the roster is read and an empty roster is zero.

`totals` lists every outlet with a check-in, a guest on file or a roster row, so an outlet that was
quiet in the window still appears with its zeros and its on-file figure.

## The company line

`group` is the same shape as one `totals` row, for all outlets together. It exists because distinct
and repeat counts cannot be recovered by adding the outlet rows: on real data the five outlet rows
add up to 41 repeat customers while the company has 43, because two guests visited twice across two
outlets and so are nobody's repeat customer at either one.

Use `group` for any company-wide tile — distinct guests, repeat guests, the company rating, the
company source split. Use `totals` for per-outlet tiles. Never add outlet rows to get a company
distinct count.

A day where the source answered with nothing stays `null`, not `0`. Zero is only used when the source
says the event happened zero times: an empty loyalty ledger reports `0` points, while a day with no
ledger at all reports `null`.

## Notifications

A write should not wait for the next scheduled pass. Two ways in, both to the collector, both with
`Authorization: Bearer <NOTIFY_SECRET>`:

- **push**: `POST /central-notify` with `{ "system": "...", "windows": [{ from, to, days, totals }] }`,
  which the app fills with the windows it just recomputed. The walk-in app does this on every check-in,
  booking and feedback submission.
- **pull**: `POST /central-notify` with `{ "system": "...", "refresh": [{ from, to }] }`, which makes the
  collector fetch those windows from that app itself. This is for apps that can only signal "something
  changed", such as a database trigger, so a single count never overwrites a day's totals.

A missed notification is covered by the six-hourly reconcile pass, which collects every window again.

## Collector and staleness

The collector runs on a schedule, calls each app, and upserts into
`central_daily_metrics (system, outlet, date, metrics, fetched_at)` in the central project.
`fetched_at` is when that row was last refreshed from its app. The dashboard reads that table and
shows the age of the figure; a stale row keeps its last good numbers instead of falling to zero.

## What changed in v2

- `contract` is `2`.
- Added the booking-source split: `source_walkin`, `source_eazydiner`, `source_district`,
  `source_dineout`, `source_swiggy`, `source_zomato`, `source_calls`, `source_other`, `source_unknown`.
- Added `loyalty_members_complete` (the owner's name + number + birth date rule) and `repeat_customers`.
- Added `group`, the company line.
- `totals` now carries every metric for the window, not just the two number counts.
- Loyalty member counts are numbers, including `0`, wherever the roster was read; in v1 a day with no
  members on the roster was `null`.
- The range average now covers every feedback response, not the first 500 rows of the table.

Nothing was removed and no key changed meaning, so a v1 reader keeps working.
