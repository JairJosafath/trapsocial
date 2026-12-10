import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { App as AppState } from './lib/app.svelte.js';
import { createMockBackend, type MockPreset } from './lib/mock/backend.js';
import { setBadge } from './lib/platform.js';
import { browserPushDriver, demoPushDriver } from './lib/push.js';
import type { WorkerMessage } from './lib/sw-logic.js';

const target = document.getElementById('app');
if (!target) {
  throw new Error('index.html has no #app element');
}

// Without a backend to talk to, the app runs against the mock: development,
// the end-to-end tests, and a look around before anything is deployed.
const baseUrl = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/+$/, '');
const demo = baseUrl === '';

function showThroughWorker(message: WorkerMessage): void {
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.ready.then((registration) => {
    registration.active?.postMessage(message);
  });
}

function makeApp(): AppState {
  const store = window.localStorage;
  if (!demo) {
    return new AppState({
      baseUrl,
      fetch: (url, init) => fetch(url, init),
      store,
      push: browserPushDriver(),
      demo,
      onBadge: setBadge,
    });
  }
  const mock = createMockBackend({
    preset: (store.getItem('socialtrap.demo.preset') ?? 'fresh') as MockPreset,
    storage: {
      load: () => store.getItem('socialtrap.demo.state'),
      save: (json) => {
        store.setItem('socialtrap.demo.state', json);
      },
    },
  });
  mock.onPush((payload) => {
    showThroughWorker({ type: 'demo-push', payload });
  });
  return new AppState({
    baseUrl: '/mock-api',
    fetch: mock.fetch,
    store,
    push: demoPushDriver(store),
    demo,
    onBadge: setBadge,
  });
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('./sw.js');
  // A tapped notification asks the open app to go to its message.
  navigator.serviceWorker.addEventListener('message', (event) => {
    const message = event.data as WorkerMessage | undefined;
    if (message?.type === 'open') window.location.hash = message.hash;
  });
}

export default mount(App, { target, props: { app: makeApp() } });
