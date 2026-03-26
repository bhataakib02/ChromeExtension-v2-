// src/content.jsx
function safeRuntimeSendMessage(payload) {
  try {
    chrome.runtime.sendMessage(payload, () => {
      void chrome.runtime.lastError;
    });
  } catch {
  }
}
(() => {
  try {
    const { protocol, hostname, origin } = window.location;
    if (protocol !== "http:") return;
    if (hostname !== "localhost" && hostname !== "127.0.0.1") return;
    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      if (event.origin !== origin) return;
      if (event.data?.source !== "prodlytics-dashboard") return;
      if (event.data?.type === "PRODLYTICS_SYNC_EXTENSION") {
        safeRuntimeSendMessage({ action: "syncAll" });
        return;
      }
      if (event.data?.type === "PRODLYTICS_WORKSPACE_TOAST") {
        safeRuntimeSendMessage({
          action: "workspaceToastFromDashboard",
          title: event.data.title,
          message: event.data.message,
          variant: event.data.variant || "success",
          systemNotify: Boolean(event.data.systemNotify)
        });
      }
    });
  } catch (err) {
  }
})();
function showProdlyticsWorkspaceToast(title, message, variant = "success") {
  const existing = document.getElementById("prodlytics-workspace-toast");
  if (existing) existing.remove();
  const wrap = document.createElement("div");
  wrap.id = "prodlytics-workspace-toast";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");
  const prefersLight = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  const accent = variant === "error" ? prefersLight ? "#dc2626" : "#f87171" : prefersLight ? "#4f46e5" : "#a5b4fc";
  const bg = prefersLight ? "rgba(255, 255, 255, 0.97)" : "rgba(15, 23, 42, 0.96)";
  const fg = prefersLight ? "#0f172a" : "#f1f5f9";
  const borderCol = prefersLight ? "rgba(15, 23, 42, 0.12)" : "rgba(255, 255, 255, 0.14)";
  const shadow = prefersLight ? "0 12px 40px rgba(15,23,42,0.15), 0 0 0 1px rgba(15,23,42,0.06)" : "0 12px 40px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.08)";
  Object.assign(wrap.style, {
    position: "fixed",
    top: "20px",
    right: "20px",
    maxWidth: "min(380px, calc(100vw - 40px))",
    zIndex: "2147483647",
    padding: "16px 18px",
    borderRadius: "16px",
    background: bg,
    color: fg,
    fontFamily: 'system-ui, "Segoe UI", Roboto, sans-serif',
    fontSize: "14px",
    lineHeight: "1.45",
    boxShadow: shadow,
    border: `2px solid ${borderCol}`,
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    animation: "prodlytics-toast-in 0.35s ease-out"
  });
  const style = document.createElement("style");
  style.textContent = `@keyframes prodlytics-toast-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }`;
  wrap.appendChild(style);
  const h = document.createElement("div");
  h.textContent = title;
  Object.assign(h.style, {
    fontWeight: "800",
    marginBottom: "6px",
    color: accent,
    fontSize: "12px",
    letterSpacing: "0.06em",
    textTransform: "uppercase"
  });
  const p = document.createElement("div");
  p.textContent = message;
  p.style.color = fg;
  wrap.appendChild(h);
  wrap.appendChild(p);
  document.documentElement.appendChild(wrap);
  window.setTimeout(() => {
    wrap.style.opacity = "0";
    wrap.style.transition = "opacity 0.35s ease";
    window.setTimeout(() => wrap.remove(), 400);
  }, 6500);
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.action === "showWorkspaceToast") {
    try {
      showProdlyticsWorkspaceToast(msg.title, msg.message, msg.variant);
      sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false });
    }
    return true;
  }
});
var sendPageLoaded = () => {
  if (document.body) {
    safeRuntimeSendMessage({
      action: "pageLoaded",
      url: window.location.href,
      title: document.title,
      content: document.body.innerText.substring(0, 500)
      // Send snippet for AI
    });
  } else {
    setTimeout(sendPageLoaded, 100);
  }
};
sendPageLoaded();
var observer = new MutationObserver(() => {
  safeRuntimeSendMessage({
    action: "titleChanged",
    title: document.title
  });
});
var titleNode = document.querySelector("title");
if (titleNode) {
  observer.observe(titleNode, { childList: true, subtree: true });
}
var scrollCount = 0;
var clickCount = 0;
window.addEventListener("scroll", () => scrollCount++);
window.addEventListener("click", () => clickCount++);
setInterval(() => {
  if (scrollCount > 0 || clickCount > 0) {
    safeRuntimeSendMessage({
      action: "engagementActivity",
      scrolls: scrollCount,
      clicks: clickCount,
      url: window.location.href
    });
    scrollCount = 0;
    clickCount = 0;
  }
}, 15e3);
