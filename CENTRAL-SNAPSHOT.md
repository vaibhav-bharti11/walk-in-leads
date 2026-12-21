# Central snapshot contract (v1)

One contract between the owner dashboard and each of the group's apps. Every app serves the same
JSON from `GET /central/snapshot?from=YYYY-MM-DD&to=YYYY-MM-DD`; the collector writes it into one
table in the central project; the dashboard reads only that table.

Nothing else is exchanged. No app reads another app's database, no app writes into the central
database, and the dashboard never calls an app while a page is loading.

## Request

```
GET /central/snapshot?from=2026-12-01&to=2026-12-21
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
  "contract": 1,
  "from": "2026-12-01",
  "to": "2026-12-21",
  "generated_at": "2026-12-21T15:10:00.000Z",
  "days": [
    {
      "date": "2026-12-20",
      "outlet": "Kampai",
      "metrics": {
        "attendance_pct": null,
        "staff_present": null,
        "walkins": 41,
        "reservations": 6,
        "sales": null,
        "rating": 4.3,
        "service_report_completion": null,
        "walkin_guests": 96,
        "repeat_guests": 11,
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
  ]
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
| `repeat_guests` | guests who had visited before | walk-in-leads |
| `feedback_responses` | guest ratings collected that day | walk-in-leads |
| `customer_numbers_collected` | distinct phone numbers captured that day | walk-in-leads |
| `customers_named` | guests who gave a name that day (the name itself never leaves the app) | walk-in-leads |
| `avg_food`, `avg_service` | mean of the two feedback questions, null when nobody answered them | walk-in-leads |
| `loyalty_members_new` | guests enrolled that day | walk-in-leads |
| `loyalty_members_total` | running count enrolled on or before that day, per outlet | walk-in-leads |
| `loyalty_points_issued` | points awarded by logged visits that day | walk-in-leads |
| `loyalty_points_redeemed` | points spent that day | walk-in-leads |
| `loyalty_redemptions` | redemptions that day | walk-in-leads |
| `loyalty_repeat_visits` | visits by a guest who had an earlier visit | walk-in-leads |
| `staff_total` | people expected that day | geo-attendance |
| `staff_absent`, `staff_late`, `staff_half_day` | counts | geo-attendance |
| `reports_scheduled`, `reports_submitted`, `reports_missed`, `reports_awaiting` | counts | manager dashboard |

## Window totals

A daily count cannot be added up into a range total: a guest who came on three days is one number in
the range and three in the sum. So the response also carries, per outlet, the exact figure for the
window that was asked for:

```json
"totals": [
  { "outlet": "Kampai", "metrics": { "...": null, "customer_numbers_collected": 412, "customer_numbers_collected_running": 903 } }
]
```

`customer_numbers_collected_running` is the distinct count from the first record through the end of
the window, so a running figure never depends on adding daily rows.

A day where the source answered with nothing stays `null`, not `0`. Zero is only used when the source
says the event happened zero times: an empty loyalty ledger reports `0` points, while a day with no
ledger at all reports `null`.

`totals` is optional; an app that has no range figure omits it. The dashboard uses it for
"numbers collected in the range" and falls back to nothing rather than to a sum of daily counts.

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
