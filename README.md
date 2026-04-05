# Repeater

A "Talking Tom"-style voice repeater app built with Expo. Records your voice, detects speech via VAD, and plays it back at 1.5× speed with a Rive-animated character reacting in real time.

## Architecture decisions

**`useReducer` as a state machine** — the audio pipeline follows a strict linear cycle (`dormant → idle → recording → stopping → playing → idle`). Each phase is owned by a dedicated `useEffect`; transitions are pure reducer actions. This eliminates mutual function calls between `stopAndPlay` and `startNewCycle`, which in the original code required ref-wrappers to avoid stale closures. Since `dispatch` from `useReducer` is permanently stable, every timer and interval callback that closes over it is always current — no `useRef` indirection needed.

**Single completion path for playback** — only the stop timer dispatches `PLAYBACK_DONE`. The reducer guards `TRIGGER_STOP` to only act in the `"recording"` phase, so late-firing VAD ticks after a phase change are safely discarded.

**Bounded retry with `failed` phase** — on a recording error the reducer increments `retryCount` and returns to `idle`, which re-triggers the recording effect after `RETRY_DELAY_MS`. Once `MAX_RETRY_COUNT` is reached the machine transitions to `"failed"` and stops, preventing an infinite retry loop if the audio session is locked by another app.

**`VoiceRepeaterEngine` drives the `Character` via a single `AppState`** — `"idle" | "listening" | "playing"` is derived from reducer phase + a lightweight `voiceActive` flag that changes at VAD frequency without touching the reducer, keeping state updates proportional to their scope.
