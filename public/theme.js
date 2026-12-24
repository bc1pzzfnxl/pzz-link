(function () {
  try {
    var stored = localStorage.getItem("theme");
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (stored === "dark" || (!stored && prefersDark)) {
      document.documentElement.classList.add("dark-mode");
    }
  } catch (error) {
    // localStorage can be unavailable (private mode / blocked storage).
  }
})();
