/**
 * Minimal client for the FlashbackMCP companion mod's authenticated local
 * bridge (the same HTTP endpoint the FlashbackMCP stdio server calls).
 *
 * The mod writes `~/.flashback-mcp/bridge.json` when its in-game MCP server is
 * enabled: `{ port, token }`. Everything stays on 127.0.0.1 and the discovery
 * file/token are never logged by this module.
 *
 * This module only talks to the bridge; it does not launch Minecraft. The game
 * must be running with Flashback + FlashbackMCP and its MCP server enabled.
 */

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_BRIDGE_FILE = process.env.FLASHBACK_MCP_BRIDGE_FILE
  || join(homedir(), '.flashback-mcp', 'bridge.json');

export class FlashbackBridgeError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'FlashbackBridgeError';
  }
}

/** Read and validate the local bridge discovery file. */
export function readBridgeInfo(bridgeFile = DEFAULT_BRIDGE_FILE) {
  let raw;
  try {
    raw = readFileSync(bridgeFile, 'utf8');
  } catch {
    throw new FlashbackBridgeError(
      'Flashback MCP bridge is not available (bridge.json not found). '
      + 'Start Minecraft with Flashback + FlashbackMCP and enable the MCP server in its menu.',
    );
  }
  let info;
  try {
    info = JSON.parse(raw);
  } catch {
    throw new FlashbackBridgeError('Flashback MCP bridge.json is not valid JSON.');
  }
  if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535
    || typeof info.token !== 'string' || info.token.length < 32) {
    throw new FlashbackBridgeError('Flashback MCP bridge.json is malformed.');
  }
  return { host: '127.0.0.1', port: info.port, token: info.token, file: bridgeFile };
}

/**
 * Call one FlashbackMCP bridge tool, e.g. `status`, `open_replay`,
 * `get_timeline`, `export_video`.
 *
 * @param {string} tool tool name without the `flashback_` prefix
 * @param {object} [args]
 * @param {{timeoutMs?: number, bridgeFile?: string}} [options]
 */
export async function callFlashback(tool, args = {}, options = {}) {
  const bridge = readBridgeInfo(options.bridgeFile);
  const timeoutMs = options.timeoutMs ?? 60_000;
  const payload = Buffer.from(JSON.stringify({ tool, args }), 'utf8');

  const body = await new Promise((resolve, reject) => {
    const request = http.request({
      host: bridge.host,
      port: bridge.port,
      path: '/call',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        Authorization: `Bearer ${bridge.token}`,
      },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: response.statusCode, json: JSON.parse(text) });
        } catch {
          reject(new FlashbackBridgeError(`Bridge returned an unreadable response (HTTP ${response.statusCode}).`));
        }
      });
    });
    request.setTimeout(timeoutMs, () => {
      request.destroy(new FlashbackBridgeError(`Bridge did not answer within ${Math.round(timeoutMs / 1000)}s.`));
    });
    request.on('error', (error) => {
      if (error instanceof FlashbackBridgeError) reject(error);
      else if (error.code === 'ECONNREFUSED' || error.code === 'ECONNRESET') {
        reject(new FlashbackBridgeError(
          'Flashback bridge is not reachable (Minecraft may have closed or the MCP server was disabled).',
        ));
      } else reject(new FlashbackBridgeError(`Cannot reach Flashback bridge: ${error.message}`, { cause: error }));
    });
    request.end(payload);
  });

  if (body.status === 401) {
    throw new FlashbackBridgeError('Bridge rejected the token (Minecraft may have restarted). Retry the command.');
  }
  if (!body.json || body.json.ok !== true) {
    throw new FlashbackBridgeError(body.json?.error || `Bridge call "${tool}" failed (HTTP ${body.status}).`);
  }
  return body.json.result;
}

/** Convenience wrapper around the bridge `status` tool. */
export function flashbackStatus(options = {}) {
  return callFlashback('status', {}, options);
}

/**
 * Wait until an in-progress export finishes. Polls `status` and resolves with
 * the final status object (which includes `last_export`).
 */
export async function waitForExport(options = {}) {
  const timeoutMs = options.timeoutMs ?? 30 * 60_000;
  const pollMs = options.pollMs ?? 1000;
  const started = Date.now();
  let lastSignature = '';
  for (;;) {
    let status;
    try {
      status = await flashbackStatus({ timeoutMs: 10_000 });
    } catch (error) {
      // The game's window/thread is busy while exporting; a dropped status
      // request is expected occasionally. Keep polling until the timeout.
      if (Date.now() - started > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      continue;
    }
    const exportInfo = status.export ?? status.exporting ?? null;
    const signature = JSON.stringify({ state: status.state, exportInfo });
    if (signature !== lastSignature) {
      lastSignature = signature;
      if (typeof options.onStatus === 'function') options.onStatus(status);
    }
    if (status.state !== 'exporting' && status.last_export) return status;
    if (Date.now() - started > timeoutMs) {
      throw new FlashbackBridgeError(
        `Export did not finish within ${Math.round(timeoutMs / 1000)}s (state=${status.state}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
