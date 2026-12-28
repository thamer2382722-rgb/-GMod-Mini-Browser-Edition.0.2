let screenfull;

try {
  const module = await import('https://cdn.jsdelivr.net/npm/screenfull@6.0.2/+esm');
  screenfull = module.default;
} catch (error) {
  console.warn('[Fullscreen] Screenfull.js CDN unavailable; using native Fullscreen API.', error);
  screenfull = {
    get isEnabled() {
      return Boolean(document.documentElement.requestFullscreen);
    },
    get isFullscreen() {
      return Boolean(document.fullscreenElement);
    },
    request(element) {
      return element.requestFullscreen();
    },
    exit() {
      return document.exitFullscreen();
    },
    on(eventName, callback) {
      if (eventName === 'change') document.addEventListener('fullscreenchange', callback);
    }
  };
}

const button = document.getElementById('fullscreen-toggle');
const target = document.documentElement;

function setLabel() {
  if (!button) return;
  const active = Boolean(screenfull.isEnabled && screenfull.isFullscreen);
  button.textContent = active ? 'EXIT FULL' : 'FULLSCREEN';
  button.setAttribute('aria-label', active ? 'Exit fullscreen mode' : 'Enter fullscreen mode');
  button.setAttribute('aria-pressed', String(active));
}

async function enterFullscreen() {
  if (!screenfull.isEnabled) {
    window.dispatchEvent(new CustomEvent('gmod-notice', {
      detail: { message: 'Fullscreen is not supported by this browser. Try opening the game in Chrome.' }
    }));
    return false;
  }
  try {
    await screenfull.request(target);
    setLabel();
    return true;
  } catch (error) {
    console.warn('[Fullscreen] Browser declined fullscreen request:', error);
    window.dispatchEvent(new CustomEvent('gmod-notice', {
      detail: { message: 'Your browser did not allow fullscreen. Tap the fullscreen button again or check browser settings.' }
    }));
    return false;
  }
}

async function exitFullscreen() {
  try {
    if (screenfull.isFullscreen) await screenfull.exit();
  } catch (error) {
    console.warn('[Fullscreen] Could not exit fullscreen:', error);
  }
  setLabel();
}

if (button) {
  button.addEventListener('click', () => {
    if (screenfull.isFullscreen) exitFullscreen();
    else enterFullscreen();
  });
}

screenfull.on('change', setLabel);
setLabel();

// Call this directly inside the trusted click handler that opens an in-game website.
window.gmodRequestFullscreen = enterFullscreen;
window.gmodExitFullscreen = exitFullscreen;
