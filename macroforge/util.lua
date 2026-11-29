-- util.lua -- small shared helpers.

local util = {}

function util.deepCopy(t)
  -- The json.NULL sentinel is compared by identity everywhere else, so it must
  -- never be cloned: a copy would silently stop being NULL.
  local json = require("macroforge.json")
  if t == json.NULL then return json.NULL end
  if type(t) ~= "table" then return t end
  local out = {}
  for k, v in pairs(t) do out[util.deepCopy(k)] = util.deepCopy(v) end
  return out
end

function util.deepEqual(a, b)
  if type(a) ~= type(b) then return false end
  if type(a) ~= "table" then return a == b end
  for k, v in pairs(a) do
    if not util.deepEqual(v, b[k]) then return false end
  end
  for k in pairs(b) do
    if a[k] == nil then return false end
  end
  return true
end

function util.trim(s)
  return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

-- Split "cmd,alt" into a canonical, de-duplicated modifier list.
function util.splitMods(s)
  local out, seen = {}, {}
  for raw in tostring(s or ""):gmatch("[^,%s]+") do
    local token = raw:lower()
    if not seen[token] then
      seen[token] = true
      out[#out + 1] = token
    end
  end
  local order = { ctrl = 1, alt = 2, shift = 3, cmd = 4, fn = 5 }
  table.sort(out, function(a, b)
    return (order[a] or 9) < (order[b] or 9)
  end)
  return out
end

function util.slugify(text)
  local slug = tostring(text or ""):lower()
  slug = slug:gsub("[^%w%-_]+", "-")
  slug = slug:gsub("%-%-+", "-")
  slug = slug:gsub("^%-+", ""):gsub("%-+$", "")
  if slug == "" then slug = "macro" end
  return slug
end

function util.shellQuote(s)
  return "'" .. tostring(s or ""):gsub("'", "'\\''") .. "'"
end

-- Danger patterns for AI-generated macro content, checked case-insensitively.
-- A misread request once produced an "rm -rf caches" macro for an unrelated
-- ask; content matching any of these is refused at generation time instead of
-- merely being created disabled.
local DANGEROUS_COMMANDS = {
  "rm%s*%-rf",
  "empty%s+trash",
  "sudo%s+dd",
  "mkfs",
  "diskutil%s+erase",
}

-- Returns the first matching danger pattern, or nil when clean.
function util.dangerousCommand(text)
  local haystack = tostring(text or ""):lower()
  for _, pattern in ipairs(DANGEROUS_COMMANDS) do
    if haystack:find(pattern) then return pattern end
  end
  return nil
end

-- Returns id, or id suffixed with "-ai" until exists(candidate) is false.
-- Used when an AI-generated macro would otherwise shadow a user macro that
-- shares the id: two files with one id make runtime behaviour depend on load
-- order (verified live).
function util.uniqueId(id, exists)
  local candidate = tostring(id or "")
  while exists(candidate) do
    candidate = candidate .. "-ai"
  end
  return candidate
end

-- Encode a macro for an AI prompt without exceeding a byte budget.
--
-- The prompt carries the macro as JSON so the model can talk about it. A
-- macro with many actions can be large, and cutting the encoded text
-- mid-string leaves the model reading a document that no longer parses --
-- it then answers about the broken JSON instead of the macro. So whole
-- actions are dropped from the end instead, which keeps the JSON valid.
--
-- Returns the encoded JSON, how many actions were dropped, and whether the
-- text still had to be cut (one action bigger than the entire budget).
function util.encodeMacroForPrompt(macro, maxBytes)
  local json = require("macroforge.json")
  if type(macro) ~= "table" then return json.encode(macro), 0, false end
  local actions = type(macro.actions) == "table" and macro.actions or {}
  -- Copy the action list: dropping from the macro itself would mutate the
  -- store's copy of a macro the user still owns.
  local kept = {}
  for index, action in ipairs(actions) do kept[index] = action end
  local function build(list)
    local copy = {}
    for key, value in pairs(macro) do copy[key] = value end
    copy.actions = list
    return json.encode(copy)
  end
  local encoded = build(kept)
  if #encoded <= maxBytes then return encoded, 0, false end
  local dropped = 0
  while #kept > 0 do
    table.remove(kept)
    dropped = dropped + 1
    encoded = build(kept)
    if #encoded <= maxBytes then return encoded, dropped, false end
  end
  -- Not even an action-less macro fits the budget, so the text has to go.
  return encoded:sub(1, maxBytes), dropped, true
end

-- Canonical "cmd+ctrl+alt+m" style label for a hotkey setting
-- ({mods = {...} or "cmd,ctrl", key = "m"}), used by the conflict scan.
function util.hotkeyLabel(mods, key)
  local list = type(mods) == "table" and mods or util.splitMods(mods)
  local ordered = {}
  local order = { ctrl = 1, alt = 2, shift = 3, cmd = 4, fn = 5 }
  for _, m in ipairs(list) do ordered[#ordered + 1] = m end
  table.sort(ordered, function(a, b)
    return (order[a] or 9) < (order[b] or 9)
  end)
  local label = table.concat(ordered, "+")
  if key and key ~= "" then
    label = label == "" and tostring(key) or (label .. "+" .. tostring(key))
  end
  return label
end

-- Cross-references every bound hotkey -- the settings entry points and each
-- macro's hotkey trigger -- and returns the groups that share one combo.
-- entries: array of { label = "打开面板", combo = "cmd+alt+m" }.
-- Returns an array of { combo = ..., owners = { label, ... } } with two or
-- more owners, sorted by combo.
function util.hotkeyConflicts(entries)
  local byCombo = {}
  for _, e in ipairs(entries or {}) do
    local combo = tostring(e.combo or ""):lower()
    if combo ~= "" then
      byCombo[combo] = byCombo[combo] or { combo = combo, owners = {} }
      byCombo[combo].owners[#byCombo[combo].owners + 1] = tostring(e.label or "?")
    end
  end
  local out = {}
  for _, group in pairs(byCombo) do
    if #group.owners >= 2 then out[#out + 1] = group end
  end
  table.sort(out, function(a, b) return a.combo < b.combo end)
  return out
end

return util
