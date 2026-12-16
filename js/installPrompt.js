/** "Add to Home Screen" guide shown after the tutorial (or when it is declined). */

const PENDING_KEY = 'contentmate_install_prompt_pending';
const DISMISSED_KEY = 'contentmate_install_prompt_dismissed';

// Chrome on Android fires this when the app can be installed directly.
let deferredInstallEvent = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallEvent = event;
});
window.addEventListener('appinstalled', () => {
  deferredInstallEvent = null;
  localStorage.setItem(DISMISSED_KEY, '1');
});

export const isRunningAsInstalledApp = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

const detectPlatform = () => {
  const ua = navigator.userAgent || '';
  // iPadOS 13+ reports itself as a Mac, so check for touch support too.
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
};

/** Remember to show the guide on the next page load (the tutorial reloads the page when it ends). */
export function queueInstallPrompt() {
  if (isRunningAsInstalledApp() || localStorage.getItem(DISMISSED_KEY)) return;
  localStorage.setItem(PENDING_KEY, '1');
}

/** Shows the guide if one was queued before the last reload. */
export function showQueuedInstallPrompt() {
  if (!localStorage.getItem(PENDING_KEY)) return;
  localStorage.removeItem(PENDING_KEY);
  setTimeout(() => showInstallPrompt(), 600);
}

const ANDROID_STEPS = `
  <ol class="install-steps">
    <li>Open Content Mate in <strong>Chrome</strong>.</li>
    <li>Tap the <strong>⋮ menu</strong> in the top-right corner.</li>
    <li>Tap <strong>Add to Home screen</strong> (or <strong>Install app</strong>).</li>
    <li>Tap <strong>Add</strong> / <strong>Install</strong> to confirm.</li>
  </ol>`;

const IOS_STEPS = `
  <ol class="install-steps">
    <li>Open Content Mate in <strong>Safari</strong>.</li>
    <li>Tap the <strong>Share</strong> button <span class="install-share-icon" aria-hidden="true">⍐</span> (square with an arrow, at the bottom of the screen).</li>
    <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
    <li>Tap <strong>Add</strong> in the top-right corner.</li>
  </ol>
  <p class="install-note">Using Chrome on iPhone? Tap the Share icon in the address bar, then <strong>Add to Home Screen</strong>.</p>`;

/**
 * @param {{ force?: boolean }} options  force: show even if dismissed before
 *   (used by the Settings button).
 */
export function showInstallPrompt({ force = false } = {}) {
  if (!force && (isRunningAsInstalledApp() || localStorage.getItem(DISMISSED_KEY))) return;
  document.querySelector('.install-prompt-overlay')?.remove();

  const platform = detectPlatform();
  const sections = [
    { id: 'android', label: 'Android', icon: '🤖', steps: ANDROID_STEPS },
    { id: 'ios', label: 'iPhone & iPad', icon: '🍎', steps: IOS_STEPS }
  ];
  // Put the reader's own device first and open it; the other stays collapsed.
  if (platform === 'ios') sections.reverse();
  const openId = platform === 'desktop' ? null : platform;

  const overlay = document.createElement('div');
  overlay.className = 'tutorial-prompt-overlay install-prompt-overlay';
  overlay.innerHTML = `
    <div class="tutorial-prompt-card install-prompt-card" role="dialog" aria-modal="true" aria-labelledby="install-prompt-title">
      <button class="install-prompt-close" type="button" aria-label="Close" data-install-close>✕</button>
      <div class="install-prompt-icon"><img src="favicon.svg" alt=""></div>
      <h3 id="install-prompt-title">Add Content Mate to your home screen</h3>
      <p>Open it in one tap, full screen like an app, so you can catch an idea between patients before it slips away.</p>
      ${deferredInstallEvent ? '<button class="btn btn-primary install-now-btn" type="button" data-install-now>Install now</button>' : ''}
      ${platform === 'desktop' ? '<p class="install-note install-desktop-note">On a computer? Look for the install icon at the right end of the address bar. Then open this page on your phone and follow the steps below.</p>' : ''}
      <div class="install-sections">
        ${sections.map((section) => `
          <details class="install-section" ${section.id === openId ? 'open' : ''}>
            <summary>${section.icon ? `<span aria-hidden="true">${section.icon}</span>` : ''}<strong>${section.label}</strong>${section.id === platform ? '<span class="install-your-device">Your device</span>' : ''}</summary>
            ${section.steps}
          </details>`).join('')}
      </div>
      <div class="tutorial-prompt-actions">
        <button class="btn btn-ghost" type="button" data-install-close>Not now</button>
        <button class="btn btn-primary" type="button" data-install-done>I've added it</button>
      </div>
      <p class="tutorial-prompt-hint">You can find these steps anytime in Settings.</p>
    </div>`;
  document.body.appendChild(overlay);

  const close = () => {
    // Crossing it out counts as an answer: do not show it automatically again.
    localStorage.setItem(DISMISSED_KEY, '1');
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  overlay.querySelectorAll('[data-install-close], [data-install-done]').forEach((button) => button.addEventListener('click', close));
  overlay.querySelector('[data-install-now]')?.addEventListener('click', async () => {
    const event = deferredInstallEvent;
    if (!event) return;
    deferredInstallEvent = null;
    event.prompt();
    await event.userChoice.catch(() => null);
    close();
  });
}
