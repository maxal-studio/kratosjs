/**
 * The Lua scripts of the Redis job store. Every state change is one script, so it is atomic
 * whatever number of web and worker processes share the Redis. Keys all start with the store's
 * base `{prefix}` (one hash tag: one slot).
 *
 * A job is the hash `<base>:j:<id>` with `m` (its metadata as JSON, instants in ms, no data),
 * `d` (its data, as the app's JSON, never decoded here: cjson would round big numbers) and `t`
 * (the claim token while it runs). Indexes:
 *
 * - `<base>:delayed` zset runAt: queued jobs not due yet (all queues)
 * - `<base>:q:<queue>` zset (100 - priority) * 2^42 + runAt: queued jobs that are due
 * - `<base>:leases` zset leaseUntil: running jobs
 * - `<base>:s:<state>` and `<base>:s:all` zset createdAt: lists and counts
 * - `<base>:fin:<state>` zset finishedAt: pruning
 * - `<base>:u:<sha256>` string id: the holder of a unique key
 * - `<base>:sa:<schedule>` set: a schedule's queued and running jobs (overlap)
 * - `<base>:seen:<id>`: an outbox job already relayed (7 days)
 * - `<base>:sched` hash name → JSON; `<base>:workers` hash id → JSON
 */

const PRELUDE = /* lua */ `
local base = ARGV[1]
local NULL = cjson.null
local function v(x) if x == NULL then return nil end return x end
local function jkey(id) return base .. ':j:' .. id end
local function readyScore(r) return (100 - r.priority) * 4398046511104 + r.runAt end

local function load(id)
  local m = redis.call('HGET', jkey(id), 'm')
  if not m then return nil end
  return cjson.decode(m)
end
local function save(id, r) redis.call('HSET', jkey(id), 'm', cjson.encode(r)) end

-- Call before a script's first HSET/ZADD/SET when the change must go through on a full Redis
-- (noeviction): Redis refuses commands that need memory only until a script's first write, and
-- this one (a field no job has) frees memory as far as Redis knows. A running job keeps its
-- lease and can be settled; only new jobs are refused.
local function writeWhenFull(id) redis.call('HDEL', jkey(id), '-') end

local function moveState(id, from, to, createdAt)
  if from then redis.call('ZREM', base .. ':s:' .. from, id) end
  redis.call('ZADD', base .. ':s:' .. to, createdAt, id)
end

local function releaseUnique(id, r)
  local key = v(r.uniqueKey)
  if key then
    if redis.call('GET', base .. ':u:' .. key) == id then redis.call('DEL', base .. ':u:' .. key) end
  end
  r.uniqueKey = NULL
end

-- Lua has no rollback: a bad instant must be refused before a script's first write.
local function checkInstant(x)
  if type(x) ~= 'number' or x ~= x or x < 0 or x > 4102444800000 then error('invalid run time') end
end

local function toQueue(id, r, now)
  if r.runAt <= now then
    redis.call('ZADD', base .. ':q:' .. r.queue, readyScore(r), id)
  else
    redis.call('ZADD', base .. ':delayed', r.runAt, id)
  end
end

local function unqueue(id, r)
  redis.call('ZREM', base .. ':q:' .. r.queue, id)
  redis.call('ZREM', base .. ':delayed', id)
end

local function finish(id, r, state, now)
  local from = r.state
  r.state = state
  r.finishedAt = now
  r.leaseUntil = NULL
  redis.call('HDEL', jkey(id), 't')
  redis.call('ZREM', base .. ':leases', id)
  unqueue(id, r)
  moveState(id, from, state, r.createdAt)
  redis.call('ZADD', base .. ':fin:' .. state, now, id)
  if v(r.schedule) then redis.call('SREM', base .. ':sa:' .. r.schedule, id) end
  if r.uniqueWhile ~= 'window' then releaseUnique(id, r) end
end

-- Back to queued (a retry, a release): the claim is over. A cancel asked for meanwhile wins.
local function requeue(id, r, runAt, now)
  if r.cancelRequested then
    finish(id, r, 'cancelled', now)
    return
  end
  checkInstant(runAt)
  local from = r.state
  r.state = 'queued'
  r.runAt = runAt
  r.leaseUntil = NULL
  redis.call('HDEL', jkey(id), 't')
  redis.call('ZREM', base .. ':leases', id)
  moveState(id, from, 'queued', r.createdAt)
  toQueue(id, r, now)
end

-- The running job of this claim, or nil.
local function fenced(id, token)
  if redis.call('HGET', jkey(id), 't') ~= token then return nil end
  local r = load(id)
  if not r or r.state ~= 'running' then return nil end
  return r
end

-- Add a job: { id, duplicate (0/1) }. m: its metadata JSON, d: its data JSON.
local function enqueue(m, d, now, seen)
  local r = cjson.decode(m)
  local id = r.id
  checkInstant(r.runAt)
  checkInstant(r.createdAt)
  if seen == '1' then
    if not redis.call('SET', base .. ':seen:' .. id, '1', 'NX', 'PX', 604800000) then return { id, 0 } end
  end
  if redis.call('EXISTS', jkey(id)) == 1 then return { id, 0 } end
  local key = v(r.uniqueKey)
  if key then
    local ukey = base .. ':u:' .. key
    local holderId = redis.call('GET', ukey)
    if holderId then
      local h = load(holderId)
      if h and v(h.uniqueKey) == key and (v(h.uniqueUntil) == nil or h.uniqueUntil > now) then
        return { holderId, 1 }
      end
      redis.call('DEL', ukey)
      if h and v(h.uniqueKey) == key then h.uniqueKey = NULL; save(holderId, h) end
    end
    if v(r.uniqueUntil) then
      redis.call('SET', ukey, id, 'PX', math.max(1, r.uniqueUntil - now))
    else
      redis.call('SET', ukey, id)
    end
  end
  redis.call('HSET', jkey(id), 'm', cjson.encode(r), 'd', d)
  redis.call('ZADD', base .. ':s:all', r.createdAt, id)
  moveState(id, nil, 'queued', r.createdAt)
  if v(r.schedule) then redis.call('SADD', base .. ':sa:' .. r.schedule, id) end
  toQueue(id, r, now)
  return { id, 0 }
end
`;

