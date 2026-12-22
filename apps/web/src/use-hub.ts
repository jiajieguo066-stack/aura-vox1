import { useSyncExternalStore } from 'react';
import type { HubState } from '@aura/core';
import type { AuraClient } from './client.ts';

export const useHub = (client: AuraClient): HubState | null =>
  useSyncExternalStore((fn) => client.subscribe(fn), () => client.state());
