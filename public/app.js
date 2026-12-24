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
  function watchImage(image, containerSelector) {
    function markBroken() {
      var frame = image.closest(containerSelector);
      if (frame) frame.classList.add("is-broken");
    }
    if (image.getAttribute("data-watch-image") === "1") return;
    image.setAttribute("data-watch-image", "1");
    if (image.complete && image.naturalWidth === 0) markBroken();
    else image.addEventListener("error", markBroken);
  }
  function watchImages(scope) {
    var container = scope || document;
    container.querySelectorAll("img.item-thumb-img").forEach(function (image) {
      watchImage(image, ".item-thumb");
    });
    container.querySelectorAll("img.detail-img").forEach(function (image) {
      watchImage(image, ".detail-image");
    });
  }
  watchImages(document);

  // Progressive infinite scroll: append the next page as the "Load more"
  // control approaches the viewport. The link remains a working fallback without JS.
  var loadMore = document.querySelector("[data-load-more]");
  var loadMoreLink = loadMore ? loadMore.querySelector("[data-load-more-link]") : null;
  var loadMoreStatus = loadMore ? loadMore.querySelector("[data-load-more-status]") : null;
  var itemsList = document.querySelector(".items");
  if (loadMore && loadMoreLink && itemsList) {
    var loading = false;
    var nextHref = loadMoreLink.getAttribute("href");
    var observer = null;

    var setStatus = function (text) {
      if (loadMoreStatus) loadMoreStatus.textContent = text;
    };

    var loadNext = function () {
      if (loading || !nextHref) return;
      loading = true;
      loadMoreLink.setAttribute("aria-busy", "true");
      setStatus("Loading more…");
      var requestUrl = new URL(nextHref, window.location.href);
      requestUrl.searchParams.set("partial", "1");
      fetch(requestUrl.toString(), {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      })
        .then(function (response) {
          if (!response.ok) throw new Error("HTTP " + response.status);
          return response.json();
        })
        .then(function (payload) {
          if (payload && typeof payload.html === "string" && payload.html) {
            var template = document.createElement("template");
            template.innerHTML = payload.html;
            var newList = template.content.querySelector(".items");
            if (newList) {
              while (newList.firstElementChild) itemsList.appendChild(newList.firstElementChild);
            }
            watchImages(itemsList);
          }
          nextHref = payload && typeof payload.next === "string" ? payload.next : null;
          loading = false;
          loadMoreLink.removeAttribute("aria-busy");
          if (nextHref) {
            loadMoreLink.setAttribute("href", nextHref);
            setStatus("");
            if (observer) {
              observer.unobserve(loadMore);
              observer.observe(loadMore);
            }
          } else {
            if (observer) observer.disconnect();
            loadMore.hidden = true;
          }
        })
        .catch(function () {
          loading = false;
          loadMoreLink.removeAttribute("aria-busy");
          setStatus("Could not load more. Try again.");
        });
    };

    loadMoreLink.addEventListener("click", function (event) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
        return;
      }
      event.preventDefault();
      loadNext();
    });

    if ("IntersectionObserver" in window) {
      observer = new IntersectionObserver(
        function (entries) {
          if (
            entries.some(function (entry) {
              return entry.isIntersecting;
            })
          ) {
            loadNext();
          }
        },
        { rootMargin: "600px 0px" }
      );
      observer.observe(loadMore);
    }
  }
})();
