// Runs in <head> before first paint: lets CSS hide pinned-chapter layers only when JS runs and motion is allowed.
(function () {
  var d = document.documentElement;
  d.classList.add("js");
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) d.classList.add("motion");
})();
