(() => {
  "use strict";

  const modules = [
    ["dashboard.html", "Dashboard", "⌂"],
    ["inventory.html", "Inventory", "▦"],
    ["orders.html", "Sales & Orders", "↗"],
    ["customers.html", "Customers", "♙"],
    ["analytics.html", "Analytics", "▥"],
    ["reports.html", "Reports", "▤"],
    ["staff.html", "User Management", "♧"],
    ["purchasing.html", "Purchasing", "＋"],
    ["payments.html", "Order Payments", "₹"],
    ["returns.html", "Sales Returns", "↩"],
    ["finance.html", "Finance", "◈"],
    ["supplier-finance.html", "Supplier Payables", "▣"],
    ["communication.html", "Communication", "✉"],
    ["access-control.html", "Access Control", "⚙"],
    ["profile.html", "Profile", "○"]
  ];

  const frame = document.getElementById("moduleFrame");
  const nav = document.getElementById("moduleNavigation");
  const title = document.getElementById("workspaceTitle");
  const known = new Set(modules.map(([file]) => file));

  function currentFile() {
    const file = location.hash.replace(/^#\/?/, "").split(/[?&]/)[0];
    return known.has(file) ? file : "dashboard.html";
  }

  function setActive(file) {
    const item = modules.find(([name]) => name === file);
    title.textContent = item ? item[1] : "Workspace";
    nav.querySelectorAll("a[data-module]").forEach(link => {
      const active = link.dataset.module === file;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function navigate(file, push = true) {
    if (!known.has(file)) return;
    if (push && currentFile() !== file) history.pushState({ module: file }, "", "#/" + file);
    setActive(file);
    const next = new URL(file, location.href);
    if (frame.dataset.src !== next.href) {
      frame.dataset.src = next.href;
      frame.src = next.href;
    }
  }

  modules.forEach(([file, label, icon]) => {
    const link = document.createElement("a");
    link.href = "#/" + file;
    link.dataset.module = file;
    link.innerHTML = '<span class="nav-icon" aria-hidden="true"></span><span></span>';
    link.querySelector(".nav-icon").textContent = icon;
    link.querySelector("span:last-child").textContent = label;
    link.addEventListener("click", event => {
      event.preventDefault();
      navigate(file);
    });
    nav.appendChild(link);
  });

  function prepareFrame() {
    try {
      const doc = frame.contentDocument;
      if (!doc || !doc.head) return;
      if (!doc.getElementById("bizinsight-single-sidebar-frame-style")) {
        const style = doc.createElement("style");
        style.id = "bizinsight-single-sidebar-frame-style";
        style.textContent = `
          html, body { min-height:100%; }
          body { overflow-x:hidden !important; }
          body > .sidebar { display:none !important; }
          body > .main-content { margin-left:0 !important; width:100% !important; max-width:none !important; min-height:100vh; padding:28px clamp(18px, 3vw, 42px) !important; box-sizing:border-box; }
          .main-content .container { max-width:none; }
        `;
        doc.head.appendChild(style);
      }
      doc.addEventListener("click", event => {
        const anchor = event.target.closest("a[href]");
        if (!anchor || event.defaultPrevented || anchor.target === "_blank") return;
        const url = new URL(anchor.href, doc.baseURI);
        if (url.origin !== location.origin) return;
        const file = url.pathname.split("/").pop();
        if (known.has(file)) {
          event.preventDefault();
          navigate(file);
        }
      }, true);
    } catch (error) {
      console.error("Unable to prepare BizInsight module frame:", error);
    }
  }

  frame.addEventListener("load", prepareFrame);
  window.addEventListener("popstate", () => navigate(currentFile(), false));
  window.addEventListener("hashchange", () => navigate(currentFile(), false));

  // Start from a supported deep link or the dashboard.
  const initial = currentFile();
  if (!location.hash) history.replaceState({ module: initial }, "", "#/" + initial);
  navigate(initial, false);
})();
