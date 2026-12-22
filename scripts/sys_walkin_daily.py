#!/usr/bin/env python3
"""SysWalkinDaily: build the finance workbook's walk-in tab from the leads feed.

The tab is an upsert, never an append. A business day keeps gaining check-ins after its first
write - the backfilled tab was 23 short on its last three days for exactly that reason - so the
writer rewrites the window it covers and leaves every row outside that window alone.

Two inputs, one output:

  feed  the JSON from GET /central/snapshot (contract 2) on the walk-in-leads app
  tab   the tab as it is now, header row included, straight from the Sheets API
  out   the complete tab body to write back, header first

Usage:
  python3 sys_walkin_daily.py --feed feed.json --tab tab.json --from 2026-12-01 \
      --out body.json [--captured-at "2026-12-23 05:10 Asia/Kolkata"] [--full]

  --full ignores the existing rows and rebuilds the whole tab from the feed. Use it once, to put
  the src_unknown column in place across the history; after that the rolling window is enough.

Nothing here talks to Google. The caller reads the tab, runs this, and writes the body back.
"""

import argparse
import json
import sys

# The first ten columns keep the order the tab has today, so anything reading A to J is untouched.
# The four source buckets the app now records get their own columns rather than being folded into
# src_other, and captured_at_ist moves to the end.
HEADER = [
    'date_ist', 'outlet', 'guests', 'pax_total', 'repeat_guests',
    'src_walkin', 'src_district', 'src_eazydiner', 'src_dineout', 'src_other',
    'src_swiggy', 'src_zomato', 'src_calls', 'src_unknown', 'captured_at_ist',
]

# The finance workbook carries one Embassy line, so the three Embassy outlets the app records are
# summed into it. Everything else is one to one.
OUTLET_ROLLUP = {
    'Kampai': 'Kampai',
    'Basque': 'Basque',
    'Embassy Elan': 'Embassy Restaurant',
    'Embassy Vasant Kunj': 'Embassy Restaurant',
    'Embassy Restaurant': 'Embassy Restaurant',
}

# feed metric -> tab column, for the columns that are a straight copy
METRIC_COLUMN = {
    'guests': 'walkins',
    'pax_total': 'walkin_guests',
    'repeat_guests': 'repeat_guests',
    'src_walkin': 'source_walkin',
    'src_district': 'source_district',
    'src_eazydiner': 'source_eazydiner',
    'src_dineout': 'source_dineout',
    'src_other': 'source_other',
    'src_swiggy': 'source_swiggy',
    'src_zomato': 'source_zomato',
    'src_calls': 'source_calls',
    'src_unknown': 'source_unknown',
}

OUTLET_ORDER = {'Kampai': 0, 'Basque': 1, 'Embassy Restaurant': 2}


def number(value):
    """A count that came back null, or that this feed does not carry, stays blank.

    Blank says "not reported"; zero says "counted, and there were none". The tab must never
    turn the first into the second.
    """
    if value is None:
        return ''
    try:
        return int(value)
    except (TypeError, ValueError):
        return ''


def feed_rows(feed, window_from, captured_at, split_reported=True):
    """One row per business date per workbook outlet, rolled up and windowed."""
    if feed.get('system') != 'walk-in-leads':
        raise SystemExit(f"feed is for {feed.get('system')!r}, not walk-in-leads")
    # Contract 1 carries the walk-in counts but no source split. That is a feed that does not
    # report those columns, not a feed that counted zero of them: the columns are written blank.
    contract = int(feed.get('contract') or 0)
    if contract < 1:
        raise SystemExit(f"feed carries contract {contract!r}: no counts to write")
    rows = {}
    for day in feed.get('days') or []:
        date = day.get('date') or ''
        if not date or date < window_from:
            continue
        outlet = OUTLET_ROLLUP.get(day.get('outlet'))
        if not outlet:
            raise SystemExit(f"unmapped outlet {day.get('outlet')!r} on {date}: refusing to guess")
        metrics = day.get('metrics') or {}
        # A day row can exist for a rating or a loyalty entry with no check-ins at all. This is a
        # walk-in tab, so a day with no check-ins gets no row rather than a row of zeros.
        if metrics.get('walkins') is None:
            continue
        row = rows.setdefault((date, outlet), {column: [] for column in METRIC_COLUMN})
        for column, metric in METRIC_COLUMN.items():
            if column.startswith('src_') and not split_reported:
                # The feed does not report this column at all: blank, never zero.
                continue
            value = number(metrics.get(metric))
            if value != '':
                row[column].append(value)
            elif column.startswith('src_'):
                # A feed that carries the split enumerated the day, so a missing bucket is a zero.
                row[column].append(0)
    return {
        key: [key[0], key[1]] + [sum(row[column]) if row[column] else '' for column in METRIC_COLUMN] + [captured_at]
        for key, row in rows.items()
    }


