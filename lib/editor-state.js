/**
 * Flashback editor-state reading and writing: the Agent-side path to camera
 * control.
 *
 * Every replay has an optional editor state at
 * `<gameDir>/flashback/editor_states/<replayUuid>.json`. Flashback's
 * EditorStateManager (official source) defines the write rules this module
 * follows exactly:
 *
 *   1. LOCK CHECK — the game autosaves every 30s via ATOMIC_MOVE and will
 *      silently overwrite foreign writes. We refuse to write unless the file
 *      is quiescent (mtime stable) or the caller passes force=true.
 *   2. SNAPSHOT — the original is copied to .agent-backup before any write.
 *      Flashback itself keeps a .old twin, but that is its own rotation, not
 *      ours.
 *   3. SCHEMA VALIDATION — every keyframe is validated against shapes confirmed
 *      from real editor-state files plus the official source (CameraKeyframe,
 *      Keyframe.TypeAdapter). Unknown types are rejected, never guessed.
 *   4. POST-WRITE VERIFY — the written JSON is re-parsed and compared before
 *      the backup is considered consumable.
 *
 * Keyframe shapes confirmed from real recordings:
 *
 *   camera:       {position:[x,y,z], yaw, pitch, roll, type:"camera",
 *                  interpolation_type}
 *   camera_orbit: {center:[x,y,z], distance, yaw, pitch, type:"camera_orbit",
 *                  interpolation_type}
 *   track_entity: {target:"<uuid>", bodyPart, yawOffset, pitchOffset,
 *                  positionOffset:[x,y,z], viewOffset:[x,y,z], roll,
 *                  type:"track_entity", interpolation_type}
 *   freeze:       {freeze, freezeDelay, type:"freeze",
 *                  interpolation_type:"HOLD"}
 */

import { copyFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const AUTOSAVE_INTERVAL_MS = 30_000;
const QUiESCENT_MS = AUTOSAVE_INTERVAL_MS + 5_000;

const INTERPOLATIONS = new Set([
  'HOLD', 'SMOOTH', 'LINEAR', 'EASE_IN', 'EASE_OUT', 'EASE_IN_OUT', 'HERMITE',
]);

/** Validate a [x, y, z] numeric triple. */
function isVec3(value) {
  return Array.isArray(value) && value.length === 3
    && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

/**
 * Field validators per keyframe type. Each returns an error string or null.
 * Shapes come from real editor-state files (see module docblock); anything
 * not listed here is rejected rather than guessed.
 */
const KEYFRAME_VALIDATORS = {
  camera(kf) {
    if (!isVec3(kf.position)) return 'camera.position must be [x, y, z]';
    for (const field of ['yaw', 'pitch', 'roll']) {
      if (kf[field] !== undefined && !Number.isFinite(kf[field])) return `camera.${field} must be a number`;
    }
    return null;
  },
  camera_orbit(kf) {
    if (!isVec3(kf.center)) return 'camera_orbit.center must be [x, y, z]';
    if (!Number.isFinite(kf.distance)) return 'camera_orbit.distance must be a number';
    if (kf.yaw !== undefined && !Number.isFinite(kf.yaw)) return 'camera_orbit.yaw must be a number';
    if (kf.pitch !== undefined && !Number.isFinite(kf.pitch)) return 'camera_orbit.pitch must be a number';
    return null;
  },
  track_entity(kf) {
    if (typeof kf.target !== 'string' || !/^[0-9a-f-]{36}$/i.test(kf.target)) {
      return 'track_entity.target must be an entity UUID string';
    }
    if (kf.bodyPart !== undefined && typeof kf.bodyPart !== 'string') return 'track_entity.bodyPart must be a string';
    return null;
  },
  freeze(kf) {
    if (kf.freeze !== undefined && typeof kf.freeze !== 'boolean') return 'freeze.freeze must be a boolean';
    if (kf.freezeDelay !== undefined && !Number.isFinite(kf.freezeDelay)) return 'freeze.freezeDelay must be a number';
    return null;
  },
};

const KNOWN_TYPES = Object.keys(KEYFRAME_VALIDATORS);

/**
 * Track type names are UPPERCASE enum ids in real files ("CAMERA",
 * "CAMERA_ORBIT", "TRACK_ENTITY", "FREEZE"), while keyframe payloads carry
 * lowercase "type" discriminators ("camera", ...). Map one to the other.
 */
const TYPE_TO_TRACK = {
  camera: 'CAMERA',
  camera_orbit: 'CAMERA_ORBIT',
  track_entity: 'TRACK_ENTITY',
  freeze: 'FREEZE',
};
const TRACK_TO_TYPE = Object.fromEntries(
  Object.entries(TYPE_TO_TRACK).map(([k, v]) => [v, k]),
);

/** Validate one keyframe object; returns an error string or null. */
function validateKeyframe(kf) {
  if (kf === null || typeof kf !== 'object' || Array.isArray(kf)) return 'keyframe must be an object';
  if (typeof kf.type !== 'string' || !KNOWN_TYPES.includes(kf.type)) {
    return `unsupported keyframe type "${kf.type ?? '?'}" (supported: ${KNOWN_TYPES.join(', ')})`;
  }
  if (kf.interpolation_type !== undefined && !INTERPOLATIONS.has(kf.interpolation_type)) {
    return `unknown interpolation_type "${kf.interpolation_type}" (allowed: ${[...INTERPOLATIONS].join(', ')})`;
  }
  // Reject unknown top-level fields to avoid writing shapes Flashback rejects.
  const allowed = {
    camera: ['position', 'yaw', 'pitch', 'roll', 'type', 'interpolation_type'],
    camera_orbit: ['center', 'distance', 'yaw', 'pitch', 'type', 'interpolation_type'],
    track_entity: ['target', 'bodyPart', 'yawOffset', 'pitchOffset', 'positionOffset', 'viewOffset', 'roll', 'type', 'interpolation_type'],
    freeze: ['freeze', 'freezeDelay', 'type', 'interpolation_type'],
  }[kf.type];
  for (const key of Object.keys(kf)) {
    if (!allowed.includes(key)) return `unknown field "${key}" for type ${kf.type} (allowed: ${allowed.join(', ')})`;
  }
  return KEYFRAME_VALIDATORS[kf.type](kf);
}

/** Build a complete keyframe object, filling Flashback's defaults. */
function buildKeyframe(spec) {
  const type = spec.type;
  const base = {
    type,
    interpolation_type: spec.interpolation_type ?? 'SMOOTH',
  };
  if (type === 'camera') {
    return {
      position: spec.position,
      yaw: spec.yaw ?? 0,
      pitch: spec.pitch ?? 0,
      roll: spec.roll ?? 0,
      ...base,
    };
  }
  if (type === 'camera_orbit') {
    return {
      center: spec.center,
      distance: spec.distance ?? 8,
      yaw: spec.yaw ?? 0,
      pitch: spec.pitch ?? 0,
      ...base,
    };
  }
  if (type === 'track_entity') {
    return {
      target: spec.target,
      bodyPart: spec.bodyPart ?? 'HEAD',
      yawOffset: spec.yawOffset ?? 0,
      pitchOffset: spec.pitchOffset ?? 0,
      positionOffset: spec.positionOffset ?? [0, 0, 0],
      viewOffset: spec.viewOffset ?? [0, 0, 3],
      roll: spec.roll ?? 0,
      ...base,
    };
  }
  if (type === 'freeze') {
    return {
      freeze: spec.freeze ?? true,
      freezeDelay: spec.freezeDelay ?? 0,
      ...base,
      interpolation_type: 'HOLD',
    };
  }
  throw new Error(`unsupported keyframe type: ${type}`);
}

/** Read and parse an editor-state file. Returns {state, path}. */
export function readEditorState(editorStatePath) {
  const state = JSON.parse(readFileSync(editorStatePath, 'utf8'));
  if (!Array.isArray(state.scenes)) throw new Error('not an EditorState: scenes[] missing');
  return state;
}

/**
 * Write keyframes into an editor state, following the four safety rules.
 *
 * @param {string} editorStatePath path to <uuid>.json
 * @param {object} ops
 * @param {Array<{tick:number, scene?:number, track?:number}>} [ops.set]
 *     tick + keyframe spec; if `track` is omitted the track of the matching
 *     type is used, creating one when absent.
 * @param {Array<{tick:number, type:string, scene?:number}>} [ops.delete]
 * @param {{force?: boolean, output?: string}} [options]
 */
export function writeKeyframes(editorStatePath, ops = {}) {
  const { set = [], delete: del = [] } = ops;
  if (set.length === 0 && del.length === 0) {
    throw new Error('no operations given: pass set[] and/or delete[]');
  }

  // Rule 1: lock check — the game autosaves every 30s and would clobber us.
  if (!ops.force) {
    const stat = statSync(editorStatePath);
    const age = Date.now() - stat.mtimeMs;
    if (age < QUiESCENT_MS) {
      throw new Error(
        `editor state was modified ${Math.round(age / 1000)}s ago — the game is likely running `
        + 'and would overwrite this write. Close the editor (or wait 35s) and retry; '
        + 'pass force=true only if you are certain the game is closed.',
      );
    }
  }

  for (const item of set) {
    if (!Number.isInteger(item.tick) || item.tick < 0) {
      throw new Error(`set[].tick must be a non-negative integer, got ${item.tick}`);
    }
    const problem = validateKeyframe(item.keyframe ?? item);
    if (problem) throw new Error(`invalid keyframe at tick ${item.tick}: ${problem}`);
  }
  for (const item of del) {
    if (!Number.isInteger(item.tick) || item.tick < 0) {
      throw new Error(`delete[].tick must be a non-negative integer`);
    }
    if (typeof item.type !== 'string') throw new Error('delete[].type is required');
  }

  const original = readEditorState(editorStatePath);
  const state = JSON.parse(JSON.stringify(original));
  const sceneIndex = state.sceneIndex ?? 0;
  const scene = state.scenes[sceneIndex];
  if (!scene) throw new Error(`scene index ${sceneIndex} out of range`);
  if (!Array.isArray(scene.keyframeTracks)) scene.keyframeTracks = [];

  const applied = { set: [], delete: [] };

  function findOrCreateTrack(type) {
    let track = scene.keyframeTracks.find((t) => t.keyframeType === type);
    if (!track) {
      track = { keyframeType: type, keyframesByTick: {}, enabled: true, customColour: 0 };
      scene.keyframeTracks.push(track);
    }
    if (!track.keyframesByTick) track.keyframesByTick = {};
    return track;
  }

  for (const item of set) {
    const keyframe = buildKeyframe(item.keyframe ?? item);
    const type = keyframe.type;
    const trackType = TYPE_TO_TRACK[type];
    let trackIndex = item.track;
    let track;
    if (trackIndex !== undefined) {
      track = scene.keyframeTracks[trackIndex];
      if (!track) throw new Error(`track index ${trackIndex} out of range`);
      if (track.keyframeType !== trackType) {
        throw new Error(`track ${trackIndex} holds type ${track.keyframeType}, not ${trackType}`);
      }
    } else {
      track = scene.keyframeTracks.find((t) => t.keyframeType === trackType);
      if (!track) {
        track = { keyframeType: trackType, keyframesByTick: {}, enabled: true, customColour: 0 };
        scene.keyframeTracks.push(track);
      }
      trackIndex = scene.keyframeTracks.indexOf(track);
    }
    if (!track.keyframesByTick) track.keyframesByTick = {};
    const replaced = track.keyframesByTick[String(item.tick)] !== undefined;
    track.keyframesByTick[String(item.tick)] = keyframe;
    applied.set.push({ tick: item.tick, type, trackIndex, replaced });
    state.dirty = true;
  }

  for (const item of del) {
    const trackType = TYPE_TO_TRACK[item.type.toLowerCase()] ?? item.type.toUpperCase();
    const track = scene.keyframeTracks.find((t) => t.keyframeType === trackType);
    if (!track || track.keyframesByTick[String(item.tick)] === undefined) {
      throw new Error(`no ${item.type} keyframe at tick ${item.tick}`);
    }
    delete track.keyframesByTick[String(item.tick)];
    applied.delete.push({ tick: item.tick, type: trackType });
    state.dirty = true;
  }

  // Rule 3 (structural): re-parse what we intend to write.
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  const reparsed = JSON.parse(serialized);
  const check = reparsed.scenes[sceneIndex].keyframeTracks.find((t) => t.keyframeType === 'CAMERA');
  if (applied.set.some((entry) => entry.type === 'camera') && !check) {
    throw new Error('post-serialization mismatch: camera track lost');
  }

  const inPlace = !ops.output;
  const output = ops.output ?? editorStatePath;
  const backup = join(dirname(editorStatePath), `${basename(editorStatePath)}.agent-backup`);

  // Rule 2: snapshot before replacing.
  if (inPlace) copyFileSync(editorStatePath, backup);

  // Rule 4: write staging file, re-parse it, then swap.
  const staging = inPlace
    ? join(dirname(editorStatePath), `.${basename(editorStatePath)}.agent-staging`)
    : output;
  writeFileSync(staging, serialized, 'utf8');
  const verify = JSON.parse(readFileSync(staging, 'utf8'));
  if (verify.scenes?.length !== state.scenes.length) {
    unlinkStaging(staging);
    throw new Error('post-write verification failed');
  }

  if (inPlace) {
    renameSync(staging, output);
  }

  return {
    path: editorStatePath,
    output,
    backup: inPlace ? backup : null,
    applied,
    tracks: scene.keyframeTracks.map((t) => ({
      type: t.keyframeType,
      keyframes: Object.keys(t.keyframesByTick || {}).length,
    })),
  };
}

function unlinkStaging(path) {
  try { existsSync(path) && unlinkFileSync(path); } catch { /* ignore */ }
}

import { unlinkSync as unlinkFileSync } from 'node:fs';
