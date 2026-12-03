(() => {
  const config = globalThis.ARMOUR_LOCKED;
  const storageKey = 'armour-unlock:' + config.release;
  const form = document.getElementById('unlock-form');
  const field = document.getElementById('unlock-password');
  const status = document.getElementById('unlock-status');
  const button = form.querySelector('button');
  const sw = navigator.serviceWorker;
  const timeout = 15000;

  function sendKey(worker, key) {
    const channel = new MessageChannel();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        channel.port1.close();
        reject(new Error('worker timeout'));
      }, timeout);
      channel.port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(data?.ok === true);
      };
      worker.postMessage({ type: 'UNLOCK', key }, [channel.port2]);
    });
  }

  async function currentWorker() {
    await sw.register(config.base + 'protected-worker.js', {
      scope: config.base, updateViaCache: 'none',
    });
    await sw.ready;
    if (sw.controller) return sw.controller;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sw.removeEventListener('controllerchange', changed);
        reject(new Error('worker did not take control'));
      }, timeout);
      function changed() {
        if (!sw.controller) return;
        clearTimeout(timer);
        sw.removeEventListener('controllerchange', changed);
        resolve(sw.controller);
      }
      sw.addEventListener('controllerchange', changed);
      changed();
    });
  }

  async function open(worker, key) {
    if (!await sendKey(worker, key)) return false;
    sessionStorage.setItem(storageKey, key);
    // Set only while establishing control of the current navigation.
    sessionStorage.setItem(storageKey + ':returning', '1');
    location.reload();
    return true;
  }

  async function initialize() {
    if (!sw || !globalThis.crypto?.subtle) {
      status.textContent = '這個瀏覽器無法解鎖。請使用支援 Service Worker 的瀏覽器，並以 HTTPS 開啟網站。';
      return;
    }

    sw.addEventListener('message', ({data, ports}) => {
      if (data?.type === 'REQUEST_KEY' && data.release === config.release) {
        ports[0]?.postMessage(sessionStorage.getItem(storageKey));
      }
    });

    const worker = await currentWorker();
    const saved = sessionStorage.getItem(storageKey);
    const returning = sessionStorage.getItem(storageKey + ':returning');
    if (returning) {
      sessionStorage.removeItem(storageKey + ':returning');
      status.textContent = '尚未能開啟頁面。請重新輸入密碼。';
    } else if (saved && await open(worker, saved)) {
      return;
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      button.disabled = true;
      status.textContent = '正在解鎖…';
      try {
        const input = new TextEncoder().encode(field.value);
        field.value = '';
        const password = await crypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
        input.fill(0);
        const salt = Uint8Array.from(atob(config.salt), char => char.charCodeAt(0));
        const bits = await crypto.subtle.deriveBits({
          name: 'PBKDF2', hash: 'SHA-256', salt, iterations: config.iterations,
        }, password, 256);
        const key = btoa(String.fromCharCode(...new Uint8Array(bits)));
        new Uint8Array(bits).fill(0);
        if (await open(worker, key)) return;
        status.textContent = '密碼不正確，請再試一次。';
      } catch {
        status.textContent = '暫時無法解鎖，請重新整理後再試。';
      }
      field.focus();
      button.disabled = false;
    });
    button.disabled = false;
  }

  initialize().catch(() => {
    status.textContent = '無法啟動解鎖功能。請確認瀏覽器允許網站儲存資料後重新整理。';
  });
})();