def existing_rows(tab_values):
    """The tab's current body as { (date, outlet): row }, header and blanks dropped."""
    body = {}
    for row in tab_values or []:
        if not row or len(row) < 2:
            continue
        date = str(row[0]).strip()
        outlet = str(row[1]).strip()
        if not date or date == HEADER[0] or not outlet:
            continue
        # Pad an older 11-column row to the new shape; an untouched row keeps blanks, not zeros.
        padded = list(row) + [''] * (len(HEADER) - len(row))
        body[(date, outlet)] = padded[:len(HEADER)]
    return body


def source_split_reported(feed):
    """Does this feed carry a source split at all? Contract 1 does not."""
    for day in feed.get('days') or []:
        if any(key.startswith('source_') for key in (day.get('metrics') or {})):
            return True
    return False


def merge(tab_values, feed, window_from, captured_at, full=False):
    fresh = feed_rows(feed, window_from, captured_at, source_split_reported(feed))
    body = {} if full else existing_rows(tab_values)
    before = len(body)
    replaced = sum(1 for key in fresh if key in body)
    added = sum(1 for key in fresh if key not in body)
    # A row whose figures did not move keeps the stamp it already had, so a run with nothing new
    # writes a byte-identical body. captured_at_ist then means "when this row last changed".
    unchanged = 0
    for key, row in fresh.items():
        previous = body.get(key)
        if previous and [str(value) for value in previous[2:14]] == [str(value) for value in row[2:14]]:
            row[-1] = previous[-1]
            unchanged += 1
    body.update(fresh)
    ordered = [HEADER] + [body[key] for key in sorted(body, key=lambda k: (k[0], OUTLET_ORDER.get(k[1], 9), k[1]))]
    return ordered, {
        'rows_before': before,
        'rows_after': len(body),
        'rows_written_from_feed': len(fresh),
        'rows_replaced': replaced,
        'rows_added': added,
        'rows_kept_outside_window': len(body) - len(fresh),
        'rows_unchanged': unchanged,
        'window_from': window_from,
        'captured_at': captured_at,
        'mode': 'full' if full else 'rolling',
        'source_split': 'reported' if source_split_reported(feed) else 'not reported: source columns left blank',
    }


