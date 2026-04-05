import { useEffect, useReducer, useRef, useState } from "react";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioRecorder,
} from "expo-audio";
import type { AppState } from "../types";
import {
  AUDIO_SESSION_SWITCH_DELAY_MS,
  MAX_RETRY_COUNT,
  PLAYBACK_RATE,
  PLAYBACK_START_DELAY_MS,
  RETRY_DELAY_MS,
  SILENCE_DURATION_MS,
  SILENCE_THRESHOLD_DB,
  VAD_INTERVAL_MS,
  VOICE_HEAD_BUFFER_MS,
  VOICE_TAIL_BUFFER_MS,
} from "../constants";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const log = (...args: unknown[]): void => {
  if (__DEV__) console.log(...args);
};

// ─────────────────────────────────────────────────────────────────────────────
// State machine
//
// The audio pipeline is a strict linear cycle:
//   dormant → idle → recording → stopping → playing → idle → …
//
// Each phase is owned by a dedicated useEffect. Transitions are pure reducer
// actions — no async code in the reducer, no mutual function calls between
// effects, no stale closures. `dispatch` from useReducer is permanently stable,
// so every interval/timeout callback that closes over it is always current.
// ─────────────────────────────────────────────────────────────────────────────

type Phase =
  | "dormant" // awaiting microphone permission
  | "idle" // ready to start a new recording
  | "recording" // microphone active, VAD interval running
  | "stopping" // stopping the recorder, computing playback params
  | "playing" // audio playing back
  | "failed"; // max retries exhausted — requires user action

interface EngineState {
  phase: Phase;
  retryCount: number;
  // Captured on RECORDING_STARTED; read by the stopping effect.
  recordingStartedAt: number;
  // Populated on PLAYBACK_READY; consumed by the playing effect.
  playbackUri: string | null;
  seekSec: number;
  stopAfterMs: number;
}

type EngineAction =
  | { type: "PERMISSION_GRANTED" }
  | { type: "RECORDING_STARTED"; at: number }
  | { type: "TRIGGER_STOP" }
  | {
      type: "PLAYBACK_READY";
      uri: string;
      seekSec: number;
      stopAfterMs: number;
    }
  | { type: "PLAYBACK_DONE" }
  | { type: "RECORD_ERROR" }
  | { type: "PLAYBACK_ERROR" };

const INITIAL_STATE: EngineState = {
  phase: "dormant",
  retryCount: 0,
  recordingStartedAt: 0,
  playbackUri: null,
  seekSec: 0,
  stopAfterMs: 0,
};

