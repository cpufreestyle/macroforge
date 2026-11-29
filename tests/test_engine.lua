local fake = require("tests.fake_env")
local engineMod = require("macroforge.engine")
local actions = require("macroforge.actions")
local catalog = require("macroforge.catalog")

-- Runtime-registered actions still have to pass model validation, so the
-- vocabulary is extended before the tests run.
catalog.addAction({ type = "boom", label = "Boom (test)", params = {} })
actions.register("boom", { run = function() error("kaboom") end })

local function simpleMacro(id, actionTypes)
  local macro = { id = id, name = id, enabled = true, actions = {} }
  for _, t in ipairs(actionTypes) do
    macro.actions[#macro.actions + 1] = {
      type = t,
      parameters = ({
        delay = { seconds = 0.5 },
        notify = { title = "t", text = "x" },
        launch = { app = "Safari" },
        pasteText = { text = "t", restore = false },
        pressKeys = { mods = "cmd", key = "v" },
        boom = {},
      })[t] or {},
    }
  end
  return macro
end

test("engine: runs the action chain in order and completes", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local completed = false
  local ok = engine:playMacro(simpleMacro("m1", { "launch", "delay", "notify" }), {
    env = env,
    playMacro = function() end,
    onComplete = function() completed = true end,
  })
  truthy(ok, "macro should start")
  truthy(completed, "macro should complete synchronously with the fake timer")
  eq({ "launchOrFocus", "timerAfter", "notify" }, env:names())
  eq(0.5, env.calls[2].args[1])
  eq(1, engine:runCount())
end)

test("engine: an unknown action is caught by validation and never runs", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local reason
  local ok = engine:playMacro({
    id = "m2", name = "m2",
    actions = { { type = "launch", parameters = { app = "X" } },
                { type = "bogus", parameters = {} } },
  }, { env = env, playMacro = function() end, onError = function(r) reason = r end })
  falsy(ok, "unknown action must abort the macro")
  truthy(reason and reason:find("bogus") ~= nil, "expected unknown action reason, got: " .. tostring(reason))
  eq({}, env:names())
end)

test("engine: failing action can be skipped when continueOnError is set", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local macro = simpleMacro("m3", { "boom", "notify" })
  macro.continueOnError = true
  engine:playMacro(macro, { env = env, playMacro = function() end })
  eq({ "notify" }, env:names())
end)

test("engine: a failing action stops the macro by default", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local stopped = false
  engine:playMacro(simpleMacro("m4", { "boom", "notify" }), {
    env = env,
    playMacro = function() end,
    onComplete = function() stopped = true end,
  })
  falsy(stopped, "macro must not complete when an action fails")
  eq({}, env:names())
end)

test("engine: re-entry of the same macro is refused", function()
  local pending = nil
  local engine = engineMod.new({
    notify = function() end,
    schedule = function(_, fn) pending = fn end,
  })
  local env = fake.new()
  local macro = simpleMacro("m5", { "delay", "notify" })
  local ok = engine:playMacro(macro, { env = env, playMacro = function() end })
  local second, reason = engine:playMacro(macro, { env = env, playMacro = function() end })
  truthy(ok, "first run should start")
  falsy(second, "second run must be refused")
  truthy(reason == "macro is already running", "got: " .. tostring(reason))
  truthy(engine:isRunning("m5"))
  local steps = 0
  while pending do
    local step = pending
    pending = nil
    step()
    steps = steps + 1
    if steps > 50 then break end
  end
  falsy(engine:isRunning("m5"))
end)

test("engine: invalid macros never run", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local ok, reason = engine:playMacro({ id = "bad", name = "bad", actions = {} },
    { env = env, playMacro = function() end })
  falsy(ok)
  truthy(reason ~= nil)
  eq({}, env:names())
end)