function script(body: string): string {
	return PRELUDE + body;
}

/** ARGV: base, now, seen, m, d */
export const ENQUEUE = script(/* lua */ `
return enqueue(ARGV[4], ARGV[5], tonumber(ARGV[2]), ARGV[3])
`);

/**
 * ARGV: base, now, limit, leaseMs, workerId, token, force, nQueues, queues... → { more, jobs }
 * `more` = 1: a full batch of delayed jobs became due and nothing was claimed; call again, or a
 * job of a higher priority or another queue could still be waiting behind them. `force` = '1'
 * claims anyway.
 */
export const CLAIM = script(/* lua */ `
local now = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local lease = tonumber(ARGV[4])
local worker = ARGV[5]
local token = ARGV[6]
local nq = tonumber(ARGV[8])
local due = redis.call('ZRANGEBYSCORE', base .. ':delayed', '-inf', now, 'LIMIT', 0, 1000)
for _, id in ipairs(due) do
  redis.call('ZREM', base .. ':delayed', id)
  local r = load(id)
  if r and r.state == 'queued' then redis.call('ZADD', base .. ':q:' .. r.queue, readyScore(r), id) end
end
if #due == 1000 and ARGV[7] ~= '1' then return { 1, {} } end
local candidates = {}
for i = 1, nq do
  local q = ARGV[8 + i]
  local items = redis.call('ZRANGE', base .. ':q:' .. q, 0, limit - 1, 'WITHSCORES')
  for k = 1, #items, 2 do
    table.insert(candidates, { id = items[k], s = tonumber(items[k + 1]), q = q })
  end
end
table.sort(candidates, function(a, b)
  if a.s ~= b.s then return a.s < b.s end
  return a.id < b.id
end)
local out = {}
for i = 1, math.min(limit, #candidates) do
  local c = candidates[i]
  redis.call('ZREM', base .. ':q:' .. c.q, c.id)
  local r = load(c.id)
  if r and r.state == 'queued' then
    r.state = 'running'
    r.attempts = r.attempts + 1
    r.workerId = worker
    r.startedAt = now
    r.leaseUntil = now + lease
    if r.uniqueWhile == 'queued' then releaseUnique(c.id, r) end
    save(c.id, r)
    redis.call('HSET', jkey(c.id), 't', token)
    redis.call('ZADD', base .. ':leases', r.leaseUntil, c.id)
    moveState(c.id, 'queued', 'running', r.createdAt)
    table.insert(out, { cjson.encode(r), redis.call('HGET', jkey(c.id), 'd'), token })
  end
end
return { 0, out }
`);

/** ARGV: base, now, workerId, token → the number of jobs put back */
export const UNCLAIM = script(/* lua */ `
local now = tonumber(ARGV[2])
local undone = 0
for _, id in ipairs(redis.call('ZRANGE', base .. ':leases', 0, -1)) do
  local r = fenced(id, ARGV[4])
  if r and r.workerId == ARGV[3] then
    r.attempts = math.max(0, r.attempts - 1)
    requeue(id, r, r.runAt, now)
    save(id, r)
    undone = undone + 1
  end
end
return undone
`);

/** ARGV: base, id, info: recorded even when Redis is full, so a new worker can start and drain it */
export const TOUCH_WORKER = script(/* lua */ `
redis.call('HDEL', base .. ':workers', '-')
redis.call('HSET', base .. ':workers', ARGV[2], ARGV[3])
return 1
`);

