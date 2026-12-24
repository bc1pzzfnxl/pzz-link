(function () {
  var root = document.documentElement;

  // Light/dark toggle, persisted under the same "theme" key as the blog.
  var themeBtn = document.getElementById("theme-btn");
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var dark = root.classList.toggle("dark-mode");
      try {
        localStorage.setItem("theme", dark ? "dark" : "light");
      } catch (error) {
        // ignore storage failures
      }
    });
  }

  // Mobile category drawer.
  var menuBtn = document.getElementById("menu-btn");
  var scrim = document.getElementById("scrim");
  var sidebar = document.getElementById("sidebar");
  function setSidebarOpen(open) {
    document.body.classList.toggle("sidebar-open", open);
    if (menuBtn) menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (menuBtn) {
    menuBtn.addEventListener("click", function () {
      setSidebarOpen(!document.body.classList.contains("sidebar-open"));
    });
  }
  if (scrim) {
    scrim.addEventListener("click", function () {
      setSidebarOpen(false);
    });
  }
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") setSidebarOpen(false);
  });
  if (sidebar) {
    sidebar.addEventListener("click", function (event) {
      var target = event.target;
      if (
        target &&
        typeof target.closest === "function" &&
        target.closest("a") &&
        window.matchMedia("(max-width: 900px)").matches
      ) {
        setSidebarOpen(false);
      }
    });
  }

  // Remember which tag branches the visitor opened across navigations.
  var STORAGE_KEY = "pzz-link:open-tags";
  var opened = new Set();
  try {
    var stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (Array.isArray(stored)) stored.forEach(function (id) { opened.add(String(id)); });
  } catch (error) {
    // ignore malformed storage
  }
  document.querySelectorAll("details[data-tag-id]").forEach(function (detail) {
    var id = detail.getAttribute("data-tag-id");
    if (!id) return;
    if (opened.has(id)) detail.open = true;
    detail.addEventListener("toggle", function () {
      if (detail.open) opened.add(id);
      else opened.delete(id);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(opened)));
      } catch (error) {
        // ignore storage failures
      }
    });
  });

  // Show an inline placeholder instead of removing media when an image fails.
  // Event listeners stay in this file (no inline handlers) to respect the CSP.
  function watchImage(image, containerSelector, brokenClass) {
    function markBroken() {
      var frame = image.closest(containerSelector);
      if (frame) frame.classList.add(brokenClass);
    }
    if (image.complete && image.naturalWidth === 0) markBroken();
    else image.addEventListener("error", markBroken);
  }
  document.querySelectorAll("img.item-thumb-img").forEach(function (image) {
    watchImage(image, ".item-thumb", "is-broken");
  });
  document.querySelectorAll("img.detail-img").forEach(function (image) {
    watchImage(image, ".detail-image", "is-broken");
  });
})();