test("engine: nested playMacro actions chain", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local inner = simpleMacro("inner", { "notify" })
  local outer = {
    id = "outer", name = "outer", enabled = true,
    actions = {
      { type = "launch", parameters = { app = "Safari" } },
      { type = "playMacro", parameters = { macro = "inner" } },
    },
  }
  local chained
  engine:playMacro(outer, {
    env = env,
    playMacro = function(name, callbacks)
      chained = { name = name, started = engine:playMacro(inner, callbacks) }
    end,
  })
  eq("inner", chained.name)
  truthy(chained.started, "nested macro should run")
  eq({ "launchOrFocus", "notify" }, env:names())
end)

-- The shipped wiring resolves a nested string reference to the macro table
-- before it reaches the engine. This test pins the actions<->engine contract
-- the production path relies on, which the injected-callback test above
-- bypasses: a bad nested reference must finish the parent (via done) instead
-- of deadlocking it, and the parent must be free to run again afterwards.
test("engine: a bad nested playMacro reference does not deadlock the parent", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local outer = {
    id = "outer", name = "outer", enabled = true,
    actions = {
      { type = "playMacro", parameters = { macro = "does-not-exist" } },
      { type = "notify", parameters = { title = "t", text = "x" } },
    },
  }
  local completed = false
  -- Mimic the production playMacro callback: resolve fails, so it reports
  -- (false, reason) WITHOUT firing onError -- the exact deadlock shape.
  local started = engine:playMacro(outer, {
    env = env,
    playMacro = function(name, callbacks)
      return false, "macro not found: " .. tostring(name)
    end,
    onComplete = function() completed = true end,
  })
  truthy(started, "parent should start")
  truthy(completed, "parent must complete even when the nested ref is bad")
  -- The re-entry guard must have been released: the parent runs again.
  local second, reason = engine:playMacro(outer, {
    env = env,
    playMacro = function() return false, "macro not found" end,
  })
  truthy(second, "parent should be runnable again, got: " .. tostring(reason))
end)

-- The production wiring passes Macroforge.resolve as callbacks.resolve, so a
-- nested playMacro action can carry its target as a string (id or name) and
-- still reach the macro table. This pins that contract end to end: the chain
-- launch -> nested notify -> notify must all run and the parent must complete.
test("engine: a string reference is resolved through callbacks.resolve", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local inner = simpleMacro("inner", { "notify" })
  local outer = {
    id = "outer", name = "outer", enabled = true,
    actions = {
      { type = "launch", parameters = { app = "Safari" } },
      { type = "playMacro", parameters = { macro = "inner" } },
      { type = "notify", parameters = { title = "t", text = "x" } },
    },
  }
  -- Mimic the production play closure: recursion back into the engine with
  -- the same resolve hook.
  local function play(reference, callbacks)
    callbacks = callbacks or {}
    return engine:playMacro(reference, {
      env = env,
      resolve = function(name) return name == "inner" and inner or nil end,
      playMacro = play,
      onComplete = callbacks.onComplete,
      onError = callbacks.onError,
    })
  end
  local completed = false
  play(outer, { onComplete = function() completed = true end })
  truthy(completed, "parent should complete after the nested macro ran")
  eq({ "launchOrFocus", "notify", "notify" }, env:names())
end)

test("engine: an unresolvable string reference reports onError, not silence", function()
  local engine = engineMod.new({ notify = function() end })
  local env = fake.new()
  local reason
  local ok, err = engine:playMacro("missing", {
    env = env,
    resolve = function() return nil end,
    onError = function(r) reason = r end,
  })
  falsy(ok)
  truthy(reason and reason:find("missing") ~= nil, "got: " .. tostring(reason))
  eq(err, reason)
  eq(0, engine:runCount())
end)

-- reload() calls engine:clearRunning() when it rebuilds the macro set. Pin
-- the hook: a guard set by an earlier run must not survive clearRunning, and
-- the same macro must be startable again afterwards.
test("engine: clearRunning releases the re-entry guard", function()
  local pending = nil
  local engine = engineMod.new({
    notify = function() end,
    schedule = function(_, fn) pending = fn end,
  })
  local env = fake.new()
  local macro = simpleMacro("m10", { "delay", "notify" })
  local ok1 = engine:playMacro(macro, { env = env, playMacro = function() end })
  truthy(ok1, "first run should start")
  truthy(engine:isRunning("m10"), "guard held while parked")
  engine:clearRunning()
  falsy(engine:isRunning("m10"), "guard released")
  local ok2, reason2 = engine:playMacro(macro, { env = env, playMacro = function() end })
  truthy(ok2, "re-run must start after clearRunning: " .. tostring(reason2))
  eq(2, engine:runCount())
end)

