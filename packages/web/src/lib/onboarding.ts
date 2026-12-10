/** The eleven onboarding steps of design 5.9, and where the owner is in them. */

export const STEPS = [
  'install',
  'signIn',
  'notifications',
  'relay',
  'email',
  'social',
  'whatsapp',
  'people',
  'groups',
  'rules',
  'done',
] as const;
export type Step = (typeof STEPS)[number];

export const STEP_TITLES: Record<Step, string> = {
  install: 'Add to Home Screen',
  signIn: 'Sign in',
  notifications: 'Turn on notifications',
  relay: 'Relay',
  email: 'Email',
  social: 'LinkedIn, Facebook, Instagram',
  whatsapp: 'WhatsApp',
  people: 'People',
  groups: 'Groups',
  rules: 'Rules',
  done: 'Done',
};

/** Everything from step 5 on can be skipped and done later from Settings. */
export function isSkippable(step: Step): boolean {
  return STEPS.indexOf(step) >= 4 && step !== 'done';
}

export function stepNumber(step: Step): number {
  return STEPS.indexOf(step) + 1;
}

export function nextStep(step: Step): Step {
  return STEPS[Math.min(STEPS.indexOf(step) + 1, STEPS.length - 1)] ?? 'done';
}

export function previousStep(step: Step): Step {
  return STEPS[Math.max(STEPS.indexOf(step) - 1, 0)] ?? 'install';
}

export interface OnboardingState {
  step: Step;
  finished: boolean;
}

export interface KeyValueStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

const KEY = 'socialtrap.onboarding';

export function loadOnboarding(store: KeyValueStore): OnboardingState {
  try {
    const saved = JSON.parse(store.getItem(KEY) ?? 'null') as Partial<OnboardingState> | null;
    const step = STEPS.find((known) => known === saved?.step) ?? 'install';
    return { step, finished: saved?.finished === true };
  } catch {
    return { step: 'install', finished: false };
  }
}

export function saveOnboarding(store: KeyValueStore, state: OnboardingState): void {
  store.setItem(KEY, JSON.stringify(state));
}

/**
 * The step to show. Signing in comes first whatever was saved: without a
 * session nothing after it works. The install how-to is only for a browser
 * tab; from the home screen it is done.
 */
export function effectiveStep(
  state: OnboardingState,
  context: { signedIn: boolean; standalone: boolean },
): Step {
  let step = state.step;
  if (step === 'install' && context.standalone) step = 'signIn';
  if (!context.signedIn && STEPS.indexOf(step) > STEPS.indexOf('signIn')) step = 'signIn';
  if (context.signedIn && step === 'signIn') step = 'notifications';
  return step;
}

export const SOCIAL_PLATFORMS = ['linkedin', 'facebook', 'instagram'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

export interface SocialChoice {
  /** The owner says the platform's message emails are switched on. */
  on: boolean;
  /** The linked mail account those emails go to. */
  account: string;
}
export type SocialChecklist = Record<SocialPlatform, SocialChoice>;

const SOCIAL_KEY = 'socialtrap.social';

export function loadSocial(store: KeyValueStore): SocialChecklist {
  const empty = (): SocialChoice => ({ on: false, account: '' });
  const result: SocialChecklist = { linkedin: empty(), facebook: empty(), instagram: empty() };
  try {
    // What was saved is checked like anything else read from outside the program.
    const saved = JSON.parse(store.getItem(SOCIAL_KEY) ?? '{}') as Partial<
      Record<SocialPlatform, { on?: unknown; account?: unknown }>
    >;
    for (const platform of SOCIAL_PLATFORMS) {
      const choice = saved[platform];
      if (choice) {
        result[platform] = {
          on: choice.on === true,
          account: typeof choice.account === 'string' ? choice.account : '',
        };
      }
    }
  } catch {
    // Nothing usable was saved; start empty.
  }
  return result;
}

export function saveSocial(store: KeyValueStore, checklist: SocialChecklist): void {
  store.setItem(SOCIAL_KEY, JSON.stringify(checklist));
}
