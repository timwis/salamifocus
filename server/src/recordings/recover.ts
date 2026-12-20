import { OperationName } from '@salamifocus/domain';
import type { Application } from '../application/index.ts';
import type { Actor } from '../application/types.ts';
import type { RecordingStore } from './store.ts';

/**
 * Records each recording stored whole that the database has no record of, as after a restore from before it
 * arrived. A recording is only stored whole once its digest has been checked, and the phone may no longer have
 * its own copy to upload again. Returns how many it recorded.
 */
export async function recordStoredRecordings(application: Application, store: RecordingStore, owner: Actor): Promise<number> {
  let recorded = 0;
  for (const capture of await application.unrecordedVoiceCaptures(await store.stored())) {
    const whole = await store.describe(capture.id, capture.recordingType!);
    if (!whole) continue;
    const result = await application.execute({
      opId: `receive_recording:${capture.id}`,
      name: OperationName.receiveRecording,
      args: { captureId: capture.id, ...whole },
      actor: owner,
    });
    if (result.outcome === 'applied') recorded++;
  }
  return recorded;
}
