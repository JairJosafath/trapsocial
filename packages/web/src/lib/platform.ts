/** What the app needs to know about the browser it runs in. */

/** Opened from the home screen rather than in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia('(display-mode: standalone)').matches;
}

export function isIos(userAgent: string = navigator.userAgent): boolean {
  // iPadOS says it is a Mac; a Mac has no touch screen.
  return (
    /iPhone|iPad|iPod/.test(userAgent) ||
    (userAgent.includes('Macintosh') &&
      typeof navigator !== 'undefined' &&
      navigator.maxTouchPoints > 1)
  );
}

/** Shows `count` on the home-screen icon; nothing happens where badges do not exist. */
export function setBadge(count: number): void {
  if (typeof navigator === 'undefined' || !('setAppBadge' in navigator)) return;
  void (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(
    () => undefined,
  );
}