/** ARGV: base, now, limit → expired running jobs: { m, d, token } */
export const EXPIRED = script(/* lua */ `
local ids = redis.call('ZRANGEBYSCORE', base .. ':leases', '-inf', tonumber(ARGV[2]), 'LIMIT', 0, tonumber(ARGV[3]))
local out = {}
for _, id in ipairs(ids) do
  local m = redis.call('HGET', jkey(id), 'm')
  local t = redis.call('HGET', jkey(id), 't')
  if m and t then
    table.insert(out, { m, redis.call('HGET', jkey(id), 'd'), t })
  else
    redis.call('ZREM', base .. ':leases', id)
  end
end
return out
`);

/** ARGV: base, now, id, token, retryDelay → { outcome, m } or nil */
export const REAP_ONE = script(/* lua */ `
local now = tonumber(ARGV[2])
local id = ARGV[3]
local r = fenced(id, ARGV[4])
if not r or v(r.leaseUntil) == nil or r.leaseUntil > now then return nil end
local outcome
if r.cancelRequested then
  finish(id, r, 'cancelled', now)
  outcome = 'cancelled'
elseif r.attempts >= r.maxAttempts or (v(r.giveUpAt) and r.giveUpAt <= now) then
  r.errorName = 'WorkerLost'
  r.errorMessage = 'The worker running this job stopped before it finished.'
  finish(id, r, 'failed', now)
  outcome = 'failed'
else
  r.errorName = 'WorkerLost'
  r.errorMessage = 'The worker running this job stopped before it finished.'
  requeue(id, r, now + tonumber(ARGV[5]), now)
  outcome = 'retrying'
end
save(id, r)
return { outcome, cjson.encode(r) }
`);

/** ARGV: base, now, leaseMs, workerId, n, id1, token1, … → { held (0/1), cancelRequested (0/1) }… */
export const HEARTBEAT = script(/* lua */ `
local now = tonumber(ARGV[2])
local lease = tonumber(ARGV[3])
local worker = ARGV[4]
local n = tonumber(ARGV[5])
local out = {}
for i = 1, n do
  local id = ARGV[4 + i * 2]
  local r = fenced(id, ARGV[5 + i * 2])
  local held = 0
  if r and r.workerId == worker then
    writeWhenFull(id)
    r.leaseUntil = now + lease
    save(id, r)
    redis.call('ZADD', base .. ':leases', r.leaseUntil, id)
    held = 1
  end
  local current = r or load(id)
  table.insert(out, { held, (current and current.cancelRequested) and 1 or 0 })
end
return out
`);

/**
 * ARGV: base, now, id, token, kind, … — the fenced writes of a running job:
 * complete | fail name message retryAt('' = for good) | release runAt refund countRelease | cancelled
 */
export const SETTLE = script(/* lua */ `
local now = tonumber(ARGV[2])
local id = ARGV[3]
local r = fenced(id, ARGV[4])
if not r then return 0 end
local kind = ARGV[5]
if kind == 'complete' then
  r.errorName = NULL
  r.errorMessage = NULL
  finish(id, r, 'completed', now)
elseif kind == 'fail' then
  r.errorName = ARGV[6]
  r.errorMessage = ARGV[7]
  if ARGV[8] == '' then finish(id, r, 'failed', now) else requeue(id, r, tonumber(ARGV[8]), now) end
elseif kind == 'release' then
  if ARGV[7] == '1' then r.attempts = math.max(0, r.attempts - 1) end
  if ARGV[8] == '1' then r.releases = r.releases + 1 end
  requeue(id, r, tonumber(ARGV[6]), now)
elseif kind == 'cancelled' then
  finish(id, r, 'cancelled', now)
end
save(id, r)
return 1
`);

/** ARGV: base, now, id → the state after, or nil */
export const CANCEL = script(/* lua */ `
local now = tonumber(ARGV[2])
local id = ARGV[3]
local r = load(id)
if not r then return nil end
if r.state == 'queued' then
  finish(id, r, 'cancelled', now)
  save(id, r)
elseif r.state == 'running' then
  writeWhenFull(id)
  r.cancelRequested = true
  save(id, r)
end
return r.state
`);

/** ARGV: base, now, id → 1 when queued again */
export const RETRY = script(/* lua */ `
local now = tonumber(ARGV[2])
local id = ARGV[3]
local r = load(id)
if not r or (r.state ~= 'failed' and r.state ~= 'cancelled') then return 0 end
redis.call('ZREM', base .. ':fin:' .. r.state, id)
r.attempts = 0
r.releases = 0
r.finishedAt = NULL
r.cancelRequested = false
r.giveUpAt = NULL
if v(r.schedule) then redis.call('SADD', base .. ':sa:' .. r.schedule, id) end
requeue(id, r, now, now)
save(id, r)
return 1
`);

