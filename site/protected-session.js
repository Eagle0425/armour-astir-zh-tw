(() => {
  const config = globalThis.ARMOUR_LOCKED;
  const storageKey = 'armour-unlock:' + config.release;
  const returning = sessionStorage.getItem(storageKey + ':returning');
  sessionStorage.removeItem(storageKey + ':returning');
  navigator.serviceWorker.addEventListener('message', ({data, ports}) => {
    if (data?.type === 'REQUEST_KEY' && data.release === config.release) {
      ports[0]?.postMessage(sessionStorage.getItem(storageKey));
    }
  });
  if (returning && location.hash) {
    // Reloading the shell may restore its old scroll position instead of the protected anchor.
    window.addEventListener('load', () => {
      try {
        const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
        if (target) requestAnimationFrame(() => target.scrollIntoView());
      } catch {
        // A malformed fragment does not affect the chapter.
      }
    }, {once: true});
  }
})();
