# SysWalkinDaily writer

`sys_walkin_daily.py` keeps the finance workbook's `SysWalkinDaily` tab in step with the
walk-in-leads app, which is the only place check-ins are actually recorded.

The tab in `1ZRZZ149rOMP97IJeBgEXgcqGEHhUu1Y61zN5GSMw9oU` was written once, on 4 December 2026, from
a CSV backfill, and never touched again. It was also 23 short on its last three days by the time it
was written, because a business day keeps gaining check-ins after its first write. That is why this
is an upsert and never an append.

## Three rules

1. **Blank is not zero.** Blank says "the feed does not report this". Zero says "counted, and there
   were none". A payload with no source split (contract 1) leaves every `src_*` column blank; it
   never writes zeros there. `--self-test` pins this.
2. **Never append.** The writer replaces the rows inside the window it is given and leaves every row
   outside it alone. Appending would duplicate days, and a day rewritten twice would double-count.
3. **A bad or partial feed writes nothing.** No HTTP 200, no `walk-in-leads` system, or no day row
   carrying a numeric `walkins`, and the run stops without writing. An outlet it cannot map stops
   the run rather than landing in the wrong line.

## Inputs

- **Feed:** `GET https://walk-in-leads.antideploy.com/central/snapshot?from=YYYY-MM-DD&to=YYYY-MM-DD`
  with `Authorization: Bearer <CENTRAL_SNAPSHOT_TOKEN>`. Contract 1 carries walk-in counts and no
  source split; contract 2 adds the split and the company line. The writer reads `days` only.
- **Token:** the vault item **"Walk-in leads central snapshot token"**. Copy it into the sandbox with
  `tools vault write-file --name "Walk-in leads central snapshot token" --key password --return-channel app_chat`
  and read the returned path inside the command that needs it. Never print it.
- **The tab as it is now:** `tools google-sheets read-range --spreadsheet-id 1ZRZZ149rOMP97IJeBgEXgcqGEHhUu1Y61zN5GSMw9oU --range 'SysWalkinDaily!A1:O200' --include values --json`

## Commands

First run, or after the feed gains columns (rewrites the whole history from the feed):

```bash
python3 scripts/sys_walkin_daily.py --feed /tmp/live_feed.json --from 2026-04-04 --full \
  --captured-at "$(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M') Asia/Kolkata" --out /tmp/body.json
```

Every cycle after that, a rolling window that keeps everything older:

```bash
python3 scripts/sys_walkin_daily.py --feed /tmp/live_feed.json --tab /tmp/tab_now.json \
  --from "$(TZ=Asia/Kolkata date -d '14 days ago' +%F)" \
  --captured-at "$(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M') Asia/Kolkata" --out /tmp/body.json
```

Then write `/tmp/body.json` to `SysWalkinDaily!A1` with `valueInputOption=RAW`, and only if the
summary shows something changed (see below). Self-test:

```bash
python3 scripts/sys_walkin_daily.py --self-test
```

## What `captured_at_ist` means

**When the row last changed, not when it was last looked at.** A row whose figures did not move
keeps the stamp it already had, so a run with nothing new produces a byte-identical body and the
caller can skip the write. If a successor treats the stamp as "last checked", every hourly run will
rewrite all 158 rows and the diff becomes useless.

## Columns

`date_ist | outlet | guests | pax_total | repeat_guests | src_walkin | src_district | src_eazydiner |
src_dineout | src_other | src_swiggy | src_zomato | src_calls | src_unknown | captured_at_ist`

`guests` is the app's `walkins`, `pax_total` is `walkin_guests`. The first ten columns keep the
order the tab has always had; the four newer source buckets and the unknown bucket follow, and
`captured_at_ist` is last (it used to be column K).

Outlets are rolled up to the workbook's three lines: `Kampai`, `Basque`, and `Embassy Restaurant`,
which is Embassy Elan, Embassy Vasant Kunj and Embassy Connaught Place summed. Any other outlet
stops the run.

## Who writes it

The walk-in feed writer owns this tab. The Petpooja refresh agent does not write it. A backup of the
tab as it stood before the first full pass is kept outside the repo.