function engineReducer(state: EngineState, action: EngineAction): EngineState {
  switch (action.type) {
    case "PERMISSION_GRANTED":
      if (state.phase !== "dormant") return state;
      return { ...state, phase: "idle" };

    case "RECORDING_STARTED":
      return {
        ...state,
        phase: "recording",
        retryCount: 0,
        recordingStartedAt: action.at,
      };

    case "TRIGGER_STOP":
      // Guard prevents a late VAD tick from re-triggering after phase changed.
      if (state.phase !== "recording") return state;
      return { ...state, phase: "stopping" };

    case "PLAYBACK_READY":
      return {
        ...state,
        phase: "playing",
        playbackUri: action.uri,
        seekSec: action.seekSec,
        stopAfterMs: action.stopAfterMs,
      };

    case "PLAYBACK_DONE":
      return { ...state, phase: "idle", playbackUri: null };

    case "RECORD_ERROR":
      if (state.retryCount >= MAX_RETRY_COUNT) {
        log(`Giving up after ${MAX_RETRY_COUNT} retries`);
        return { ...state, phase: "failed", retryCount: 0 };
      }
      // Back to idle: the idle effect fires again after RETRY_DELAY_MS.
      return { ...state, phase: "idle", retryCount: state.retryCount + 1 };

    case "PLAYBACK_ERROR":
      return { ...state, phase: "idle", playbackUri: null };

    default:
      return state;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Hook
// ─────────────────────────────────────────────────────────────────────────────

export function useVoiceRepeater(shouldRequestPermission: boolean = false) {
  const [engineState, dispatch] = useReducer(engineReducer, INITIAL_STATE);
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);

  // Tracks whether voice is currently active within a recording session.
  // Separate from the reducer because it changes at VAD frequency but has no
  // bearing on phase transitions — keeping it out avoids churn in the reducer.
  const [voiceActive, setVoiceActive] = useState(false);

  // expo-audio hooks return stable object references backed by native modules.
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const player = useAudioPlayer();

  // High-frequency timing data updated by the VAD interval every VAD_INTERVAL_MS.
  // Stored as refs (not state) because they don't drive renders — we only read
  // them at the single moment TRIGGER_STOP fires.
  const voiceStartAtRef = useRef(0);
  const lastVoiceAtRef = useRef(0);
  const voiceDetectedRef = useRef(false);

  const vadIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const permissionRequestedRef = useRef(false);

  const { phase, recordingStartedAt, playbackUri, seekSec, stopAfterMs } =
    engineState;

  // ── Public AppState (derived) ─────────────────────────────────────

  const appState: AppState =
    phase === "playing"
      ? "playing"
      : phase === "recording" && voiceActive
        ? "listening"
        : "idle";

  // ── Permissions ───────────────────────────────────────────────────

  useEffect(() => {
    if (!shouldRequestPermission || permissionRequestedRef.current) return;
    permissionRequestedRef.current = true;

    (async () => {
      const { granted } = await requestRecordingPermissionsAsync();
      setHasPermission(granted);
      if (granted) {
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          interruptionMode: "doNotMix",
        });
        dispatch({ type: "PERMISSION_GRANTED" });
      }
    })();
  }, [shouldRequestPermission]);

  // ── Phase: idle → start recording ────────────────────────────────
  //
  // Fires every time phase becomes "idle" (initial start, after playback,
  // or after a retry delay). On error, schedules RECORD_ERROR after
  // RETRY_DELAY_MS — the reducer either retries (→ idle) or gives up (→ failed).
  // The `cancelled` flag prevents stale dispatches if the effect re-runs before
  // the async operation completes.

  useEffect(() => {
    if (phase !== "idle") return;
    let cancelled = false;

    (async () => {
      try {
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          interruptionMode: "doNotMix",
        });

        // iOS requires time to fully switch audio session playback → recording.
        await delay(AUDIO_SESSION_SWITCH_DELAY_MS);
        if (cancelled) return;

        await recorder.prepareToRecordAsync({
          ...RecordingPresets.HIGH_QUALITY,
          isMeteringEnabled: true,
        });
        recorder.record();
        if (cancelled) return;

        log("Recording started");
        dispatch({ type: "RECORDING_STARTED", at: Date.now() });
      } catch (e) {
        log("startRecording error:", e);
        if (cancelled) return;
        retryTimerRef.current = setTimeout(
          () => dispatch({ type: "RECORD_ERROR" }),
          RETRY_DELAY_MS,
        );
      }
    })();

    return () => {
      cancelled = true;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
    // recorder is a stable native ref — in deps to satisfy the linter.
  }, [phase, recorder]);

  // ── Phase: recording → VAD ────────────────────────────────────────
  //
  // Runs the VAD interval for the duration of the recording phase.
  // On silence after voice activity, dispatches TRIGGER_STOP. The reducer
  // guards this action to only transition from "recording", so any late-
  // firing tick after the phase changes is safely discarded.

  useEffect(() => {
    if (phase !== "recording") return;

    voiceDetectedRef.current = false;
    voiceStartAtRef.current = 0;
    lastVoiceAtRef.current = 0;
    setVoiceActive(false);

    vadIntervalRef.current = setInterval(() => {
      const { metering = -160 } = recorder.getStatus();
      const now = Date.now();

      if (metering > SILENCE_THRESHOLD_DB) {
        lastVoiceAtRef.current = now;
        if (!voiceDetectedRef.current) {
          voiceDetectedRef.current = true;
          voiceStartAtRef.current = now;
          log("Voice detected, metering:", metering.toFixed(1));
          setVoiceActive(true);
        }
      } else if (
        voiceDetectedRef.current &&
        now - lastVoiceAtRef.current > SILENCE_DURATION_MS
      ) {
        log("Silence detected -> stop & play");
        dispatch({ type: "TRIGGER_STOP" });
      }
    }, VAD_INTERVAL_MS);

    return () => {
      if (vadIntervalRef.current) {
        clearInterval(vadIntervalRef.current);
        vadIntervalRef.current = null;
      }
    };
  }, [phase, recorder]);

  // ── Phase: stopping → stop recorder, compute playback params ─────

  useEffect(() => {
    if (phase !== "stopping") return;
    let cancelled = false;

    (async () => {
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) throw new Error("No recording URI");

        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
        });

        const computedSeekSec = Math.max(
          0,
          (voiceStartAtRef.current -
            recordingStartedAt -
            VOICE_HEAD_BUFFER_MS) /
            1000,
        );
        const voiceDurationMs =
          lastVoiceAtRef.current -
          voiceStartAtRef.current +
          SILENCE_DURATION_MS +
          VOICE_TAIL_BUFFER_MS;
        const computedStopAfterMs =
          voiceDurationMs / PLAYBACK_RATE - PLAYBACK_START_DELAY_MS;

        log(
          `Playing: seek=${computedSeekSec.toFixed(2)}s duration=${(voiceDurationMs / 1000).toFixed(2)}s`,
        );

        if (!cancelled) {
          dispatch({
            type: "PLAYBACK_READY",
            uri,
            seekSec: computedSeekSec,
            stopAfterMs: computedStopAfterMs,
          });
        }
      } catch (e) {
        log("stopRecorder error:", e);
        if (!cancelled) dispatch({ type: "PLAYBACK_ERROR" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [phase, recorder, recordingStartedAt]);

  // ── Phase: playing → play audio, single timer path back to idle ──
  //
  // Only the stop timer dispatches PLAYBACK_DONE — there is no didJustFinish
  // fallback. Two async paths converging on the same transition require fragile
  // flag synchronisation and break silently during refactors. The timer window
  // covers the actual audio duration with enough margin; if the clip finishes
  // early the brief silence is harmless.

  useEffect(() => {
    if (phase !== "playing" || !playbackUri) return;
    let cancelled = false;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;

    (async () => {
      try {
        player.replace({ uri: playbackUri });
        await player.seekTo(seekSec);
        player.setPlaybackRate(PLAYBACK_RATE, "low");
        await delay(PLAYBACK_START_DELAY_MS);
        if (cancelled) return;

        player.play();
        stopTimer = setTimeout(() => {
          log("Stop timer fired -> back to idle");
          player.pause();
          dispatch({ type: "PLAYBACK_DONE" });
        }, stopAfterMs);
      } catch (e) {
        log("playback error:", e);
        if (!cancelled) dispatch({ type: "PLAYBACK_ERROR" });
      }
    })();

    return () => {
      cancelled = true;
      if (stopTimer) clearTimeout(stopTimer);
    };
  }, [phase, playbackUri, seekSec, stopAfterMs, player]);

  // ── Cleanup on unmount ────────────────────────────────────────────

  useEffect(() => {
    return () => {
      if (vadIntervalRef.current) clearInterval(vadIntervalRef.current);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      player.pause();
      recorder.stop().catch(() => {});
    };
  }, []);

  return { appState, hasPermission };
}