/**
 * ARGV: base, schedule → the number of its queued and running jobs. A job Redis lost (evicted)
 * is dropped here, or a schedule without overlap would wait for it forever.
 */
export const SCHEDULE_ACTIVE = script(/* lua */ `
local key = base .. ':sa:' .. ARGV[2]
local active = 0
for _, id in ipairs(redis.call('SMEMBERS', key)) do
  if redis.call('EXISTS', jkey(id)) == 1 then active = active + 1 else redis.call('SREM', key, id) end
end
return active
`);

/** ARGV: base, now, n, onlyMissing, then n × (name, job, spec, nextRunAt). Goes through on a full Redis. */
export const SYNC_SCHEDULES = script(/* lua */ `
local n = tonumber(ARGV[3])
redis.call('HDEL', base .. ':sched', '')
for i = 0, n - 1 do
  local name = ARGV[5 + i * 4]
  local job = ARGV[6 + i * 4]
  local spec = ARGV[7 + i * 4]
  local nextRunAt = tonumber(ARGV[8 + i * 4])
  local raw = redis.call('HGET', base .. ':sched', name)
  if not raw then
    redis.call('HSET', base .. ':sched', name, cjson.encode({ name = name, job = job, spec = spec, nextRunAt = nextRunAt,
      lastRunAt = NULL, lastJobId = NULL, paused = false, version = 0 }))
  elseif ARGV[4] ~= '1' then
    local s = cjson.decode(raw)
    if s.spec ~= spec or s.job ~= job then
      s.spec = spec
      s.job = job
      s.nextRunAt = nextRunAt
      s.version = s.version + 1
      redis.call('HSET', base .. ':sched', name, cjson.encode(s))
    end
  end
end
return 1
`);

/** ARGV: base, now, name, version, spec, next, m ('' = skip the run), d → { fired, jobId } */
export const FIRE_SCHEDULE = script(/* lua */ `
local now = tonumber(ARGV[2])
local name = ARGV[3]
local raw = redis.call('HGET', base .. ':sched', name)
if not raw then return { 0, false } end
local s = cjson.decode(raw)
if s.paused or s.version ~= tonumber(ARGV[4]) or s.spec ~= ARGV[5] then return { 0, false } end
s.nextRunAt = tonumber(ARGV[6])
s.lastRunAt = now
s.version = s.version + 1
local jobId = false
if ARGV[7] ~= '' then
  jobId = enqueue(ARGV[7], ARGV[8], now, '0')[1]
  s.lastJobId = jobId
end
redis.call('HSET', base .. ':sched', name, cjson.encode(s))
return { 1, jobId }
`);

/** ARGV: base, now, name, kind ('pause' | 'resume' | 'now') → 1 when the schedule exists */
export const SCHEDULE_UPDATE = script(/* lua */ `
local raw = redis.call('HGET', base .. ':sched', ARGV[3])
if not raw then return 0 end
local s = cjson.decode(raw)
if ARGV[4] == 'now' and s.paused then return 0 end
if ARGV[4] == 'pause' then s.paused = true elseif ARGV[4] == 'resume' then s.paused = false else s.nextRunAt = tonumber(ARGV[2]) end
s.version = s.version + 1
redis.call('HSET', base .. ':sched', ARGV[3], cjson.encode(s))
return 1
`);

/** ARGV: base, now, state, cutoff, limit → removed count, scanned count */
export const PRUNE = script(/* lua */ `
local now = tonumber(ARGV[2])
local state = ARGV[3]
-- ARGV[6]: entries to skip, the ones earlier batches kept (open unique windows)
local ids = redis.call('ZRANGEBYSCORE', base .. ':fin:' .. state, '-inf', tonumber(ARGV[4]), 'LIMIT', tonumber(ARGV[6] or 0), tonumber(ARGV[5]))
local removed = 0
local kept = 0
for _, id in ipairs(ids) do
  local r = load(id)
  if not r then
    redis.call('ZREM', base .. ':fin:' .. state, id)
  elseif r.state ~= state then
    redis.call('ZREM', base .. ':fin:' .. state, id)
  elseif v(r.uniqueKey) and v(r.uniqueUntil) and r.uniqueUntil > now then
    -- its unique window is still open: kept until it closes
    kept = kept + 1
  else
    releaseUnique(id, r)
    redis.call('DEL', jkey(id))
    redis.call('ZREM', base .. ':fin:' .. state, id)
    redis.call('ZREM', base .. ':s:' .. state, id)
    redis.call('ZREM', base .. ':s:all', id)
    removed = removed + 1
  end
end
return { removed, #ids, kept }
`);
