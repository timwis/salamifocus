import { ports } from './env.ts';

const networkOf = (controlPort: number) => {
  const control = (path: string) => fetch(`http://127.0.0.1:${controlPort}${path}`, { method: 'POST' }).then((r) => r.json());
  return { offline: () => control('/offline'), online: () => control('/online') };
};

/** Cuts the web client off from the app server, or reconnects it. */
export const network = networkOf(ports.webSwitchControl);

/** The same for the second web client (see `openOtherDesktop`). */
export const otherNetwork = networkOf(ports.otherWebSwitchControl);
