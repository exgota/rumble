/**
 * Automated browsers must never take the real mouse: on macOS even headless Chromium captures the
 * system pointer. `?nolock=1` turns capture off by hand. A person at the desktop is unaffected.
 */
export const pointerCaptureDisabled = () => navigator.webdriver || new URLSearchParams(location.search).get('nolock') === '1';
