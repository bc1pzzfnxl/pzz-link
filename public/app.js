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
    if (Array.isArray(stored))
      stored.forEach(function (id) {
        opened.add(String(id));
      });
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

  // ---------------------------------------------------------- Instant UI
  // The server embeds a compact collection snapshot in an inert <template>.
  // Search and category views are computed and rendered locally from it, so
  // typing and category clicks never wait for a document navigation. Every
  // view still has an SSR route (no-JS fallback) and the URL/history are kept
  // in sync.
  var PAGE_SIZE = 50;
  var IMAGE_FALLBACK =
    '<svg class="image-fallback-icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"></rect>' +
    '<circle cx="5.5" cy="6" r="1.2" fill="currentColor"></circle>' +
    '<path d="M2.5 11.5 6 8l2.5 2.2L10.5 8l3 3.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path>' +
    "</svg>";

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (char) {
      if (char === "&") return "&amp;";
      if (char === "<") return "&lt;";
      if (char === ">") return "&gt;";
      if (char === '"') return "&quot;";
      return "&#39;";
    });
  }

  function truncate(text, max) {
    var limit = max || 180;
    var flat = String(text)
      .replace(/\s+/g, " ")
      .trim();
    if (flat.length <= limit) return flat;
    return flat.slice(0, limit - 1).trimEnd() + "…";
  }

  function displayHost(url) {
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    } catch (error) {
      return url;
    }
  }

  function tagHref(path) {
    return (
      "/tag/" +
      String(path)
        .split("/")
        .map(function (segment) {
          return encodeURIComponent(segment);
        })
        .join("/")
    );
  }

  function bookmarkHref(id, from) {
    return "/bookmark/" + id + "?from=" + encodeURIComponent(from);
  }

  function imageSrc(item) {
    var version = item.updated_at || item.created_at;
    return version
      ? "/img/" + item.id + "?v=" + encodeURIComponent(version)
      : "/img/" + item.id;
  }

  function searchHref(query) {
    if (!query) return "/search";
    return "/search?" + new URLSearchParams({ q: query }).toString();
  }

  function withPage(base, page) {
    if (page <= 1) return base;
    return base + (base.indexOf("?") >= 0 ? "&" : "?") + "page=" + page;
  }

  function readBootstrap() {
    var template = document.getElementById("pzz-data");
    if (!template || !template.content) return null;
    try {
      var data = JSON.parse(template.content.textContent || "");
      if (!data || !Array.isArray(data.items) || !Array.isArray(data.tags)) return null;
      var tags = new Map();
      var byPath = new Map();
      var children = new Map();
      data.tags.forEach(function (row) {
        var tag = {
          id: row[0],
          title: row[1],
          color: row[2],
          parent: row[3],
          path: row[4],
          pinned: row[5],
          description: row[6],
        };
        tags.set(tag.id, tag);
        byPath.set(tag.path.toLowerCase(), tag);
        var kids = children.get(tag.parent);
        if (kids) kids.push(tag.id);
        else children.set(tag.parent, [tag.id]);
      });
      var items = data.items.map(function (row) {
        return {
          id: row[0],
          title: row[1],
          description: row[2],
          url: row[3],
          comments: row[4],
          created_at: row[5],
          updated_at: row[6],
          image: row[7] ? "1" : "",
          tags: row[8],
          titleLc: row[1].toLocaleLowerCase(),
          descriptionLc: row[2].toLocaleLowerCase(),
          commentsLc: row[4].toLocaleLowerCase(),
          urlLc: row[3].toLocaleLowerCase(),
        };
      });
      return { siteName: data.siteName, tags: tags, byPath: byPath, children: children, items: items };
    } catch (error) {
      return null;
    }
  }

  function initMcpDialog() {
    var dialog = document.getElementById("mcp-dialog");
    if (!dialog) return;
    var tabs = Array.prototype.slice.call(dialog.querySelectorAll("[data-mcp-tab]"));
    var panels = Array.prototype.slice.call(dialog.querySelectorAll("[data-mcp-panel]"));

    function selectTab(name, focusTab) {
      tabs.forEach(function (tab) {
        var active = tab.getAttribute("data-mcp-tab") === name;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.setAttribute("tabindex", active ? "0" : "-1");
        if (active && focusTab) tab.focus();
      });
      panels.forEach(function (panel) {
        panel.hidden = panel.getAttribute("data-mcp-panel") !== name;
      });
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        selectTab(tab.getAttribute("data-mcp-tab") || "agent", false);
      });
      tab.addEventListener("keydown", function (event) {
        var next = null;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        var target = tabs[next];
        if (target) selectTab(target.getAttribute("data-mcp-tab") || "agent", true);
      });
    });

    document.querySelectorAll("[data-mcp-open]").forEach(function (button) {
      button.addEventListener("click", function (event) {
        event.preventDefault();
        selectTab("agent", false);
        if (typeof dialog.showModal === "function") {
          if (!dialog.open) dialog.showModal();
        } else {
          dialog.setAttribute("open", "");
        }
      });
    });
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog && typeof dialog.close === "function") dialog.close();
    });

    var status = dialog.querySelector("[data-mcp-copy-status]");
    function setStatus(element, text) {
      if (!element) return;
      element.textContent = text;
      if (element._pzzTimer) clearTimeout(element._pzzTimer);
      if (text) {
        element._pzzTimer = setTimeout(function () {
          element.textContent = "";
        }, 2400);
      }
    }
    function fallbackCopy(text) {
      var area = document.createElement("textarea");
      area.value = text;
      area.className = "visually-hidden";
      area.setAttribute("readonly", "");
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (error) {
        ok = false;
      }
      area.remove();
      return ok;
    }
    dialog.querySelectorAll("[data-mcp-copy]").forEach(function (copyBtn) {
      copyBtn.addEventListener("click", function () {
        var targetId = copyBtn.getAttribute("data-copy-target") || "";
        var source = document.getElementById(targetId);
        var text = source ? String(source.textContent || "").trim() : "";
        var panel = copyBtn.closest("[data-mcp-panel]");
        var panelStatus = panel
          ? panel.querySelector("[data-mcp-copy-status]")
          : status;
        if (!text) return;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(text).then(
            function () {
              setStatus(panelStatus, "Copied.");
            },
            function () {
              setStatus(
                panelStatus,
                fallbackCopy(text) ? "Copied." : "Copy failed — select the text above.",
              );
            },
          );
        } else {
          setStatus(
            panelStatus,
            fallbackCopy(text) ? "Copied." : "Copy failed — select the text above.",
          );
        }
      });
    });
  }

  function initServerSearch() {
    var DEBOUNCE_MS = 120;
    var timer = null;
    var controller = null;
    var seq = 0;
    var latestQuery = null;
    var base = null;

    function clearAfterHead(head) {
      var sibling = head.nextElementSibling;
      while (sibling) {
        var next = sibling.nextElementSibling;
        sibling.remove();
        sibling = next;
      }
    }

    function updateHead(query, meta) {
      var main = document.getElementById("main");
      var head = main ? main.querySelector(".page-head") : null;
      if (!head) return null;
      var title = head.querySelector(".page-title");
      if (title) title.textContent = "Search";
      var metaEl = head.querySelector(".page-meta");
      if (metaEl) metaEl.textContent = meta;
      var description = head.querySelector(".page-desc");
      if (description) description.remove();
      var brand = document.querySelector(".brand");
      var name = brand ? String(brand.textContent || "").trim() : "";
      document.title = "Search" + (name ? " · " + name : "");
      return { main: main, head: head };
    }

    function loadMoreHtml(payload) {
      if (!payload || typeof payload.next !== "string" || !payload.next) return "";
      var remaining = Number(payload.remaining);
      var label = remaining > 0 ? " (" + remaining + " more)" : "";
      return (
        '<div class="load-more" data-load-more><a class="load-more-btn" href="' +
        escapeHtml(payload.next) +
        '" rel="next" data-load-more-link>Load more' +
        escapeHtml(label) +
        '</a><p class="load-more-status" role="status" aria-live="polite" data-load-more-status></p></div>'
      );
    }

    function captureBase() {
      if (base || window.location.pathname === "/search") return;
      var main = document.getElementById("main");
      if (!main || !main.querySelector(".page-head")) return;
      base = {
        url: window.location.pathname + window.location.search,
        title: document.title,
        mainHtml: main.innerHTML,
      };
    }

    function focusSearchInput() {
      var input = document.getElementById("q");
      if (!input) return;
      input.value = "";
      try {
        input.focus({ preventScroll: true });
      } catch (error) {
        input.focus();
      }
    }

    function refreshImageWatchers(main) {
      main.querySelectorAll("img[data-watch-image]").forEach(function (image) {
        image.removeAttribute("data-watch-image");
      });
      watchImages(main);
    }

    function restoreBase() {
      if (!base) {
        loadHomeBase();
        return;
      }
      var main = document.getElementById("main");
      if (!main) return;
      main.removeAttribute("aria-busy");
      main.innerHTML = base.mainHtml;
      refreshImageWatchers(main);
      document.title = base.title;
      if (window.location.pathname + window.location.search !== base.url) {
        window.history.replaceState({ pzz: true }, "", base.url);
      }
      focusSearchInput();
    }

    function applyHomeBase(payload) {
      var main = document.getElementById("main");
      var head = main ? main.querySelector(".page-head") : null;
      if (!main || !head) {
        window.location.href = "/";
        return;
      }
      var title = head.querySelector(".page-title");
      if (title) title.textContent = "All bookmarks";
      var meta = head.querySelector(".page-meta");
      if (meta) meta.textContent = String(payload.meta || "");
      var description = head.querySelector(".page-desc");
      if (description) description.remove();
      clearAfterHead(head);
      main.insertAdjacentHTML(
        "beforeend",
        String(payload.html || "") + loadMoreHtml(payload),
      );
      watchImages(main);
      var brand = document.querySelector(".brand");
      var name = brand ? String(brand.textContent || "").trim() : "";
      document.title = "All bookmarks" + (name ? " · " + name : "");
      if (window.location.pathname + window.location.search !== "/") {
        window.history.replaceState({ pzz: true }, "", "/");
      }
      focusSearchInput();
    }

    function loadHomeBase() {
      var main = document.getElementById("main");
      if (!main) {
        window.location.href = "/";
        return;
      }
      var requestId = seq;
      main.setAttribute("aria-busy", "true");
      controller = typeof AbortController === "function" ? new AbortController() : null;
      fetch("/?partial=1", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined,
      })
        .then(function (response) {
          if (!response.ok) throw new Error("HTTP " + response.status);
          return response.json();
        })
        .then(function (payload) {
          if (requestId !== seq || latestQuery !== "") return;
          controller = null;
          main.removeAttribute("aria-busy");
          applyHomeBase(payload || {});
        })
        .catch(function (error) {
          if (error && error.name === "AbortError") return;
          if (requestId !== seq || latestQuery !== "") return;
          controller = null;
          main.removeAttribute("aria-busy");
          window.location.href = "/";
        });
    }

    function applyResult(query, payload) {
      var parts = updateHead(query, String(payload.meta || ""));
      if (!parts) {
        window.location.href = searchHref(query);
        return;
      }
      clearAfterHead(parts.head);
      parts.main.insertAdjacentHTML(
        "beforeend",
        String(payload.html || "") + loadMoreHtml(payload),
      );
      watchImages(parts.main);
    }

    function fetchQuery(query, requestId) {
      var main = document.getElementById("main");
      if (!main) {
        window.location.href = searchHref(query);
        return;
      }
      main.setAttribute("aria-busy", "true");
      controller = typeof AbortController === "function" ? new AbortController() : null;
      var params = new URLSearchParams({ q: query, partial: "1" });
      fetch("/search?" + params.toString(), {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined,
      })
        .then(function (response) {
          if (!response.ok) throw new Error("HTTP " + response.status);
          return response.json();
        })
        .then(function (payload) {
          if (requestId !== seq || query !== latestQuery) return;
          controller = null;
          main.removeAttribute("aria-busy");
          applyResult(query, payload || {});
        })
        .catch(function (error) {
          if (error && error.name === "AbortError") return;
          if (requestId !== seq || query !== latestQuery) return;
          controller = null;
          main.removeAttribute("aria-busy");
          var head = main.querySelector(".page-head");
          var meta = head ? head.querySelector(".page-meta") : null;
          if (meta) meta.textContent = "Search unavailable. Press Enter to retry.";
        });
    }

    document.addEventListener("input", function (event) {
      var target = event.target;
      if (!target || target.id !== "q") return;
      var query = String(target.value || "").trim();
      latestQuery = query;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (controller) {
        controller.abort();
        controller = null;
      }
      seq += 1;
      var main = document.getElementById("main");
      if (main) main.removeAttribute("aria-busy");
      if (!query) {
        if (base) restoreBase();
        else {
          if (window.location.pathname + window.location.search !== "/") {
            window.history.replaceState({ pzz: true }, "", "/");
          }
          loadHomeBase();
        }
        return;
      }
      var next = searchHref(query);
      if (window.location.pathname + window.location.search !== next) {
        window.history.replaceState({ pzz: true }, "", next);
      }
      var requestId = seq;
      timer = setTimeout(function () {
        timer = null;
        fetchQuery(query, requestId);
      }, DEBOUNCE_MS);
    });

    captureBase();
  }

  initMcpDialog();

  var model = readBootstrap();
  if (model) {
    initInstant();
    root.setAttribute("data-pzz-ready", "1");
  } else {
    initServerSearch();
  }

  function initInstant() {
    var state = {
      active: false,
      view: null,
      results: [],
      page: 1,
      totalPages: 1,
      from: "/",
    };
    var loadObserver = null;

    function resolveTag(rawPath) {
      var wanted = String(rawPath)
        .split("/")
        .map(function (part) {
          return part.trim();
        })
        .filter(function (part) {
          return part.length > 0;
        })
        .join("/")
        .toLowerCase();
      return model.byPath.get(wanted) || null;
    }

    function decodePath(rawPath) {
      try {
        return rawPath
          .split("/")
          .map(function (segment) {
            return decodeURIComponent(segment);
          })
          .join("/");
      } catch (error) {
        return null;
      }
    }

    function parseRoute(urlString) {
      var url;
      try {
        url = new URL(urlString, window.location.origin);
      } catch (error) {
        return null;
      }
      if (url.origin !== window.location.origin) return null;
      if (url.pathname === "/") {
        return {
          kind: url.searchParams.get("untagged") === "1" ? "untagged" : "home",
          url: url,
        };
      }
      if (url.pathname === "/search") {
        return {
          kind: "search",
          query: (url.searchParams.get("q") || "").trim(),
          url: url,
        };
      }
      if (url.pathname.indexOf("/tag/") === 0) {
        var raw = decodePath(url.pathname.slice(5));
        if (raw === null) return null;
        var tag = resolveTag(raw);
        if (!tag) return null;
        return { kind: "category", tag: tag, url: url };
      }
      return null;
    }

    function pageFromUrl(url) {
      var parsed = Number(url.searchParams.get("page"));
      return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
    }

    function descendantIds(rootId) {
      var found = new Set();
      var stack = [rootId];
      while (stack.length > 0) {
        var current = stack.pop();
        if (found.has(current)) continue;
        found.add(current);
        var kids = model.children.get(current) || [];
        for (var i = 0; i < kids.length; i++) stack.push(kids[i]);
      }
      return found;
    }

    function searchItems(query) {
      var needle = query.toLocaleLowerCase();
      if (!needle) return [];
      var scored = [];
      for (var i = 0; i < model.items.length; i++) {
        var item = model.items[i];
        var score = 0;
        if (item.titleLc.includes(needle)) score = 3;
        else if (item.descriptionLc.includes(needle)) score = 2;
        else if (item.commentsLc.includes(needle)) score = 2;
        else if (item.urlLc.includes(needle)) score = 1;
        if (score > 0) scored.push({ item: item, score: score });
      }
      scored.sort(function (a, b) {
        return b.score - a.score || b.item.id - a.item.id;
      });
      return scored.map(function (entry) {
        return entry.item;
      });
    }

    function sortedAll() {
      return model.items.slice().sort(function (a, b) {
        return b.id - a.id;
      });
    }

    function buildView(route) {
      var results;
      var heading;
      var meta;
      var description = "";
      var query = "";
      var from;
      var emptyText = "No bookmarks here.";
      if (route.kind === "home") {
        results = sortedAll();
        heading = "All bookmarks";
        meta = results.length + " bookmark" + (results.length === 1 ? "" : "s");
        from = "/";
      } else if (route.kind === "untagged") {
        results = sortedAll().filter(function (item) {
          return item.tags.length === 0;
        });
        heading = "Untagged";
        meta = results.length + " bookmark" + (results.length === 1 ? "" : "s");
        from = "/?untagged=1";
      } else if (route.kind === "category") {
        var tag = route.tag;
        var ids = descendantIds(tag.id);
        results = sortedAll().filter(function (item) {
          for (var i = 0; i < item.tags.length; i++) {
            if (ids.has(item.tags[i])) return true;
          }
          return false;
        });
        heading = tag.path.split("/").join(" / ");
        meta = results.length + " bookmark" + (results.length === 1 ? "" : "s") + " in this folder";
        description = tag.description || "";
        from = tagHref(tag.path);
      } else {
        query = route.query;
        heading = "Search";
        if (!query) {
          results = [];
          meta = "Type a keyword to search titles, descriptions, notes and URLs.";
          emptyText = "No search yet.";
        } else {
          results = searchItems(query);
          meta =
            results.length +
            " result" +
            (results.length === 1 ? "" : "s") +
            " for “" +
            query +
            "”";
          emptyText = "No results.";
        }
        from = searchHref(query);
      }
      var totalPages = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
      return {
        kind: route.kind,
        tag: route.tag || null,
        query: query,
        heading: heading,
        meta: meta,
        description: description,
        from: from,
        emptyText: emptyText,
        title: heading,
        results: results,
        totalPages: totalPages,
      };
    }

    function pageSlice(view, requested) {
      var page = Math.min(Math.max(1, requested), view.totalPages);
      return {
        page: page,
        items: view.results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      };
    }

    function tagDot(tag) {
      return '<span class="tag-dot" data-tag-id="' + escapeHtml(String(tag.id)) + '" aria-hidden="true"></span>';
    }

    function renderRow(item, from) {
      var href = escapeHtml(bookmarkHref(item.id, from));
      var title = escapeHtml(item.title || item.url);
      var parts = ['<li class="item">'];
      if (item.image) {
        parts.push(
          '<a class="item-thumb" href="' +
            href +
            '" tabindex="-1" aria-label="Open ' +
            title +
            '"><img class="item-thumb-img" src="' +
            escapeHtml(imageSrc(item)) +
            '" alt="" width="88" height="56" loading="lazy" decoding="async"><span class="item-thumb-fallback" aria-hidden="true">' +
            IMAGE_FALLBACK +
            "</span></a>",
        );
      }
      var date = item.created_at ? item.created_at.slice(0, 10) : "";
      var host = escapeHtml(displayHost(item.url) || item.url);
      parts.push(
        '<div class="item-body"><div class="item-head"><a class="item-title" href="' +
          href +
          '">' +
          title +
          "</a>" +
          (date ? '<time class="item-date">' + escapeHtml(date) + "</time>" : "") +
          '</div><div class="item-meta"><span class="item-host">' +
          host +
          "</span>",
      );
      for (var i = 0; i < item.tags.length; i++) {
        var tag = model.tags.get(item.tags[i]);
        if (!tag) continue;
        parts.push(
          '<a class="tag-chip" href="' +
            escapeHtml(tagHref(tag.path)) +
            '">' +
            tagDot(tag) +
            "<span>" +
            escapeHtml(tag.path) +
            "</span></a>",
        );
      }
      parts.push("</div>");
      var description = truncate(item.description);
      if (description) parts.push('<p class="item-desc">' + escapeHtml(description) + "</p>");
      parts.push("</div></li>");
      return parts.join("");
    }

    function renderList(items, from, emptyText) {
      if (items.length === 0) return '<p class="empty">' + escapeHtml(emptyText) + "</p>";
      var html = ['<ol class="items">'];
      for (var i = 0; i < items.length; i++) html.push(renderRow(items[i], from));
      html.push("</ol>");
      return html.join("");
    }

    function loadMoreHtml(view, page) {
      var remaining = Math.max(0, view.results.length - page * PAGE_SIZE);
      if (remaining <= 0) return "";
      return (
        '<div class="load-more" data-load-more><a class="load-more-btn" href="' +
        escapeHtml(withPage(view.from, page + 1)) +
        '" rel="next" data-load-more-link>Load more (' +
        remaining +
        ' more)</a><p class="load-more-status" role="status" aria-live="polite" data-load-more-status></p></div>'
      );
    }

    function searchFormHtml(query) {
      return (
        '<search><form class="search-form" action="/search" method="get">' +
        '<label class="visually-hidden" for="q">Search</label>' +
        '<input class="search-input" id="q" type="search" name="q" value="' +
        escapeHtml(query || "") +
        '" placeholder="Search bookmarks…" autocomplete="off" spellcheck="false">' +
        '<button class="search-btn" type="submit">Search</button></form></search>'
      );
    }

    function headerHtml(view) {
      return (
        '<header class="page-head"><h1 class="page-title">' +
        escapeHtml(view.heading) +
        '</h1><p class="page-meta">' +
        escapeHtml(view.meta) +
        "</p>" +
        (view.description
          ? '<p class="page-desc">' + escapeHtml(view.description) + "</p>"
          : "") +
        searchFormHtml(view.kind === "search" ? view.query : "") +
        "</header>"
      );
    }

    function revealActiveTag(tag) {
      var cursor = tag ? tag.parent : 0;
      var changed = false;
      while (cursor) {
        var detail = document.querySelector('details[data-tag-id="' + cursor + '"]');
        if (detail && !detail.open) {
          detail.open = true;
          opened.add(String(cursor));
          changed = true;
        }
        var parent = model.tags.get(cursor);
        cursor = parent ? parent.parent : 0;
      }
      if (changed) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(opened)));
        } catch (error) {
          // ignore storage failures
        }
      }
    }

    function setActive(view) {
      var activeHref = view.kind === "category" ? tagHref(view.tag.path) : "/";
      if (view.kind === "untagged") activeHref = "/?untagged=1";
      document.querySelectorAll("aside a.nav-link, aside a.tag-link").forEach(function (link) {
        var isActive = link.getAttribute("href") === activeHref;
        link.classList.toggle("is-active", isActive);
        if (isActive) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
      if (view.kind === "category") revealActiveTag(view.tag);
    }

    function updateTitle(view) {
      document.title = view.title + " · " + model.siteName;
    }

    function renderView(view, requestedPage, scrollTop) {
      if (loadObserver) {
        loadObserver.disconnect();
        loadObserver = null;
      }
      var sliced = pageSlice(view, requestedPage);
      state = {
        active: true,
        view: view,
        results: view.results,
        page: sliced.page,
        totalPages: view.totalPages,
        from: view.from,
      };
      setActive(view);
      updateTitle(view);
      var main = document.getElementById("main");
      if (!main) return false;
      main.innerHTML =
        headerHtml(view) +
        renderList(sliced.items, view.from, view.emptyText) +
        loadMoreHtml(view, sliced.page);
      watchImages(main);
      setupLoadMore();
      if (scrollTop) window.scrollTo(0, 0);
      return true;
    }

    function renderSearch(query) {
      var view = buildView({ kind: "search", query: query });
      var main = document.getElementById("main");
      if (!main) return false;
      var head = main.querySelector(".page-head");
      var input = head ? head.querySelector("#q") : null;
      if (!head || !input) {
        window.location.href = searchHref(view.query);
        return false;
      }
      if (loadObserver) {
        loadObserver.disconnect();
        loadObserver = null;
      }
      var sliced = pageSlice(view, 1);
      state = {
        active: true,
        view: view,
        results: view.results,
        page: sliced.page,
        totalPages: view.totalPages,
        from: view.from,
      };
      setActive(view);
      updateTitle(view);
      var title = head.querySelector(".page-title");
      var meta = head.querySelector(".page-meta");
      if (title) title.textContent = view.heading;
      if (meta) meta.textContent = view.meta;
      var description = head.querySelector(".page-desc");
      if (description) description.remove();
      var sibling = head.nextElementSibling;
      while (sibling) {
        var next = sibling.nextElementSibling;
        sibling.remove();
        sibling = next;
      }
      main.insertAdjacentHTML(
        "beforeend",
        renderList(sliced.items, view.from, view.emptyText) + loadMoreHtml(view, sliced.page),
      );
      watchImages(main);
      setupLoadMore();
      return true;
    }

    function updateSearchUrl(query) {
      var next = searchHref(query);
      if (window.location.pathname + window.location.search !== next) {
        window.history.replaceState({ pzz: true }, "", next);
      }
    }

    function setupLoadMore() {
      if (loadObserver) {
        loadObserver.disconnect();
        loadObserver = null;
      }
      var loadMore = document.querySelector("[data-load-more]");
      var link = loadMore ? loadMore.querySelector("[data-load-more-link]") : null;
      var status = loadMore ? loadMore.querySelector("[data-load-more-status]") : null;
      if (!loadMore || !link) return;
      var loading = false;
      var observer = null;

      function setStatus(text) {
        if (status) status.textContent = text;
      }

      function finishControl() {
        if (state.page < state.totalPages) {
          link.setAttribute("href", withPage(state.from, state.page + 1));
          loadMore.hidden = false;
          setStatus("");
          if (observer) {
            observer.unobserve(loadMore);
            observer.observe(loadMore);
          }
        } else {
          if (observer) observer.disconnect();
          loadMore.hidden = true;
        }
      }

      function appendNextLocalPage() {
        var nextPage = state.page + 1;
        var items = state.results.slice((nextPage - 1) * PAGE_SIZE, nextPage * PAGE_SIZE);
        state.page = nextPage;
        var itemsList = document.querySelector("main .items");
        if (itemsList && items.length > 0) {
          var holder = document.createElement("div");
          holder.innerHTML = items
            .map(function (item) {
              return renderRow(item, state.from);
            })
            .join("");
          while (holder.firstElementChild) itemsList.appendChild(holder.firstElementChild);
          watchImages(itemsList);
        }
      }

      function loadNextNetwork(requestUrl) {
        fetch(requestUrl.toString(), {
          headers: { Accept: "application/json" },
          credentials: "same-origin",
        })
          .then(function (response) {
            if (!response.ok) throw new Error("HTTP " + response.status);
            return response.json();
          })
          .then(function (payload) {
            var itemsList = document.querySelector("main .items");
            if (payload && typeof payload.html === "string" && payload.html && itemsList) {
              var template = document.createElement("template");
              template.innerHTML = payload.html;
              var newList = template.content.querySelector(".items");
              if (newList) {
                while (newList.firstElementChild) itemsList.appendChild(newList.firstElementChild);
              }
              watchImages(itemsList);
            }
            var nextHref = payload && typeof payload.next === "string" ? payload.next : null;
            loading = false;
            link.removeAttribute("aria-busy");
            if (nextHref) {
              link.setAttribute("href", nextHref);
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
            link.removeAttribute("aria-busy");
            setStatus("Could not load more. Try again.");
          });
      }

      function loadNext() {
        if (loading) return;
        if (state.active) {
          if (state.page >= state.totalPages) return;
          loading = true;
          link.setAttribute("aria-busy", "true");
          setStatus("Loading more…");
          appendNextLocalPage();
          loading = false;
          link.removeAttribute("aria-busy");
          finishControl();
          return;
        }
        loading = true;
        link.setAttribute("aria-busy", "true");
        setStatus("Loading more…");
        var requestUrl = new URL(link.getAttribute("href") || "", window.location.href);
        requestUrl.searchParams.set("partial", "1");
        loadNextNetwork(requestUrl);
      }

      link.addEventListener("click", function (event) {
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
          { rootMargin: "600px 0px" },
        );
        loadObserver = observer;
        observer.observe(loadMore);
      }
    }

    function renderLocation(url, scrollTop) {
      var route = parseRoute(url.href);
      if (!route) return false;
      var view = buildView(route);
      return renderView(view, pageFromUrl(url), scrollTop);
    }

    // Sync the initial state with the server-rendered page (including ?page=N).
    var initialRoute = parseRoute(window.location.href);
    if (initialRoute) {
      var initialView = buildView(initialRoute);
      var initialSlice = pageSlice(initialView, pageFromUrl(initialRoute.url));
      state = {
        active: true,
        view: initialView,
        results: initialView.results,
        page: initialSlice.page,
        totalPages: initialView.totalPages,
        from: initialView.from,
      };
    }
    setupLoadMore();

    document.addEventListener("click", function (event) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      var target = event.target;
      var link = target && typeof target.closest === "function" ? target.closest("a[href]") : null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      var href = link.getAttribute("href") || "";
      if (href.charAt(0) !== "/") return;
      var url;
      try {
        url = new URL(href, window.location.origin);
      } catch (error) {
        return;
      }
      if (url.origin !== window.location.origin) return;
      var route = parseRoute(url.href);
      if (!route) return;
      event.preventDefault();
      window.history.pushState({ pzz: true }, "", url.pathname + url.search);
      renderLocation(url, true);
    });

    document.addEventListener("input", function (event) {
      var target = event.target;
      if (!target || target.id !== "q") return;
      var query = String(target.value || "").trim();
      updateSearchUrl(query);
      renderSearch(query);
    });

    document.addEventListener("submit", function (event) {
      var form = event.target;
      if (!form || !form.classList || !form.classList.contains("search-form")) return;
      event.preventDefault();
      var input = form.querySelector("#q");
      var query = input ? String(input.value || "").trim() : "";
      var onSearch = window.location.pathname === "/search";
      if (!onSearch) {
        window.history.pushState({ pzz: true }, "", searchHref(query));
        renderSearch(query);
        window.scrollTo(0, 0);
      } else {
        updateSearchUrl(query);
        renderSearch(query);
      }
    });

    window.addEventListener("popstate", function () {
      var route = parseRoute(window.location.href);
      if (!route) {
        window.location.reload();
        return;
      }
      var view = buildView(route);
      var input = document.querySelector(".search-input");
      if (view.kind === "search" && input) {
        input.value = view.query;
      }
      renderView(view, pageFromUrl(route.url), false);
    });
  }
})();
