// Event-driven half of the central contract: the moment a guest checks in, books or leaves feedback,
// this app recomputes the affected windows and posts them to the collector, so the dashboard reflects
// the change within seconds. Fire and forget: a failed notification never delays or fails a guest.
import { buildSnapshotDays } from './central.mjs';

const WINDOWS = [1, 7, 30];

export function createNotifier(env = process.env, fetchImpl = fetch) {
  const url = env.CENTRAL_NOTIFY_URL;
  const token = env.CENTRAL_NOTIFY_TOKEN;
  if (!url || !token) return { enabled: false, notify: async () => {} };
  return {
    enabled: true,
    /** @param {{leads:Array, feedback:Array, reservations:Array, date:string}} input */
    async notify({ leads, feedback, reservations, date }) {
      const to = date;
      const windows = [...WINDOWS.map((n) => {
        const from = new Date(Date.parse(`${to}T00:00:00Z`) - (n - 1) * 864e5).toISOString().slice(0, 10);
        return { from, to };
      }), { from: `${to.slice(0, 7)}-01`, to }];
      const payload = {
        system: 'walk-in-leads',
        contract: 1,
        generated_at: new Date().toISOString(),
        windows: windows.map(({ from, to: end }) => {
          const snapshot = buildSnapshotDays({ leads, feedback, reservations, from, to: end });
          return { from, to: end, days: snapshot.days, totals: snapshot.totals };
        }),
      };
      try {
        await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        // The six-hourly reconcile pass is the backstop.
      }
    },
  };
}
