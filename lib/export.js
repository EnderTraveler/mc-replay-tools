/**
 * Flashback video-export planning (plugin side of the MP4 pipeline).
 *
 * Flashback's MP4 encoding is performed in-game by its own renderer/FFmpeg
 * integration; this module prepares and validates the export handoff:
 *   - reads the replay's editor state and selects a scene
 *   - resolves the export tick range (scene exportStartTicks/exportEndTicks or
 *     explicit fromTick/toTick)
 *   - reads Flashback's own export configuration (resolution/fps/codec/path)
 *   - estimates duration/frames and derives a suggested output path
 *
 * It never claims to render a video. The caller (agent/panel) is responsible
 * for telling the user to open the replay in Flashback's editor and run its
 * Export action, or for scripts/export-mp4.mjs (FlashbackMCP bridge) to render
 * the prepared scene.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { readEditorState } from './editor-state.js';

/** Config path for a `<gameDir>/flashback/editor_states/<uuid>.json` file. */
export function flashbackConfigPathFor(editorStatePath) {
  const flashbackDir = dirname(dirname(editorStatePath));
  const gameDir = dirname(flashbackDir);
  return join(gameDir, 'config', 'flashback', 'flashback.json');
}

function finitePositive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? Number(value) : fallback;
}

/** Read the effective export settings from Flashback's config file. */
export function readExportConfig(editorStatePath, options = {}) {
  const configPath = options.configPath ?? flashbackConfigPathFor(editorStatePath);
  let raw = null;
  let exists = false;
  let error = null;
  if (existsSync(configPath)) {
    try {
      raw = JSON.parse(readFileSync(configPath, 'utf8'));
      exists = true;
    } catch (readError) {
      error = readError.message;
    }
  }
  const internal = raw?.internalExport ?? {};
  const exporting = raw?.exporting ?? {};
  const resolution = Array.isArray(internal.resolution)
    && internal.resolution.length >= 2
    && Number.isFinite(Number(internal.resolution[0]))
    && Number.isFinite(Number(internal.resolution[1]))
    ? [Math.floor(Number(internal.resolution[0])), Math.floor(Number(internal.resolution[1]))]
    : [1920, 1080];
  const framerateRaw = Array.isArray(internal.framerate) ? internal.framerate[0] : internal.framerate;

  return {
    configPath,
    exists,
    error,
    resolution,
    framerate: finitePositive(Number(framerateRaw), 60),
    container: typeof internal.container === 'string' ? internal.container : 'MP4',
    videoCodec: typeof internal.videoCodec === 'string' ? internal.videoCodec : 'H264',
    audioCodec: typeof internal.audioCodec === 'string' ? internal.audioCodec : 'MP3',
    recordAudio: internal.recordAudio !== false,
    noGui: internal.noGui !== false,
    ssaa: internal.ssaa === true,
    transparentBackground: internal.transparentBackground === true,
    defaultExportPath: typeof internal.defaultExportPath === 'string' && internal.defaultExportPath.trim()
      ? internal.defaultExportPath.trim()
      : null,
    defaultExportFilename: typeof exporting.defaultExportFilename === 'string'
      ? exporting.defaultExportFilename
      : '%date%T%time%',
    exportRenderDummyFrames: Number.isFinite(Number(exporting.exportRenderDummyFrames))
      ? Number(exporting.exportRenderDummyFrames)
      : 0,
    useSystemFFmpeg: exporting.useSystemFFmpeg === true,
    forcedSettings: raw?.forceDefaultExportSettings ?? null,
  };
}

function extensionForContainer(container) {
  const c = String(container).toUpperCase();
  if (c === 'MP4') return '.mp4';
  if (c === 'WEBM') return '.webm';
  if (c === 'MKV') return '.mkv';
  if (c === 'MOV') return '.mov';
  return '.mp4';
}

/**
 * Build a video export plan for one editor-state scene without changing files.
 *
 * @param {string} editorStatePath
 * @param {{scene?:number,fromTick?:number,toTick?:number,output?:string,configPath?:string}} [options]
 */
export function planVideoExport(editorStatePath, options = {}) {
  const state = readEditorState(editorStatePath);
  const sceneIndex = options.scene ?? state.sceneIndex ?? 0;
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= state.scenes.length) {
    throw new Error(`scene index ${sceneIndex} out of range`);
  }
  const scene = state.scenes[sceneIndex];

  let fromTick;
  let toTick;
  if (options.fromTick !== undefined || options.toTick !== undefined) {
    fromTick = options.fromTick;
    toTick = options.toTick;
  } else {
    fromTick = scene.exportStartTicks;
    toTick = scene.exportEndTicks;
  }
  if (!Number.isInteger(fromTick) || !Number.isInteger(toTick) || fromTick < 0 || toTick <= fromTick) {
    throw new Error(
      `scene ${sceneIndex} export range is not set (exportStartTicks=${scene.exportStartTicks ?? '?'}, `
      + `exportEndTicks=${scene.exportEndTicks ?? '?'}); pass fromTick/toTick or set In/Out in the Flashback editor`,
    );
  }

  const config = readExportConfig(editorStatePath, options);
  const ticks = toTick - fromTick;
  const durationSeconds = ticks / 20;
  const estimatedFrames = Math.max(1, Math.round(durationSeconds * config.framerate));
  const cameraTracks = (scene.keyframeTracks ?? []).filter((track) => track.keyframeType === 'CAMERA');
  let cameraKeyframes = 0;
  let cameraKeyframesInRange = 0;
  for (const track of cameraTracks) {
    for (const tick of Object.keys(track.keyframesByTick ?? {})) {
      cameraKeyframes += 1;
      const value = Number(tick);
      if (value >= fromTick && value <= toTick) cameraKeyframesInRange += 1;
    }
  }

  const warnings = [];
  if (config.error) warnings.push(`Flashback config could not be parsed (${config.error}); using defaults`);
  if (!config.exists) warnings.push(`Flashback config not found at ${config.configPath}; using defaults`);
  if (!cameraTracks.some((track) => track.enabled !== false)) {
    warnings.push('no enabled CAMERA keyframe track in this scene; Flashback may export the player POV instead of your camera path');
  }
  if (cameraTracks.length > 0 && cameraKeyframes === 0) {
    warnings.push('CAMERA track has no keyframes');
  }

  const container = String(config.container).toUpperCase();
  const extension = extensionForContainer(container);
  const outputDir = config.defaultExportPath ?? dirname(editorStatePath);
  const stem = basename(editorStatePath).replace(/\.json$/i, '');
  const suggestedOutput = options.output
    ? resolve(options.output)
    : join(outputDir, `${stem}-t${fromTick}-${toTick}${extension}`);

  return {
    editorStatePath,
    sceneIndex,
    sceneName: scene.name ?? null,
    fromTick,
    toTick,
    ticks,
    durationSeconds,
    estimatedFrames,
    framerate: config.framerate,
    resolution: config.resolution,
    container,
    videoCodec: config.videoCodec,
    audioCodec: config.audioCodec,
    recordAudio: config.recordAudio,
    noGui: config.noGui,
    ssaa: config.ssaa,
    transparentBackground: config.transparentBackground,
    useSystemFFmpeg: config.useSystemFFmpeg,
    cameraTracks: cameraTracks.length,
    cameraKeyframes,
    cameraKeyframesInRange,
    suggestedOutput,
    configPath: config.configPath,
    configFound: config.exists,
    warnings,
    renderer: 'Flashback in-game export (not invoked by this tool)',
    rangeIsPersisted: scene.exportStartTicks === fromTick && scene.exportEndTicks === toTick,
  };
}
