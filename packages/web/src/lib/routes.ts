/** The app's screens as locations in the URL hash, so any static host can serve it. */

export const SETTINGS_SECTIONS = [
  'people',
  'groups',
  'rules',
  'connections',
  'social',
  'notifications',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type Route =
  | { name: 'passed' }
  | { name: 'other' }
  | { name: 'message'; key: string }
  | { name: 'settings'; section?: SettingsSection };

export function parseHash(hash: string): Route {
  const parts = hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter((part) => part !== '');
  const [first, second] = parts;
  switch (first) {
    case 'other':
      return { name: 'other' };
    case 'message':
      if (second !== undefined) {
        try {
          return { name: 'message', key: decodeURIComponent(second) };
        } catch {
          return { name: 'passed' };
        }
      }
      return { name: 'passed' };
    case 'settings': {
      const section = SETTINGS_SECTIONS.find((known) => known === second);
      return section ? { name: 'settings', section } : { name: 'settings' };
    }
    default:
      return { name: 'passed' };
  }
}

export function hrefFor(route: Route): string {
  switch (route.name) {
    case 'passed':
      return '#/passed';
    case 'other':
      return '#/other';
    case 'message':
      return `#/message/${encodeURIComponent(route.key)}`;
    case 'settings':
      return route.section ? `#/settings/${route.section}` : '#/settings';
  }
}
