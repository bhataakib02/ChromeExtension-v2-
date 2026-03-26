// src/background.jsx
var API_URL = "http://localhost:3000/api";
function normalizeBlockedHost(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw.trim().toLowerCase();
  s = s.replace(/\/+$/, "");
  try {
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(s);
    const href = hasScheme ? s : `https://${s.replace(/^\/+/, "")}`;
    const u = new URL(href);
    if (!u.hostname) return "";
    return u.hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/^https?:\/\//, "").split("/")[0].replace(/^www\./, "");
  }
}
var SMART_BLOCK_DAILY_SECONDS = 10800;
function hostsMatch(host, pattern) {
  const p = normalizeBlockedHost(pattern);
  const h = normalizeBlockedHost(host);
  if (!h || !p) return false;
  return h === p || h.endsWith("." + p);
}
function matchesManualBlocklist(host) {
  const h = normalizeBlockedHost(host);
  if (!h || !blocklist?.length) return false;
  return blocklist.some((blockedHost) => hostsMatch(h, blockedHost));
}
function isHostOverUnproductiveLimit(host, unproductiveDaily) {
  const h = normalizeBlockedHost(host);
  if (!h || !unproductiveDaily) return false;
  for (const [site, sec] of Object.entries(unproductiveDaily)) {
    if (sec < SMART_BLOCK_DAILY_SECONDS) continue;
    if (hostsMatch(h, site)) return true;
  }
  return false;
}
async function addUnproductiveTime(host, seconds) {
  const norm = normalizeBlockedHost(host);
  if (!norm || seconds <= 0) return 0;
  const { unproductiveDaily = {}, currentDate } = await chrome.storage.local.get(["unproductiveDaily", "currentDate"]);
  const today = (/* @__PURE__ */ new Date()).toDateString();
  let map = { ...unproductiveDaily };
  if (currentDate && currentDate !== today) map = {};
  map[norm] = (map[norm] || 0) + seconds;
  await chrome.storage.local.set({ unproductiveDaily: map });
  return map[norm];
}
async function redirectTabsMatchingHost(hostPattern) {
  const p = normalizeBlockedHost(hostPattern);
  if (!p) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url?.startsWith("http")) continue;
      try {
        const h = normalizeBlockedHost(new URL(tab.url).hostname);
        if (hostsMatch(h, p)) {
          chrome.tabs.update(tab.id, { url: chrome.runtime.getURL("blocked.html") });
        }
      } catch (e) {
      }
    }
  } catch (e) {
    console.warn("redirectTabsMatchingHost:", e);
  }
}
var FLOW_REMINDER_ALARM = "flowReminder";
function mergePreferenceDefaults(raw) {
  return {
    strictMode: true,
    smartBlock: true,
    breakReminders: false,
    focusSessionMinutes: 25,
    breakSessionMinutes: 5,
    deepWorkMinutes: 25,
    breakMinutes: 5,
    ...raw && typeof raw === "object" ? raw : {}
  };
}
function clampPreferenceNumber(n, min, max, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}
function showFlowBreakNotification() {
  const focusMin = clampPreferenceNumber(preferences.focusSessionMinutes, 5, 180, 25);
  const breakMin = clampPreferenceNumber(preferences.breakSessionMinutes, 1, 60, 5);
  const icon = chrome.runtime.getURL("icons/icon.png");
  chrome.notifications.create(`prodlytics-flow-${Date.now()}`, {
    type: "basic",
    iconUrl: icon,
    title: "ProdLytics \u2014 time for a break",
    message: `About ${focusMin} min on this focus rhythm. Step away for ~${breakMin} min and reset before your next stretch.`,
    priority: 1
  });
}
async function scheduleFlowReminderAlarm() {
  await chrome.alarms.clear(FLOW_REMINDER_ALARM);
  if (!preferences.breakReminders) return;
  const focusMin = clampPreferenceNumber(preferences.focusSessionMinutes, 5, 180, 25);
  const period = Math.max(1, Math.round(focusMin));
  chrome.alarms.create(FLOW_REMINDER_ALARM, { periodInMinutes: period });
  console.log(`\u23F0 Flow reminder every ${period} min (idle-aware)`);
}
async function addHostToNeuralBlocklist(host) {
  const norm = normalizeBlockedHost(host);
  if (!norm) return;
  if (matchesManualBlocklist(norm)) return;
  try {
    const res = await fetch(`${API_URL}/focus`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ website: norm, source: "smart_daily_cap" })
    });
    if (!res.ok) return;
    const blockRes = await fetch(`${API_URL}/focus/`);
    if (blockRes.ok) {
      const data = await blockRes.json();
      blocklist = [...new Set(data.map((site) => normalizeBlockedHost(site.website)).filter(Boolean))];
      await chrome.storage.local.set({ blocklist });
      console.log(`\u{1F4CB} Neural blocklist updated (smart cap): ${norm}`);
    }
  } catch (e) {
    console.warn("addHostToNeuralBlocklist:", e);
  }
}
var activeTab = null;
var activeTitle = "";
var startTime = null;
var lastSaveTime = null;
var scrollCount = 0;
var clickCount = 0;
var pageContent = "";
var blocklist = [];
var preferences = {
  strictMode: true,
  smartBlock: true,
  breakReminders: false,
  focusSessionMinutes: 25,
  breakSessionMinutes: 5
};
var lastGoalPollMs = 0;
async function refreshGoalsAndPopupCache(opts = {}) {
  const { force = false } = opts;
  const now = Date.now();
  if (!force && now - lastGoalPollMs < 9e4) return;
  lastGoalPollMs = now;
  try {
    const [goalsRes, statsRes] = await Promise.all([
      fetch(`${API_URL}/goals/progress`),
      fetch(`${API_URL}/tracking/stats?range=today`)
    ]);
    let goals = [];
    if (goalsRes.ok) {
      const data = await goalsRes.json();
      if (Array.isArray(data)) goals = data;
    }
    let productiveToday = 0;
    if (statsRes.ok) {
      const stats = await statsRes.json();
      productiveToday = Math.floor(Number(stats.productiveTime) || 0);
    }
    const productiveGoal = goals.find((g) => g.type === "productive");
    if (productiveGoal && typeof productiveGoal.currentSeconds === "number") {
      productiveToday = Math.max(productiveToday, Math.floor(productiveGoal.currentSeconds));
    }
    const { goalProgressSnapshot = {} } = await chrome.storage.local.get("goalProgressSnapshot");
    const nextSnap = { ...goalProgressSnapshot };
    for (const g of goals) {
      const id = String(g._id);
      const prog = typeof g.progress === "number" ? g.progress : 0;
      const prev = goalProgressSnapshot[id];
      if (prev !== void 0 && g.isActive && prog >= 100 && prev < 100) {
        const name = String(g.label || g.website || "Your goal").trim() || "Your goal";
        await showWorkspaceToastOnActiveTab("Goal achieved", `${name} \u2014 you hit today's target.`, "success", {
          systemNotify: true
        });
      }
      nextSnap[id] = prog;
    }
    const sumProductiveTargets = goals.filter((g) => g.type === "productive").reduce((acc, g) => acc + (Number(g.targetSeconds) || 0), 0);
    const focusMin = clampPreferenceNumber(preferences.deepWorkMinutes, 5, 180, 25);
    const defaultFocusTarget = Math.max(3600, focusMin * 60 * 4);
    const MIN_SUM_PRODUCTIVE_TARGETS = 5 * 60;
    let focusTargetSeconds;
    if (sumProductiveTargets <= 0) {
      focusTargetSeconds = defaultFocusTarget;
    } else if (sumProductiveTargets < MIN_SUM_PRODUCTIVE_TARGETS) {
      focusTargetSeconds = defaultFocusTarget;
    } else {
      focusTargetSeconds = sumProductiveTargets;
    }
    const focusProgressPercent = focusTargetSeconds > 0 ? Math.min(100, Math.round(productiveToday / focusTargetSeconds * 100)) : 0;
    const goalsAvgProgress = goals.length > 0 ? Math.round(
      goals.reduce((acc, g) => acc + Math.min(100, Math.max(0, Number(g.progress) || 0)), 0) / goals.length
    ) : 0;
    const goalsDisplay = goals.map((g) => ({
      id: String(g._id),
      label: (String(g.label || g.website || "Goal").trim() || "Goal").slice(0, 48),
      type: g.type || "productive",
      progress: Math.min(100, Math.max(0, Number(g.progress) || 0)),
      currentSeconds: Math.floor(Number(g.currentSeconds) || 0),
      targetSeconds: Math.floor(Number(g.targetSeconds) || 0)
    }));
    await chrome.storage.local.set({
      goalProgressSnapshot: nextSnap,
      extensionPopupCache: {
        productiveToday,
        focusTargetSeconds,
        focusProgressPercent,
        goalsAverageProgress: goalsAvgProgress,
        goalsCount: goals.length,
        goalsDisplay,
        updatedAt: Date.now()
      }
    });
  } catch (err) {
    console.warn("Goals / popup cache refresh:", err?.message || err);
  }
}
async function showWorkspaceToastOnActiveTab(title, message, variant = "success", opts = {}) {
  const { systemNotify = false } = opts;
  const t = title || "ProdLytics";
  const m = message || "";
  const v = variant || "success";
  let tabDelivered = false;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id && /^https?:/i.test(tab.url || "")) {
      await chrome.tabs.sendMessage(tab.id, {
        action: "showWorkspaceToast",
        title: t,
        message: m,
        variant: v
      });
      tabDelivered = true;
    }
  } catch (e) {
  }
  if (systemNotify || !tabDelivered) {
    try {
      await chrome.notifications.create(`pl-ws-${Date.now()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon.png"),
        title: t,
        message: m,
        priority: 2
      });
    } catch (e2) {
    }
  }
}
var initPromise = init();
async function heartbeat() {
  let currentSiteTimes = {};
  let currentSyncedTimes = {};
  try {
    const today = (/* @__PURE__ */ new Date()).toDateString();
    const storedDateData = await chrome.storage.local.get(["currentDate"]);
    const lastDate = storedDateData.currentDate;
    if (lastDate && lastDate !== today) {
      console.log("\u{1F55B} Date changed detected in heartbeat. Performing midnight reset...");
      if (activeTab && startTime) {
        const start = lastSaveTime || startTime;
        const elapsed = (Date.now() - start) / 1e3;
        try {
          const data = await chrome.storage.local.get(["siteTimes"]);
          const siteTimes = data.siteTimes || {};
          siteTimes[activeTab] = (siteTimes[activeTab] || 0) + elapsed;
          await chrome.storage.local.set({ siteTimes });
        } catch (e) {
        }
      }
      await chrome.storage.local.set({
        siteTimes: {},
        syncedTimes: {},
        unproductiveDaily: {},
        goalProgressSnapshot: {},
        extensionPopupCache: {
          productiveToday: 0,
          focusTargetSeconds: 0,
          focusProgressPercent: 0,
          goalsAverageProgress: 0,
          goalsCount: 0,
          goalsDisplay: [],
          updatedAt: Date.now()
        },
        currentDate: today,
        startTime: Date.now(),
        lastSaveTime: null
      });
      activeTab = null;
      startTime = Date.now();
      lastSaveTime = null;
      scrollCount = 0;
      clickCount = 0;
      pageContent = "";
      return;
    } else if (!lastDate) {
      await chrome.storage.local.set({ currentDate: today });
    }
    if (activeTab && startTime) {
      const now = Date.now();
      const start = lastSaveTime || startTime;
      const elapsed = (now - start) / 1e3;
      if (elapsed >= 1) {
        const data = await chrome.storage.local.get(["siteTimes"]);
        currentSiteTimes = data.siteTimes || {};
        currentSiteTimes[activeTab] = (currentSiteTimes[activeTab] || 0) + elapsed;
        await chrome.storage.local.set({ siteTimes: currentSiteTimes });
        lastSaveTime = now;
        await chrome.storage.local.set({ lastSaveTime });
      }
    }
    const storage = await chrome.storage.local.get(["siteTimes", "syncedTimes"]);
    currentSiteTimes = storage.siteTimes || {};
    currentSyncedTimes = storage.syncedTimes || {};
    for (const site in currentSiteTimes) {
      const totalTime = Math.floor(currentSiteTimes[site]);
      const alreadySynced = Math.floor(currentSyncedTimes[site] || 0);
      const pending = totalTime - alreadySynced;
      if (pending >= 5 || pending > 0 && !activeTab) {
        console.log(`\u{1F4E1} [SYNC] Attempting to sync ${pending}s for ${site}`);
        let title = "", s = 0, c = 0, pc = "";
        if (site === activeTab) {
          title = activeTitle;
          s = scrollCount;
          c = clickCount;
          pc = pageContent;
        }
        const success = await saveSession(site, pending, title, s, c, pc);
        if (success) {
          currentSyncedTimes[site] = (currentSyncedTimes[site] || 0) + pending;
          await chrome.storage.local.set({ syncedTimes: currentSyncedTimes });
          if (site === activeTab) {
            scrollCount = 0;
            clickCount = 0;
            pageContent = "";
          }
        }
      }
    }
    if (activeTab && preferences.smartBlock) {
      const { unproductiveDaily = {} } = await chrome.storage.local.get("unproductiveDaily");
      if (isHostOverUnproductiveLimit(activeTab, unproductiveDaily)) {
        await redirectTabsMatchingHost(activeTab);
      }
    }
    await refreshGoalsAndPopupCache();
  } catch (err) {
    console.error("\u274C Heartbeat error:", err);
  }
}
function isTrackable(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}
async function saveSession(website, timeSeconds, pageTitle = "", scrolls = 0, clicks = 0, content = "") {
  if (!website || timeSeconds <= 0) return false;
  try {
    const response = await fetch(`${API_URL}/tracking`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        website,
        time: timeSeconds,
        pageTitle: pageTitle || website,
        // Fallback if no title
        scrolls,
        clicks,
        content
      })
    });
    if (response.ok) {
      const result = await response.json();
      console.log(`\u2705 [SYNC] Successfully uploaded data for ${website}`);
      if (result.category === "unproductive") {
        const totalUnproductive = await addUnproductiveTime(website, timeSeconds);
        const prevUnproductive = totalUnproductive - timeSeconds;
        if (preferences.smartBlock && totalUnproductive >= SMART_BLOCK_DAILY_SECONDS) {
          console.log(`\u{1F9E0} Smart block: ${website} exceeded ${SMART_BLOCK_DAILY_SECONDS}s unproductive today`);
          if (prevUnproductive < SMART_BLOCK_DAILY_SECONDS) {
            await addHostToNeuralBlocklist(website);
          }
          await redirectTabsMatchingHost(website);
        }
      }
      return true;
    }
  } catch (err) {
    console.warn(`\u26A0\uFE0F [SYNC] Failed to sync ${website}: ${err.message}`);
  }
  return false;
}
async function handleTabSwitch(url, title = "") {
  await initPromise;
  let nextHost = null;
  try {
    if (isTrackable(url)) nextHost = normalizeBlockedHost(new URL(url).hostname);
  } catch (err) {
    nextHost = null;
  }
  if (activeTab && nextHost && activeTab === nextHost && title === activeTitle) {
    return;
  }
  if (activeTab && startTime) {
    const start = lastSaveTime || startTime;
    const elapsed = (Date.now() - start) / 1e3;
    try {
      const data = await chrome.storage.local.get(["siteTimes"]);
      const siteTimes = data.siteTimes || {};
      siteTimes[activeTab] = (siteTimes[activeTab] || 0) + elapsed;
      await chrome.storage.local.set({ siteTimes });
    } catch (err) {
    }
  }
  lastSaveTime = null;
  scrollCount = 0;
  clickCount = 0;
  pageContent = "";
  chrome.storage.local.remove(["lastSaveTime"]);
  if (!isTrackable(url)) {
    activeTab = null;
    activeTitle = "";
    startTime = null;
    chrome.storage.local.remove(["activeTab", "activeTitle", "startTime"]);
    return;
  }
  if (!nextHost) {
    console.error("\u274C Invalid URL for tracking:", url);
    activeTab = null;
    activeTitle = title || "";
    startTime = null;
    chrome.storage.local.remove(["activeTab", "activeTitle", "startTime"]);
    return;
  }
  activeTab = nextHost;
  activeTitle = title || "";
  startTime = Date.now();
  chrome.storage.local.set({ activeTab, activeTitle, startTime });
}
async function updateSyncData() {
  console.log("\u{1F504} Fetching latest focus data from API...");
  try {
    const blockRes = await fetch(`${API_URL}/focus/`);
    if (blockRes.ok) {
      const data = await blockRes.json();
      blocklist = [...new Set(data.map((site) => normalizeBlockedHost(site.website)).filter(Boolean))];
      await chrome.storage.local.set({ blocklist });
      console.log("\u2705 Blocklist updated:", blocklist);
    }
    const prefRes = await fetch(`${API_URL}/auth/preferences`);
    if (prefRes.ok) {
      preferences = mergePreferenceDefaults(await prefRes.json());
      await chrome.storage.local.set({ preferences });
      console.log("\u2705 Preferences updated:", preferences);
    }
    await scheduleFlowReminderAlarm();
  } catch (err) {
    console.warn("\u26A0\uFE0F Sync failed, using cached data:", err.message);
    const cache = await chrome.storage.local.get(["blocklist", "preferences"]);
    if (cache.blocklist) blocklist = cache.blocklist;
    if (cache.preferences) preferences = mergePreferenceDefaults(cache.preferences);
    await scheduleFlowReminderAlarm();
  }
}
async function enforceBlocklistOnOpenTabs(options = {}) {
  const waitForInit = options.waitForInit !== false;
  if (waitForInit) await initPromise;
  const { unproductiveDaily = {} } = await chrome.storage.local.get("unproductiveDaily");
  const manualOn = preferences.strictMode && blocklist?.length;
  const smartOn = preferences.smartBlock && Object.values(unproductiveDaily).some((s) => s >= SMART_BLOCK_DAILY_SECONDS);
  if (!manualOn && !smartOn) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (tab.url.startsWith("chrome-extension:")) continue;
      try {
        const u = new URL(tab.url);
        if (u.protocol !== "http:" && u.protocol !== "https:") continue;
        const host = normalizeBlockedHost(u.hostname);
        const manualBlock = preferences.strictMode && matchesManualBlocklist(host);
        const smartBlock = preferences.smartBlock && isHostOverUnproductiveLimit(host, unproductiveDaily);
        if (manualBlock || smartBlock) {
          chrome.tabs.update(tab.id, { url: chrome.runtime.getURL("blocked.html") });
        }
      } catch (e) {
      }
    }
  } catch (e) {
    console.warn("enforceBlocklistOnOpenTabs:", e);
  }
}
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  (async () => {
    await initPromise;
    const manualAllowed = preferences.strictMode;
    const smartAllowed = preferences.smartBlock;
    if (!manualAllowed && !smartAllowed) return;
    try {
      const url = new URL(details.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
      const host = normalizeBlockedHost(url.hostname);
      const { unproductiveDaily = {} } = await chrome.storage.local.get("unproductiveDaily");
      const manualBlock = manualAllowed && matchesManualBlocklist(host);
      const smartBlockHit = smartAllowed && isHostOverUnproductiveLimit(host, unproductiveDaily);
      if (manualBlock || smartBlockHit) {
        console.log(`\u{1F6E1}\uFE0F Blocking navigation to: ${host} (manual=${manualBlock} smart=${smartBlockHit})`);
        chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL("blocked.html") });
      }
    } catch (err) {
      console.error("Blocking error:", err);
    }
  })();
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "heartbeat") {
    heartbeat();
  } else if (alarm.name === FLOW_REMINDER_ALARM) {
    if (!preferences.breakReminders) return;
    try {
      if (chrome.idle?.queryState) {
        chrome.idle.queryState(180, (state) => {
          if (state === "active") showFlowBreakNotification();
        });
      } else {
        showFlowBreakNotification();
      }
    } catch (e) {
      console.warn("Flow reminder:", e);
      showFlowBreakNotification();
    }
  } else if (alarm.name === "midnightReset") {
    console.log("\u{1F55B} Midnight reset triggered. Syncing and clearing local data...");
    if (activeTab && startTime) {
      const start = lastSaveTime || startTime;
      const elapsed = (Date.now() - start) / 1e3;
      try {
        const data = await chrome.storage.local.get(["siteTimes"]);
        const siteTimes = data.siteTimes || {};
        siteTimes[activeTab] = (siteTimes[activeTab] || 0) + elapsed;
        await chrome.storage.local.set({ siteTimes });
      } catch (err) {
      }
    }
    await chrome.storage.local.set({
      siteTimes: {},
      syncedTimes: {},
      unproductiveDaily: {},
      goalProgressSnapshot: {},
      extensionPopupCache: {
        productiveToday: 0,
        focusTargetSeconds: 0,
        focusProgressPercent: 0,
        goalsAverageProgress: 0,
        goalsCount: 0,
        goalsDisplay: [],
        updatedAt: Date.now()
      }
    });
    startTime = Date.now();
    lastSaveTime = null;
    scrollCount = 0;
    clickCount = 0;
    pageContent = "";
    await chrome.storage.local.set({ startTime, lastSaveTime: null });
    scheduleMidnightReset();
    console.log("\u2705 Midnight reset complete.");
  }
});
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab && tab.url) handleTabSwitch(tab.url, tab.title);
  } catch (err) {
  }
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.active && tab.url) {
    handleTabSwitch(tab.url, tab.title);
  }
});
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  if (request.action === "syncAll") {
    console.log("\u{1F4E9} External syncAll from:", sender.url);
    updateSyncData().then(() => refreshGoalsAndPopupCache({ force: true })).then(() => enforceBlocklistOnOpenTabs()).then(() => sendResponse({ success: true, message: "Sync complete" })).catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
});
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "syncAll") {
    console.log("\u{1F4E9} syncAll from content/popup");
    updateSyncData().then(() => refreshGoalsAndPopupCache({ force: true })).then(() => enforceBlocklistOnOpenTabs()).then(() => sendResponse({ success: true })).catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
  if (request.action === "refreshPopupCache") {
    refreshGoalsAndPopupCache({ force: true }).then(() => sendResponse({ success: true })).catch((err) => sendResponse({ success: false, error: String(err) }));
    return true;
  }
  if (request.action === "workspaceToastFromDashboard") {
    showWorkspaceToastOnActiveTab(request.title, request.message, request.variant, {
      systemNotify: Boolean(request.systemNotify)
    }).then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (request.action === "resetTracking") {
    startTime = Date.now();
    lastSaveTime = null;
    scrollCount = 0;
    clickCount = 0;
    pageContent = "";
    chrome.storage.local.set({ startTime, lastSaveTime: null });
    sendResponse({ success: true });
  } else if (request.action === "pageLoaded") {
    console.log("\u{1F4C4} Page Loaded:", request.url);
    handleTabSwitch(request.url, request.title);
    pageContent = request.content || "";
  } else if (request.action === "titleChanged") {
    console.log("\u270F\uFE0F Title Changed:", request.title);
    activeTitle = request.title;
  } else if (request.action === "engagementActivity") {
    let reqHost = "";
    try {
      reqHost = normalizeBlockedHost(new URL(request.url).hostname);
    } catch (e) {
    }
    if (activeTab && reqHost && reqHost === activeTab) {
      scrollCount += request.scrolls || 0;
      clickCount += request.clicks || 0;
      console.log(`\u{1F5B1}\uFE0F Activity synced: ${scrollCount}s, ${clickCount}c`);
    }
  }
});
function scheduleMidnightReset() {
  const now = /* @__PURE__ */ new Date();
  const nextMidnight = new Date(now);
  nextMidnight.setHours(24, 0, 0, 0);
  const delayInMinutes = (nextMidnight.getTime() - now.getTime()) / (1e3 * 60);
  chrome.alarms.create("midnightReset", { delayInMinutes });
  console.log(`\u{1F4C5} Next midnight reset scheduled in ${Math.round(delayInMinutes)} minutes.`);
}
async function init() {
  const storage = await chrome.storage.local.get(["activeTab", "activeTitle", "startTime", "lastSaveTime", "blocklist", "preferences"]);
  if (storage.activeTab && storage.startTime) {
    activeTab = storage.activeTab;
    activeTitle = storage.activeTitle || "";
    startTime = storage.startTime;
    lastSaveTime = storage.lastSaveTime || null;
  }
  if (storage.blocklist) blocklist = storage.blocklist;
  if (storage.preferences) preferences = mergePreferenceDefaults(storage.preferences);
  chrome.alarms.create("heartbeat", { periodInMinutes: 0.1 });
  await updateSyncData();
  await refreshGoalsAndPopupCache({ force: true });
  await enforceBlocklistOnOpenTabs({ waitForInit: false });
  scheduleMidnightReset();
  try {
    if (chrome.idle?.setDetectionInterval) {
      chrome.idle.setDetectionInterval(120);
    }
  } catch (e) {
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") {
    if (changes.blocklist) blocklist = changes.blocklist.newValue || [];
    if (changes.preferences) {
      preferences = mergePreferenceDefaults(changes.preferences.newValue || preferences);
      scheduleFlowReminderAlarm();
    }
    console.log("\u{1F4BE} Storage update detected, local state synced.");
  }
});
