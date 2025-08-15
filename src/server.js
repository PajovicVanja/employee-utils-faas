const express = require('express');

const app = express();
app.use(express.json());

// --- Health ---
app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

// --- POST /audit ---
// Logs a single structured audit line to container logs; returns {ok:true}
app.post('/audit', (req, res) => {
  try {
    const { service, event, entityId, meta } = req.body || {};
    const timestamp = new Date().toISOString();
    const record = {
      ts: timestamp,
      service: service || 'unknown',
      event: event || 'unknown',
      entityId: entityId ?? null,
      meta: meta || {}
    };
    console.log('[AUDIT]', JSON.stringify(record)); // visible in Render logs
    return res.status(200).json({ ok: true, timestamp });
  } catch (e) {
    return res.status(400).json({ ok: false, error: String(e) });
  }
});

// --- POST /availability-check ---
// Validates weekly availability slots for overlaps and optional business-hour bounds.
// Time strings are "HH:MM:SS". Days: 1=Mon..7=Sun
app.post('/availability-check', (req, res) => {
  try {
    const { slots, businessHours } = req.body || {};
    if (!Array.isArray(slots)) {
      return res.status(400).json({ ok: false, error: '`slots` must be an array' });
    }

    // businessHours: [{dayNumber, fromTime, toTime}]
    const bhMap = new Map();
    if (Array.isArray(businessHours)) {
      for (const bh of businessHours) {
        const dn = toInt(bh.dayNumber);
        if (!dn) continue;
        bhMap.set(dn, { from: toMinutes(bh.fromTime), to: toMinutes(bh.toTime) });
      }
    }

    const normalized = slots.map((s, idx) => {
      const d = toInt(s.day_of_week);
      const from = toMinutes(s.time_from);
      const to = toMinutes(s.time_to);
      if (!d || Number.isNaN(from) || Number.isNaN(to) || from >= to) {
        throw new Error(`Invalid slot at index ${idx}`);
      }
      return { day: d, from, to, location_id: s.location_id ?? null };
    });

    // detect overlaps (same day)
    const overlaps = [];
    for (let i = 0; i < normalized.length; i++) {
      for (let j = i + 1; j < normalized.length; j++) {
        const a = normalized[i], b = normalized[j];
        if (a.day !== b.day) continue;
        const overlap = !(a.to <= b.from || b.to <= a.from);
        if (overlap) overlaps.push({ a: i, b: j });
      }
    }

    // out-of-bounds vs businessHours
    const outOfBounds = [];
    for (let i = 0; i < normalized.length; i++) {
      const s = normalized[i];
      const bh = bhMap.get(s.day);
      if (bh) {
        if (s.from < bh.from || s.to > bh.to) outOfBounds.push(i);
      }
    }

    return res.status(200).json({
      ok: overlaps.length === 0 && outOfBounds.length === 0,
      overlaps,
      outOfBounds
    });
  } catch (e) {
    return res.status(400).json({ ok: false, error: String(e) });
  }
});

function toInt(x) {
  const n = Number.parseInt(x, 10);
  return Number.isFinite(n) ? n : 0;
}
function toMinutes(hms) {
  if (typeof hms !== 'string') return NaN;
  const [h, m, s] = hms.split(':').map(v => Number.parseInt(v, 10));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return NaN;
  const sec = Number.isFinite(s) ? s : 0;
  return h * 60 + m + sec / 60;
}

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`employee-utils-container listening on port ${PORT}`);
});