-- ------------------------------------------------------------- the run log
-- The editor's Runs tab reads engine:recentRuns(). A fake clock drives the
-- engine's `now` so durations are asserted exactly instead of racing the
-- real clock. The fake env's autoTimers fire synchronously, so a chain of
-- plain actions completes without yielding: the clock only advances when a
-- parked timer is released, which is exactly what these tests control.

local function clock(start)
  local t = start
  local c = { tick = function(dt) t = t + (dt or 1) end }
  return function() return t end, c
end

test("engine: a completed run is logged with its duration", function()
  local now, ck = clock(10)
  local engine = engineMod.new({ notify = function() end, now = now })
  local env = fake.new()
  env.autoTimers = false
  local timerFn = nil
  env.timerAfter = function(seconds, fn) timerFn = fn end
  engine:playMacro(simpleMacro("log-ok", { "notify", "delay" }), {
    env = env, playMacro = function() end,
  })
  eq(0, #engine:recentRuns(), "the run is in flight, parked on the timer")
  ck.tick(0.5)
  timerFn()
  local runs = engine:recentRuns()
  eq(1, #runs, "one finished run")
  eq("log-ok", runs[1].id)
  eq("log-ok", runs[1].name)
  eq("ok", runs[1].outcome)
  eq(0.5, runs[1].duration, "duration spans the parked timer")
  eq(nil, runs[1].reason, "a clean run carries no reason")
  truthy(type(runs[1].at) == "number", "wall-clock timestamp recorded")
end)

test("engine: a failed run is logged with the reason", function()
  local engine = engineMod.new({ notify = function() end, now = clock(0, 1) })
  engine:playMacro(simpleMacro("log-fail", { "boom" }), {
    env = fake.new(), playMacro = function() end,
  })
  local runs = engine:recentRuns()
  eq(1, #runs)
  eq("failed", runs[1].outcome)
  truthy(tostring(runs[1].reason):find("kaboom", 1, true) ~= nil, "reason carries the error: " .. tostring(runs[1].reason))
end)

test("engine: a refused re-entry is logged without starting", function()
  local pending = nil
  local engine = engineMod.new({
    notify = function() end, now = clock(0, 1),
    -- Park the first run so its guard stays held.
    schedule = function(_, fn) pending = fn end,
  })
  engine:playMacro(simpleMacro("log-refused", { "delay" }), {
    env = fake.new(), playMacro = function() end,
  })
  eq(0, #engine:recentRuns(), "an in-flight run is not logged yet")
  local ok, reason = engine:playMacro(simpleMacro("log-refused", { "delay" }), {
    env = fake.new(), playMacro = function() end,
  })
  falsy(ok)
  eq("macro is already running", reason)
  local runs = engine:recentRuns()
  eq(1, #runs, "only the refusal is logged")
  eq("refused", runs[1].outcome)
  eq("macro is already running", runs[1].reason)
  eq(nil, runs[1].duration, "a refused run never started, so it has no duration")
  eq(1, engine:runCount(), "a refused run does not count as started")
end)

test("engine: the run log is bounded and newest first", function()
  local engine = engineMod.new({ notify = function() end, now = clock(0, 0) })
  for i = 1, 60 do
    engine:playMacro(simpleMacro("log-n" .. i, { "notify" }), {
      env = fake.new(), playMacro = function() end,
    })
  end
  local runs = engine:recentRuns()
  eq(50, #runs, "capped at 50 entries")
  eq("log-n60", runs[1].id, "newest first")
  eq("log-n11", runs[50].id, "the oldest ten were dropped")
end)
