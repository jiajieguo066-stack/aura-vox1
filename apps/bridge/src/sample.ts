import { newRecording, parseTranscript, SAMPLE_MEETINGS, type Hub, type Store } from '@aura/core';

/** Fills an empty library so the app has something to show. */
export async function seedSample(hub: Hub, store: Store): Promise<void> {
  if (store.list().length) return;
  for (const [i, m] of SAMPLE_MEETINGS.entries()) {
    const r = newRecording(`sample-${i + 1}`, Date.now() - m.hoursAgo * 3_600_000, 'sample');
    store.put(r);
    await hub.attachTranscript(r.id, parseTranscript(m.transcript));
  }
}
