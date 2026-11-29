-- test_util.lua -- the AI-generation safety helpers.
--
-- dangerousCommand gates AI-generated content before it can touch disk;
-- uniqueId keeps an AI macro from shadowing a user macro that shares its id.

local util = require("macroforge.util")

test("util: dangerousCommand catches destructive patterns", function()
  truthy(util.dangerousCommand("rm -rf ~/Library/Caches/*") ~= nil, "rm -rf must match")
  truthy(util.dangerousCommand("tell application \"Finder\" to Empty Trash") ~= nil, "empty trash must match")
  truthy(util.dangerousCommand("sudo dd if=/dev/zero of=/dev/disk0") ~= nil, "sudo dd must match")
  truthy(util.dangerousCommand("mkfs.apfs /dev/disk1") ~= nil, "mkfs must match")
end)

test("util: dangerousCommand passes harmless commands", function()
  falsy(util.dangerousCommand("df -h / | awk 'NR==2 {print $4}'"), "df -h is harmless")
  falsy(util.dangerousCommand("say hello"), "say is harmless")
  falsy(util.dangerousCommand("brew list --versions"), "brew list is harmless")
  falsy(util.dangerousCommand(nil), "nil input is clean")
end)

test("util: uniqueId suffixes until the id is free", function()
  local taken = { ["demo"] = true, ["demo-ai"] = true }
  eq("demo-ai-ai", util.uniqueId("demo", function(id) return taken[id] == true end))
  eq("fresh", util.uniqueId("fresh", function(id) return taken[id] == true end))
  eq("demo-ai", util.uniqueId("demo", function(id) return id == "demo" end))
end)

-- ------------------------------------------------- hotkey conflict scanning
test("util: hotkeyLabel canonicalises modifier order", function()
  eq("ctrl+alt+cmd+m", util.hotkeyLabel({ "alt", "cmd", "ctrl" }, "m"))
  eq("ctrl+alt+cmd+m", util.hotkeyLabel("ctrl,alt,cmd", "m"))
  eq("cmd+t", util.hotkeyLabel({ "cmd" }, "t"))
  eq("x", util.hotkeyLabel({}, "x"), "a bare key stands alone")
end)

test("util: hotkeyConflicts groups shared combos", function()
  local entries = {
    { label = "打开面板", combo = "Cmd+Ctrl+Alt+M" },
    { label = "宏 A", combo = "cmd+ctrl+alt+m" },
    { label = "打开编辑器", combo = "cmd+ctrl+alt+e" },
    { label = "宏 B", combo = "cmd+ctrl+alt+s" },
  }
  local groups = util.hotkeyConflicts(entries)
  eq(1, #groups, "only one combo is shared")
  eq("cmd+ctrl+alt+m", groups[1].combo)
  eq({ "打开面板", "宏 A" }, groups[1].owners)
end)

test("util: hotkeyConflicts returns empty when clean", function()
  eq({}, util.hotkeyConflicts({
    { label = "a", combo = "cmd+t" },
    { label = "b", combo = "cmd+y" },
    { label = "no-combo", combo = "" },
  }))
  eq({}, util.hotkeyConflicts(nil))
end)
