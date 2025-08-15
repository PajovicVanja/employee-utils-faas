const {
  graphql,
  parse,
  validate,
  execute,
  GraphQLSchema,
  GraphQLObjectType,
  GraphQLString,
  GraphQLBoolean,
  GraphQLList,
  GraphQLInt,
  GraphQLNonNull,
  GraphQLInputObjectType,
  GraphQLScalarType,
  Kind
} = require('graphql');

// --- custom DateTime scalar ---
const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  description: 'ISO-8601 date-time string',
  serialize(value) {
    const d = value instanceof Date ? value : new Date(value);
    return d.toISOString();
  },
  parseValue(value) { return new Date(value); },
  parseLiteral(ast) { return ast.kind === Kind.STRING ? new Date(ast.value) : null; }
});

// --- helper functions (same logic as REST) ---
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
function checkAvailability(slots, businessHours) {
  // BH map: dayNumber -> {from,to}
  const bhMap = new Map();
  if (Array.isArray(businessHours)) {
    for (const bh of businessHours) {
      const dn = toInt(bh.dayNumber);
      if (!dn) continue;
      bhMap.set(dn, { from: toMinutes(bh.fromTime), to: toMinutes(bh.toTime) });
    }
  }

  const normalized = slots.map((s, idx) => {
    const d = toInt(s.dayOfWeek);
    const from = toMinutes(s.timeFrom);
    const to = toMinutes(s.timeTo);
    if (!d || Number.isNaN(from) || Number.isNaN(to) || from >= to) {
      throw new Error(`Invalid slot at index ${idx}`);
    }
    return { day: d, from, to, location_id: s.locationId ?? null };
  });

  const overlaps = [];
  for (let i = 0; i < normalized.length; i++) {
    for (let j = i + 1; j < normalized.length; j++) {
      const a = normalized[i], b = normalized[j];
      if (a.day !== b.day) continue;
      const overlap = !(a.to <= b.from || b.to <= a.from);
      if (overlap) overlaps.push({ a: i, b: j });
    }
  }

  const outOfBounds = [];
  for (let i = 0; i < normalized.length; i++) {
    const s = normalized[i];
    const bh = bhMap.get(s.day);
    if (bh) {
      if (s.from < bh.from || s.to > bh.to) outOfBounds.push(i);
    }
  }
  return { ok: overlaps.length === 0 && outOfBounds.length === 0, overlaps, outOfBounds };
}

// --- GraphQL types ---
const OverlapType = new GraphQLObjectType({
  name: 'Overlap',
  fields: { a: { type: new GraphQLNonNull(GraphQLInt) }, b: { type: new GraphQLNonNull(GraphQLInt) } }
});

const AvailabilityCheckResultType = new GraphQLObjectType({
  name: 'AvailabilityCheckResult',
  fields: {
    ok: { type: new GraphQLNonNull(GraphQLBoolean) },
    overlaps: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(OverlapType))) },
    outOfBounds: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(GraphQLInt))) }
  }
});

const ServiceInfoType = new GraphQLObjectType({
  name: 'ServiceInfo',
  fields: {
    status: { type: new GraphQLNonNull(GraphQLString) },
    now: { type: new GraphQLNonNull(DateTime) },
    version: { type: new GraphQLNonNull(GraphQLString) }
  }
});

const AuditResultType = new GraphQLObjectType({
  name: 'AuditResult',
  fields: {
    ok: { type: new GraphQLNonNull(GraphQLBoolean) },
    timestamp: { type: new GraphQLNonNull(DateTime) }
  }
});

// inputs
const SlotInput = new GraphQLInputObjectType({
  name: 'AvailabilitySlotInput',
  fields: {
    dayOfWeek: { type: new GraphQLNonNull(GraphQLInt) }, // 1..7
    timeFrom: { type: new GraphQLNonNull(GraphQLString) }, // "HH:MM:SS"
    timeTo: { type: new GraphQLNonNull(GraphQLString) },
    locationId: { type: GraphQLString }
  }
});
const BHInput = new GraphQLInputObjectType({
  name: 'BusinessHoursInput',
  fields: {
    dayNumber: { type: new GraphQLNonNull(GraphQLInt) },
    fromTime: { type: new GraphQLNonNull(GraphQLString) },
    toTime: { type: new GraphQLNonNull(GraphQLString) }
  }
});

// --- schema ---
const QueryType = new GraphQLObjectType({
  name: 'Query',
  fields: {
    health: {
      type: new GraphQLNonNull(ServiceInfoType),
      resolve: () => ({ status: 'ok', now: new Date(), version: process.env.VERSION || '1.0.0' })
    },
    checkAvailability: {
      type: new GraphQLNonNull(AvailabilityCheckResultType),
      args: {
        slots: { type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(SlotInput))) },
        businessHours: { type: new GraphQLList(new GraphQLNonNull(BHInput)) }
      },
      resolve: (_, { slots, businessHours }) => checkAvailability(slots, businessHours)
    }
  }
});

const MutationType = new GraphQLObjectType({
  name: 'Mutation',
  fields: {
    logAudit: {
      type: new GraphQLNonNull(AuditResultType),
      args: {
        service: { type: GraphQLString },
        event: { type: GraphQLString },
        entityId: { type: GraphQLString },
        meta: { type: GraphQLString } // JSON as string (optional)
      },
      resolve: (_, { service, event, entityId, meta }) => {
        const timestamp = new Date().toISOString();
        let metaParsed = {};
        try { metaParsed = meta ? JSON.parse(meta) : {}; } catch { metaParsed = { raw: meta }; }
        const record = {
          ts: timestamp,
          service: service || 'unknown',
          event: event || 'unknown',
          entityId: entityId ?? null,
          meta: metaParsed
        };
        console.log('[AUDIT]', JSON.stringify(record));
        return { ok: true, timestamp };
      }
    }
  }
});

const schema = new GraphQLSchema({ query: QueryType, mutation: MutationType, types: [OverlapType, AvailabilityCheckResultType, ServiceInfoType, AuditResultType, DateTime] });

// simple express-compatible handler
async function handleGraphQL(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    const { query, variables, operationName } = req.body || {};
    if (!query || typeof query !== 'string') {
      return res.status(400).json({ errors: [{ message: 'Body must be JSON with {query, variables?}' }] });
    }
    const doc = parse(query);
    const validationErrors = validate(schema, doc);
    if (validationErrors.length) {
      return res.status(400).json({ errors: validationErrors.map(e => ({ message: e.message })) });
    }
    const result = await execute({
      schema,
      document: doc,
      variableValues: variables,
      operationName
    });
    const status = result.errors?.length ? 400 : 200;
    return res.status(status).json(result);
  } catch (e) {
    console.error('GraphQL error', e);
    return res.status(500).json({ errors: [{ message: String(e?.message || e) }] });
  }
}

module.exports = { schema, handleGraphQL };
