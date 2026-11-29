---
status: proposed
date: 2026-11-29
status_note: "Proposed (ticket 20)"
---

# Voice recordings are AAC in ADTS frames, and enter the Inbox while still being spoken

A voice capture has to survive the app being killed part way through. The phone records AAC in ADTS frames (`.aac`, `audio/aac`) instead of the usual MP4 (`.m4a`), because an MP4 file can only be played once it has been closed properly, while ADTS is a run of self-contained frames and whatever reached the file plays. For the same reason the capture's task is created as soon as there is audio on disk, not when recording stops; its title is the time it was made.

## Consequences

- An ADTS file does not state its duration, so players estimate it and seeking can be approximate.
- Not every service accepts raw AAC. Transcription (ticket 22) may have to wrap the frames in an MP4 container before sending them, which needs no re-encoding.
- A capture's row can reach the server while its recording is still being made, so uploading the audio (ticket 21) has to wait for the recording to finish.