def self_test():
    feed = {
        'system': 'walk-in-leads', 'contract': 2,
        'days': [
            {'date': '2026-12-01', 'outlet': 'Kampai', 'metrics': {'walkins': 3, 'walkin_guests': 9, 'repeat_guests': 1, 'source_walkin': 2, 'source_swiggy': 1, 'source_unknown': None}},
            {'date': '2026-12-01', 'outlet': 'Embassy Elan', 'metrics': {'walkins': 2, 'walkin_guests': 4, 'repeat_guests': 0, 'source_walkin': 2, 'source_unknown': None}},
            {'date': '2026-12-01', 'outlet': 'Embassy Vasant Kunj', 'metrics': {'walkins': 5, 'walkin_guests': 12, 'repeat_guests': 2, 'source_district': 5, 'source_unknown': None}},
            {'date': '2026-12-01', 'outlet': 'Embassy Restaurant', 'metrics': {'walkins': 1, 'walkin_guests': 2, 'repeat_guests': 0, 'source_zomato': 1, 'source_unknown': None}},
            {'date': '2026-11-30', 'outlet': 'Kampai', 'metrics': {'walkins': 1, 'walkin_guests': 2, 'repeat_guests': 0, 'source_walkin': 1}},
        ],
    }
    tab = [
        HEADER[:11],
        ['2026-11-30', 'Kampai', 1, 2, 0, 1, 0, 0, 0, 0, '2026-12-04 01:57 Asia/Kolkata'],
        ['2026-11-01', 'Basque', 4, 8, 0, 4, 0, 0, 0, 0, '2026-12-04 01:57 Asia/Kolkata'],
    ]
    body, summary = merge(tab, feed, '2026-12-01', '2026-12-23 05:10 Asia/Kolkata')
    assert body[0] == HEADER, body[0]
    rows = {(row[0], row[1]): row for row in body[1:]}
    # Embassy Elan, Vasant Kunj and the company line roll into one Embassy row.
    embassy = rows[('2026-12-01', 'Embassy Restaurant')]
    assert embassy[2:5] == [8, 18, 2], embassy
    # Zomato and an unrecorded source each have their own column, and neither is folded into other.
    # A bucket the feed did not report on a day it does report the split is a counted zero.
    assert embassy[9] == 0, embassy           # src_other
    assert embassy[11] == 1, embassy          # src_zomato
    assert embassy[13] == 0, embassy          # src_unknown
    kampai = rows[('2026-12-01', 'Kampai')]
    assert kampai[2:5] == [3, 9, 1], kampai
    assert kampai[5] == 2, kampai                     # src_walkin
    assert kampai[13] == 0, kampai                    # a null count is blank, not zero
    # A row outside the window is kept, an old row inside it is replaced, and no row appears twice.
    assert ('2026-11-01', 'Basque') in rows
    assert ('2026-11-30', 'Kampai') in rows
    assert summary['rows_added'] == 2 and summary['rows_replaced'] == 0
    assert summary['rows_kept_outside_window'] == 2
    assert len(body) - 1 == 4
    # A feed row with no check-ins (a rating-only day) does not become a row of zeros.
    quiet = merge([], {'system': 'walk-in-leads', 'contract': 2, 'days': [
        {'date': '2026-12-04', 'outlet': 'Kampai', 'metrics': {'walkins': None, 'rating': 4, 'feedback_responses': 1}},
        {'date': '2026-12-04', 'outlet': 'Basque', 'metrics': {'walkins': 2, 'walkin_guests': 4}},
    ]}, '2026-12-04', 'now')
    assert [row[1] for row in quiet[0][1:]] == ['Basque'], quiet[0]
    # A full rebuild is exactly the feed and nothing else: rows it does not carry are dropped.
    full_body, full_summary = merge(tab, feed, '2026-11-01', 'now', full=True)
    assert len(full_body) - 1 == 3, full_body
    assert full_summary['rows_kept_outside_window'] == 0
    assert ('2026-11-01', 'Basque') not in {(row[0], row[1]) for row in full_body[1:]}
    # A row whose figures did not move keeps its stamp, so re-running with nothing new is a no-op.
    stamped = merge(tab, feed, '2026-12-01', '2026-12-24 07:00 Asia/Kolkata')
    again = merge(stamped[0], feed, '2026-12-01', '2026-12-24 08:00 Asia/Kolkata')
    assert json.dumps(again[0]) == json.dumps(stamped[0]), 'a quiet run must not rewrite the body'
    assert again[1]['rows_unchanged'] == again[1]['rows_written_from_feed']
    moved = merge(stamped[0], feed, '2026-11-29', '2026-12-24 09:00 Asia/Kolkata')
    assert moved[1]['rows_unchanged'] < moved[1]['rows_written_from_feed'], moved[1]
    # Contract 1 has no source split: the run proceeds and the source columns are blank, not zero.
    v1 = {
        'system': 'walk-in-leads', 'contract': 1,
        'days': [{'date': '2026-12-05', 'outlet': 'Kampai',
                  'metrics': {'walkins': 4, 'walkin_guests': 11, 'repeat_guests': 0, 'rating': None}}],
    }
    v1_body, v1_summary = merge([], v1, '2026-12-05', 'now')
    v1_row = v1_body[1]
    assert v1_row[2:5] == [4, 11, 0], v1_row
    assert all(v1_row[i] == '' for i in range(5, 14)), v1_row
    assert v1_summary['source_split'].startswith('not reported'), v1_summary
    # Contract 2 with a bucket the app counted as zero keeps the zero, and a null stays blank.
    mixed = {
        'system': 'walk-in-leads', 'contract': 2,
        'days': [{'date': '2026-12-06', 'outlet': 'Kampai',
                  'metrics': {'walkins': 2, 'walkin_guests': 5, 'repeat_guests': 0,
                              'source_walkin': 2, 'source_swiggy': 0, 'source_zomato': None}}],
    }
    mixed_body, mixed_summary = merge([], mixed, '2026-12-06', 'now')
    assert mixed_body[1][5] == 2 and mixed_body[1][10] == 0 and mixed_body[1][11] == 0, mixed_body[1]
    assert mixed_summary['source_split'] == 'reported', mixed_summary
    # An unmapped outlet stops the run rather than quietly landing in the wrong line.
    try:
        merge([], {'system': 'walk-in-leads', 'contract': 2, 'days': [{'date': '2026-12-01', 'outlet': 'Flavor Palate', 'metrics': {}}]}, '2026-12-01', 'now')
    except SystemExit:
        pass
    else:
        raise AssertionError('an unmapped outlet must stop the run')
    print('self-test ok')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--feed')
    parser.add_argument('--tab')
    parser.add_argument('--from', dest='window_from')
    parser.add_argument('--out')
    parser.add_argument('--captured-at')
    parser.add_argument('--full', action='store_true')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if not (args.feed and args.window_from and args.out):
        parser.error('--feed, --from and --out are required')
    with open(args.feed, encoding='utf-8') as handle:
        feed = json.load(handle)
    tab = []
    if args.tab and not args.full:
        with open(args.tab, encoding='utf-8') as handle:
            tab = json.load(handle)
    captured = args.captured_at or ''
    body, summary = merge(tab, feed, args.window_from, captured, full=args.full)
    with open(args.out, 'w', encoding='utf-8') as handle:
        json.dump(body, handle)
    print(json.dumps(summary, indent=1))


if __name__ == '__main__':
    sys.exit(main())
