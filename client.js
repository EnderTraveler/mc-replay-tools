window.__ModuleLoader__.load({
  id: '@local/mc-replay-tools',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const CSS = `
.mrt-root { display:flex; flex-direction:column; gap:14px; padding:4px 2px 24px; font-size:13px;
  color: var(--dsw-alias-label-primary); }
.mrt-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.mrt-title { font-size:15px; font-weight:600; margin:0; flex:1; min-width:140px; }
.mrt-btn { cursor:pointer; border:1px solid var(--dsw-alias-border-l1); background:transparent;
  color: var(--dsw-alias-label-secondary); border-radius:8px; height:28px; padding:0 11px;
  font-size:12px; line-height:26px; display:inline-flex; align-items:center; gap:5px; white-space:nowrap; }
.mrt-btn:hover:not(:disabled) { color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2); }
.mrt-btn:disabled { opacity:.45; cursor:default; }
.mrt-btn-primary { border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-brand-primary); }
.mrt-input { flex:1; min-width:180px; height:28px; padding:0 10px; font-size:12px; border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); outline:none; }
.mrt-input:focus { border-color: var(--dsw-alias-brand-primary); }
.mrt-note { font-size:12px; color: var(--dsw-alias-label-secondary); line-height:1.6; }
.mrt-err { font-size:12px; color: var(--dsw-alias-state-error-primary); line-height:1.6;
  white-space:pre-wrap; word-break:break-word; }
.mrt-card { border:1px solid var(--dsw-alias-border-l1); border-radius:10px;
  background: var(--dsw-alias-bg-layer-1); padding:12px 14px; }
.mrt-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px 18px; }
.mrt-kv { display:flex; flex-direction:column; gap:2px; }
.mrt-k { font-size:11px; color: var(--dsw-alias-label-secondary); }
.mrt-v { font-size:13px; color: var(--dsw-alias-label-primary); word-break:break-word; }
.mrt-list { display:flex; flex-direction:column; gap:6px; }
.mrt-file { display:flex; align-items:center; gap:8px; padding:7px 10px; border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  cursor:pointer; text-align:left; width:100%; font-size:12px; color: var(--dsw-alias-label-primary); }
.mrt-file:hover { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); }
.mrt-file-active { border-color: var(--dsw-alias-brand-primary); }
.mrt-file-main { flex:1; min-width:0; }
.mrt-file-name { font-weight:500; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mrt-file-path { font-size:11px; color: var(--dsw-alias-label-secondary);
  overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mrt-file-size { font-size:11px; color: var(--dsw-alias-label-secondary); white-space:nowrap; }
.mrt-bar { display:flex; height:26px; border-radius:6px; overflow:hidden;
  border:1px solid var(--dsw-alias-border-l1); }
.mrt-seg { height:100%; min-width:2px; position:relative; }
.mrt-seg:hover { filter:brightness(1.15); }
.mrt-legend { display:flex; flex-wrap:wrap; gap:4px 14px; font-size:11px;
  color: var(--dsw-alias-label-secondary); margin-top:8px; }
.mrt-legend-item { display:inline-flex; align-items:center; gap:5px; }
.mrt-dot { width:9px; height:9px; border-radius:2px; flex:none; }
.mrt-timeline { position:relative; height:34px; border-radius:6px;
  background: var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1);
  overflow:hidden; }
.mrt-chunk { position:absolute; top:0; bottom:0; border-right:1px solid var(--dsw-alias-bg-base);
  display:flex; align-items:center; justify-content:center; font-size:10px;
  color: var(--dsw-alias-label-secondary); overflow:hidden; }
.mrt-chunk:hover { background: var(--dsw-alias-brand-primary); color:#fff; }
.mrt-chunk-kept { background: var(--dsw-alias-brand-primary); color:#fff; opacity:.85; }
.mrt-selection { position:absolute; top:0; bottom:0; pointer-events:none;
  border:1px dashed var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
.mrt-selection-committed { border-style:solid;
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 22%, transparent); }
.mrt-mark { position:absolute; top:0; bottom:0; width:2px;
  background: var(--dsw-alias-state-warn-primary); }
.mrt-ok { font-size:12px; color: var(--dsw-alias-state-success-primary); line-height:1.6;
  margin-top:8px; word-break:break-all; }
.mrt-table { width:100%; border-collapse:collapse; font-size:12px; }
.mrt-table th { text-align:left; font-weight:500; font-size:11px; padding:5px 8px;
  color: var(--dsw-alias-label-secondary); border-bottom:1px solid var(--dsw-alias-border-l1); }
.mrt-table td { padding:5px 8px; border-bottom:1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary); white-space:nowrap; }
.mrt-table tr:last-child td { border-bottom:none; }
.mrt-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11px; }
.mrt-scroll { max-height:280px; overflow:auto; }
.mrt-empty { text-align:center; padding:26px 0; font-size:13px;
  color: var(--dsw-alias-label-secondary); }
.mrt-badge { display:inline-flex; align-items:center; height:19px; padding:0 7px; border-radius:5px;
  font-size:11px; background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); }
.mrt-dropzone { border:1.5px dashed var(--dsw-alias-border-l2); border-radius:10px;
  background: var(--dsw-alias-bg-layer-1); padding:16px; text-align:center;
  transition: border-color .15s ease, background .15s ease; }
.mrt-dropzone-active { border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2); }
.mrt-dropzone-inner { display:flex; flex-direction:column; gap:4px; align-items:center; }
.mrt-dropzone-title { font-size:13px; font-weight:500;
  color: var(--dsw-alias-label-primary); }
`;

    const ACTION_COLORS = [
      'var(--dsw-alias-brand-primary)',
      'var(--dsw-alias-state-success-primary)',
      'var(--dsw-alias-state-warn-primary)',
      'var(--dsw-alias-state-error-primary)',
      'var(--dsw-alias-state-idle-primary)',
    ];

    /**
     * Read a JSON response, tolerating a non-JSON body.
     *
     * The Host answers unclaimed routes with plain text ("not found") and the
     * auth layer with "unauthorized", so parsing blindly turns a readable
     * status into an opaque JSON syntax error in the panel.
     */
    async function readJson(res) {
      const text = await res.text();
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        const hint = res.status === 401 || res.status === 403
          ? '接口未授权，请确认插件已在当前 DSH 会话中加载（可能需要重启 DSH）'
          : res.status === 404
            ? '接口不存在，插件可能未加载（需要重启 DSH）'
            : '响应不是 JSON';
        return { ok: false, error: `${hint}（HTTP ${res.status}：${text.slice(0, 80)}）` };
      }
      return payload;
    }

    function useApi() {
      return React.useMemo(() => ({
        async find() {
          const res = await fetch('/api/mc-replay/find');
          return readJson(res);
        },
        async analyze(path) {
          const res = await fetch(`/api/mc-replay/analyze?path=${encodeURIComponent(path)}`);
          return readJson(res);
        },
        async trimPlan(path, fromTick, toTick) {
          const res = await fetch(
            `/api/mc-replay/trim-plan?path=${encodeURIComponent(path)}&from=${fromTick}&to=${toTick}`,
          );
          return readJson(res);
        },
        async trim(path, fromTick, toTick) {
          const res = await fetch('/api/mc-replay/trim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path, fromTick, toTick }),
          });
          return readJson(res);
        },
        async splicePlan(path, segments) {
          const res = await fetch(
            `/api/mc-replay/splice-plan?path=${encodeURIComponent(path)}&segments=${encodeURIComponent(JSON.stringify(segments))}`,
          );
          return readJson(res);
        },
        async splice(path, segments) {
          const res = await fetch('/api/mc-replay/splice', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path, segments }),
          });
          return readJson(res);
        },
        async editMarkers(path, set, del) {
          const res = await fetch('/api/mc-replay/markers', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path, set, delete: del }),
          });
          return readJson(res);
        },
        async events(path, fromTick, toTick, limit = 50, offset = 0) {
          const params = new URLSearchParams({
            path, limit: String(limit), offset: String(offset),
          });
          if (fromTick !== undefined) params.set('from', String(fromTick));
          if (toTick !== undefined) params.set('to', String(toTick));
          const res = await fetch(`/api/mc-replay/events?${params.toString()}`);
          return readJson(res);
        },
      }), []);
    }

    function formatDuration(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return '—';
      const total = Math.round(seconds);
      const hh = Math.floor(total / 3600);
      const mm = Math.floor((total % 3600) / 60);
      const ss = total % 60;
      if (hh > 0) return `${hh}h ${mm}m ${ss}s`;
      if (mm > 0) return `${mm}m ${ss}s`;
      return `${ss}s`;
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes)) return '—';
      if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
      if (bytes >= 1024 * 1024) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
      if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${bytes} B`;
    }

    function KV({ label, value }) {
      return h('div', { className: 'mrt-kv' },
        h('span', { className: 'mrt-k' }, label),
        h('span', { className: 'mrt-v' }, value));
    }

    function ActionBars({ chunks }) {
      const totals = new Map();
      for (const chunk of chunks) {
        if (!chunk.ok || !chunk.histogram) continue;
        for (const [key, count] of Object.entries(chunk.histogram)) {
          totals.set(key, (totals.get(key) ?? 0) + count);
        }
      }
      const rows = [...totals.entries()].sort((a, b) => b[1] - a[1]);
      if (rows.length === 0) return null;
      const sum = rows.reduce((acc, [, n]) => acc + n, 0);

      return h('div', null,
        h('div', { className: 'mrt-bar' },
          rows.map(([key, count], index) => h('div', {
            key,
            className: 'mrt-seg',
            style: {
              width: `${(count / sum) * 100}%`,
              background: ACTION_COLORS[index % ACTION_COLORS.length],
            },
            title: `${key}: ${count} (${((count / sum) * 100).toFixed(1)}%)`,
          }))),
        h('div', { className: 'mrt-legend' },
          rows.slice(0, 8).map(([key, count], index) => h('span', {
            key, className: 'mrt-legend-item',
          },
            h('span', {
              className: 'mrt-dot',
              style: { background: ACTION_COLORS[index % ACTION_COLORS.length] },
            }),
            `${key} ${((count / sum) * 100).toFixed(1)}%`))));
    }

    /**
     * Chunk timeline with an interactive trim range.
     *
     * Drag selects a range in one gesture: mousedown starts it, moving extends
     * it, mouseup snaps both ends outward to whole chunks (the safe cut points,
     * since each chunk starts with a full world snapshot). Clicking a chunk
     * selects exactly that chunk.
     */
    function TrimTimeline({ chunks, totalTicks, markers, selection, extraSegments = [], onSelection }) {
      const total = totalTicks > 0
        ? totalTicks
        : chunks.reduce((acc, c) => acc + (c.ticks ?? c.declaredDuration ?? 0), 0);
      const trackRef = React.useRef(null);
      const dragging = React.useRef(null);

      let offset = 0;
      const segments = chunks.map((chunk) => {
        const span = chunk.ticks ?? chunk.declaredDuration ?? 0;
        const seg = { chunk, start: offset, end: offset + span, left: (offset / total) * 100, width: (span / total) * 100 };
        offset += span;
        return seg;
      });

      const markerTicks = Object.keys(markers ?? {}).map(Number).filter(Number.isFinite);
      const sel = selection && selection.to > selection.from ? selection : null;

      function tickAt(event) {
        const rect = trackRef.current.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        return Math.round(ratio * total);
      }

      function chunkIndexAt(tick) {
        const index = segments.findIndex((seg) => tick >= seg.start && tick < seg.end);
        return index >= 0 ? index : segments.length - 1;
      }

      function onPointerDown(event) {
        event.preventDefault();
        const tick = tickAt(event);
        const index = chunkIndexAt(tick);
        dragging.current = { anchor: index };
        onSelection({ from: segments[index].start, to: segments[index].end });
        const move = (moveEvent) => {
          const current = chunkIndexAt(tickAt(moveEvent));
          const lo = Math.min(dragging.current.anchor, current);
          const hi = Math.max(dragging.current.anchor, current);
          onSelection({ from: segments[lo].start, to: segments[hi].end });
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          dragging.current = null;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }

      return h('div', null,
        h('div', {
          ref: trackRef,
          className: 'mrt-timeline' + (sel ? ' mrt-timeline-selecting' : ''),
          onPointerDown: onPointerDown,
          style: { cursor: 'crosshair', userSelect: 'none', touchAction: 'none' },
        },
          segments.map(({ chunk, left, width, start, end }) => {
            const allRanges = [...extraSegments, ...(sel ? [sel] : [])];
            const inside = allRanges.some((range) => end > range.from && start < range.to);
            return h('div', {
              key: chunk.name,
              className: 'mrt-chunk' + (inside ? ' mrt-chunk-kept' : ''),
              style: { left: `${left}%`, width: `${Math.max(width, 0.2)}%` },
              title: `${chunk.name}: ${start}–${end} ticks (${formatDuration((end - start) / 20)}) · ${formatBytes(chunk.size)}`,
            }, width > 4 ? chunk.name.replace('.flashback', '') : '');
          }),
          extraSegments.map((seg, index) => h('div', {
            key: `seg${index}`,
            className: 'mrt-selection mrt-selection-committed',
            style: {
              left: `${(seg.from / total) * 100}%`,
              width: `${((seg.to - seg.from) / total) * 100}%`,
            },
            title: `区间 ${index + 1}: ${seg.from}–${seg.to}`,
          })),
          sel ? h('div', {
            className: 'mrt-selection',
            style: {
              left: `${(sel.from / total) * 100}%`,
              width: `${((sel.to - sel.from) / total) * 100}%`,
            },
          }) : null,
          markerTicks.map((tick) => h('div', {
            key: `m${tick}`,
            className: 'mrt-mark',
            style: { left: `${(tick / total) * 100}%` },
            title: `marker @${tick}`,
          }))),
        h('div', { className: 'mrt-note', style: { marginTop: '6px', display: 'flex', gap: '12px', flexWrap: 'wrap' } },
          h('span', null, `${chunks.length} chunk(s) · ${total} ticks · ${formatDuration(total / 20)}`),
          sel
            ? h('span', { style: { color: 'var(--dsw-alias-brand-primary)', fontWeight: 500 } },
              `已选 ${sel.from}–${sel.to} (${formatDuration((sel.to - sel.from) / 20)})`)
            : h('span', null, '在时间轴上拖动选择要保留的区间'))); 
    }

    function TrimPanel({ analysis, api }) {
      const meta = analysis.metadata ?? {};
      const [selection, setSelection] = React.useState(null);
      const [plan, setPlan] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState('');
      const [error, setError] = React.useState('');
      // Multi-range mode: additional selections accumulate into `segments`.
      // The first drag becomes segments[0]; "添加区间" appends the next drag.
      const [segments, setSegments] = React.useState([]);
      const [multiMode, setMultiMode] = React.useState(false);

      const refreshPlan = React.useCallback(async (sel) => {
        if (!sel || sel.to <= sel.from) { setPlan(null); return; }
        setBusy(true); setError(''); setMessage('');
        try {
          const activeSegments = multiMode
            ? [...segments, sel].sort((a, b) => a.from - b.from)
            : [sel];
          const result = multiMode
            ? await api.splicePlan(analysis.path, activeSegments)
            : await api.trimPlan(analysis.path, sel.from, sel.to);
          if (!result.ok) throw new Error(result.error ?? 'plan failed');
          setPlan(result.plan);
        } catch (err) {
          setPlan(null);
          setError(String(err.message ?? err));
        } finally {
          setBusy(false);
        }
      }, [api, analysis.path, segments, multiMode]);

      const doTrim = React.useCallback(async () => {
        if (!selection) return;
        setBusy(true); setError(''); setMessage('');
        try {
          const result = multiMode
            ? await api.splice(analysis.path, [...segments, selection].sort((a, b) => a.from - b.from))
            : await api.trim(analysis.path, selection.from, selection.to);
          if (!result.ok) throw new Error(result.error ?? 'export failed');
          const r = result.result;
          setMessage(`已导出 ${r.outputName}：${formatBytes(r.outputBytes)}`
            + `（原 ${formatBytes(r.sourceBytes)}，x${r.ratio.toFixed(2)}）· ${r.keptChunks.length} chunks · ${(r.durationSeconds / 60).toFixed(1)} 分钟`);
          if (multiMode) { setSegments([]); setSelection(null); setPlan(null); }
        } catch (err) {
          setError(String(err.message ?? err));
        } finally {
          setBusy(false);
        }
      }, [api, analysis.path, selection, segments, multiMode]);

      function toggleMultiMode() {
        const entering = !multiMode;
        setMultiMode(entering);
        if (!entering) { setSegments([]); }
        setSelection(null);
        setPlan(null);
        setMessage('');
        setError('');
      }

      const displaySelection = multiMode && selection
        ? null
        : selection;

      return h('div', { className: 'mrt-card' },
        h('div', { className: 'mrt-head', style: { marginBottom: '8px' } },
          h('div', { className: 'mrt-note', style: { flex: 1 } },
            multiMode
              ? `多段剪辑：已选 ${segments.length} 段，拖选新区间会追加（导出后自动清空）`
              : '剪辑（按 chunk 边界对齐，整段无损）'),
          h('button', {
            type: 'button',
            className: 'mrt-btn' + (multiMode ? ' mrt-btn-primary' : ''),
            onClick: toggleMultiMode,
          }, multiMode ? '退出多段' : '多段剪辑')),
        h(TrimTimeline, {
          chunks: analysis.chunks,
          totalTicks: meta.totalTicks,
          markers: meta.markers,
          selection: displaySelection,
          extraSegments: multiMode ? segments : [],
          onSelection: (sel) => { setSelection(sel); refreshPlan(sel); },
        }),
        plan ? h('div', { className: 'mrt-note', style: { marginTop: '8px' } },
          multiMode
            ? `多段预演：保留 ${plan.keptChunks.length} 个 chunk，新时长 ${(plan.durationSeconds / 60).toFixed(1)} 分钟`
            : `预演：保留 ${plan.keptChunks.length} 个 chunk（${plan.actual.fromTick}–${plan.actual.toTick}`
              + `，${(plan.durationSeconds / 60).toFixed(1)} 分钟），裁掉头 ${plan.droppedHead} / 尾 ${plan.droppedTail} ticks，`
              + `约 ${(plan.estimatedBytes / 1024 / 1024).toFixed(1)} MB`) : null,
        multiMode && segments.length > 0
          ? h('div', { className: 'mrt-note', style: { marginTop: '4px' } },
            '已选区间：' + segments.map((s) =>
              `${(s.from / 20 / 60).toFixed(1)}–${(s.to / 20 / 60).toFixed(1)}min`).join('、'))
          : null,
        h('div', { className: 'mrt-head', style: { marginTop: '10px' } },
          h('button', {
            type: 'button',
            className: 'mrt-btn mrt-btn-primary',
            disabled: !plan || busy || (multiMode && !selection),
            onClick: doTrim,
          }, busy ? '处理中…' : (multiMode ? '导出拼接副本' : '导出裁剪副本')),
          plan && plan.snapped
            ? h('span', { className: 'mrt-note' }, '边界已自动对齐到 chunk 起点')
            : null),
        message ? h('div', { className: 'mrt-ok' }, message) : null,
        error ? h('div', { className: 'mrt-err' }, error) : null);
    }

    /**
     * Marker management: list, add, edit, delete. Edits go through the same
     * verified pipeline as the agent tool (snapshot + re-parse validation).
     */
    /**
     * Drop target: dragging a replay file from Explorer onto the panel hands
     * the agent-side parser its REAL filesystem path.
     *
     * Windows file managers put absolute paths into the drag payload as
     * text/uri-list (file:///D:/... URIs); we parse them the same way the
     * dsh-drag-and-drop plugin does — no upload, no copy, path only.
     */
    function detectPathPlatform() {
      const platform = navigator.userAgentData?.platform ?? navigator.platform;
      return /win/i.test(platform) ? 'windows' : 'posix';
    }

    function pathFromFileUrl(url, platform) {
      const pathname = decodeURIComponent(url.pathname);
      if (platform === 'posix') {
        return url.host === '' || url.host === 'localhost' ? pathname : undefined;
      }
      if (url.host !== '' && url.host !== 'localhost') {
        return `\\\\${decodeURIComponent(url.host)}${pathname.replaceAll('/', '\\')}`;
      }
      const drivePath = /^\/([A-Za-z]:)(\/.*)$/.exec(pathname);
      if (drivePath === null) return undefined;
      return `${drivePath[1]}${drivePath[2].replaceAll('/', '\\')}`;
    }

    function pathsFromUriList(value, platform) {
      const paths = [];
      const seen = new Set();
      for (const line of value.split(/\r?\n/)) {
        const candidate = line.trim();
        if (candidate === '' || candidate.startsWith('#')) continue;
        let url;
        try { url = new URL(candidate); } catch { continue; }
        if (url.protocol !== 'file:') continue;
        const path = pathFromFileUrl(url, platform);
        if (path === undefined || seen.has(path)) continue;
        seen.add(path);
        paths.push(path);
      }
      return paths;
    }

    function pathsFromDrop(dataTransfer, platform) {
      const uriPaths = pathsFromUriList(dataTransfer.getData('text/uri-list') ?? '', platform);
      if (uriPaths.length > 0) return uriPaths;
      return pathsFromUriList(dataTransfer.getData('text/plain') ?? '', platform);
    }

    const REPLAY_EXTENSIONS = ['.zip', '.flashback', '.mcpr'];

    function isReplayFile(path) {
      const lower = path.toLowerCase();
      return REPLAY_EXTENSIONS.some((ext) => lower.endsWith(ext));
    }

    function DropZone({ onOpen, busy }) {
      const [dragging, setDragging] = React.useState(false);
      const [error, setError] = React.useState('');
      const depth = React.useRef(0);

      function handleDragEnter(event) {
        event.preventDefault();
        depth.current += 1;
        setDragging(true);
      }

      function handleDragOver(event) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }

      function handleDragLeave(event) {
        event.preventDefault();
        depth.current -= 1;
        if (depth.current <= 0) { depth.current = 0; setDragging(false); }
      }

      function handleDrop(event) {
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        setError('');
        const platform = detectPathPlatform();
        const paths = pathsFromDrop(event.dataTransfer, platform);
        if (paths.length === 0) {
          setError('未识别到文件路径——请从资源管理器拖入（浏览器内下载文件没有磁盘路径）');
          return;
        }
        const replays = paths.filter(isReplayFile);
        const rejected = paths.length - replays.length;
        if (replays.length === 0) {
          setError(`不是回放文件（支持 ${REPLAY_EXTENSIONS.join(' / ')}）`);
          return;
        }
        if (rejected > 0) setError(`已跳过 ${rejected} 个非回放文件`);
        replays.forEach((path) => onOpen(path));
      }

      return h('div', {
        className: 'mrt-dropzone' + (dragging ? ' mrt-dropzone-active' : ''),
        onDragEnter: handleDragEnter,
        onDragOver: handleDragOver,
        onDragLeave: handleDragLeave,
        onDrop: handleDrop,
      },
        h('div', { className: 'mrt-dropzone-inner' },
          dragging
            ? h('span', { className: 'mrt-dropzone-title' }, '松开以解析回放文件')
            : h('span', { className: 'mrt-dropzone-title' }, '把回放文件拖到这里'),
          h('span', { className: 'mrt-note' },
            '支持 .zip / .flashback / .mcpr · 直接使用磁盘路径，不复制文件'),
          busy ? h('span', { className: 'mrt-note' }, '解析中…') : null),
        error ? h('div', { className: 'mrt-err', style: { marginTop: '6px' } }, error) : null);
    }

    function MarkerPanel({ analysis, api, onChanged }) {
      const meta = analysis.metadata ?? {};
      const markers = meta.markers ?? {};
      const total = meta.totalTicks ?? 0;
      const [newTick, setNewTick] = React.useState('');
      const [newDesc, setNewDesc] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [note, setNote] = React.useState('');

      const sorted = Object.entries(markers)
        .map(([tick, marker]) => ({ tick: Number(tick), ...marker }))
        .sort((a, b) => a.tick - b.tick);

      async function run(ops) {
        setBusy(true); setError(''); setNote('');
        try {
          const result = await api.editMarkers(analysis.path, ops.set ?? [], ops.delete ?? []);
          if (!result.ok) throw new Error(result.error ?? 'edit failed');
          setNote(`已保存：${result.result.applied.set.length} 个写入，${result.result.applied.delete.length} 个删除`
            + (result.result.backup
              ? `（原文件已备份为 ${result.result.backup.split(/[\\/]/).pop()}）`
              : '（新文件）'));
          onChanged();
        } catch (err) {
          setError(String(err.message ?? err));
        } finally {
          setBusy(false);
        }
      }

      function addMarker() {
        const tick = Number.parseInt(newTick, 10);
        if (!Number.isInteger(tick) || tick < 0 || tick > total) {
          setError(`tick 必须在 0–${total} 之间`);
          return;
        }
        if (!newDesc.trim()) { setError('描述不能为空'); return; }
        run({ set: [{ tick, description: newDesc.trim() }] });
        setNewTick(''); setNewDesc('');
      }

      const colourStyle = (colour) => `#${(colour ?? 0xff0000).toString(16).padStart(6, '0')}`;

      return h('div', { className: 'mrt-card' },
        h('div', { className: 'mrt-note', style: { marginBottom: '8px' } },
          `标记（${sorted.length} 个）— 编辑会写入 metadata.json，原地修改自动备份`),

        sorted.length > 0
          ? h('div', { className: 'mrt-scroll' },
            h('table', { className: 'mrt-table' },
              h('thead', null, h('tr', null,
                h('th', null, 'tick'),
                h('th', null, '时间'),
                h('th', null, '描述'),
                h('th', null, '颜色'),
                h('th', null, ''))),
              h('tbody', null,
                sorted.map((marker) => h('tr', { key: marker.tick },
                  h('td', { className: 'mrt-mono' }, String(marker.tick)),
                  h('td', null, formatDuration(marker.tick / 20)),
                  h('td', null, marker.description ?? '—'),
                  h('td', null,
                    h('span', { className: 'mrt-dot', style: { background: colourStyle(marker.colour) } })),
                  h('td', null,
                    h('button', {
                      type: 'button', className: 'mrt-btn', disabled: busy,
                      onClick: () => run({ delete: [marker.tick] }),
                    }, '删除')))))))
          : h('div', { className: 'mrt-empty' }, '此回放没有标记。游戏内按标记键可创建。'),

        h('div', { className: 'mrt-head', style: { marginTop: '10px' } },
          h('input', {
            className: 'mrt-input', style: { maxWidth: '110px', flex: '0 0 auto' },
            placeholder: `tick (0–${total})`,
            value: newTick,
            onChange: (e) => setNewTick(e.target.value),
          }),
          h('input', {
            className: 'mrt-input',
            placeholder: '标记描述…',
            value: newDesc,
            onChange: (e) => setNewDesc(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') addMarker(); },
          }),
          h('button', {
            type: 'button', className: 'mrt-btn mrt-btn-primary',
            disabled: busy || !newTick || !newDesc.trim(),
            onClick: addMarker,
          }, busy ? '保存中…' : '添加标记')),

        note ? h('div', { className: 'mrt-ok' }, note) : null,
        error ? h('div', { className: 'mrt-err' }, error) : null);
    }

    function ChunkTable({ chunks }) {
      return h('div', { className: 'mrt-scroll' },
        h('table', { className: 'mrt-table' },
          h('thead', null, h('tr', null,
            h('th', null, 'chunk'),
            h('th', null, 'ticks'),
            h('th', null, 'actions'),
            h('th', null, 'snapshot'),
            h('th', null, 'size'),
            h('th', null, 'top actions'))),
          h('tbody', null,
            chunks.map((chunk) => h('tr', { key: chunk.name },
              h('td', { className: 'mrt-mono' }, chunk.name),
              h('td', null, chunk.ok ? String(chunk.ticks) : '—'),
              h('td', null, chunk.ok ? String(chunk.actionCount) : '—'),
              h('td', null, chunk.ok ? formatBytes(chunk.snapshotSize) : '—'),
              h('td', null, formatBytes(chunk.size)),
              h('td', { className: 'mrt-mono' },
                chunk.ok
                  ? Object.entries(chunk.histogram).slice(0, 3)
                    .map(([k, v]) => `${k}:${v}`).join('  ')
                  : `error: ${chunk.error}`))))));
    }

    /**
     * Read-only chat / player-list event list. The Host decodes system_chat,
     * player_chat, player_info and player_remove for MC 26.1-26.3; other
     * protocols/providers simply don't show this panel.
     */
    function EventsPanel({ analysis, api }) {
      const supported = analysis.kind === 'flashback'
        && [775, 776, 777].includes(Number(analysis.metadata?.protocolVersion));
      const [state, setState] = React.useState({
        status: 'idle', events: [], total: 0, offset: 0, truncated: false,
        skipped: 0, malformed: 0, playerMalformed: 0, counts: null, error: '',
      });

      React.useEffect(() => {
        setState({
          status: 'idle', events: [], total: 0, offset: 0, truncated: false,
          skipped: 0, malformed: 0, playerMalformed: 0, counts: null, error: '',
        });
      }, [analysis.path]);

      async function load(offset) {
        setState((previous) => ({ ...previous, status: 'loading', error: '' }));
        try {
          const result = await api.events(analysis.path, undefined, undefined, 100, offset);
          if (!result.ok) throw new Error(result.error ?? 'events failed');
          setState({
            status: 'ready',
            events: result.result.events,
            total: result.result.total,
            offset: result.result.offset,
            truncated: result.result.truncated,
            skipped: result.result.skippedActionBars,
            malformed: result.result.malformedChatPackets,
            playerMalformed: result.result.malformedPlayerListPackets,
            counts: result.result.counts,
            error: '',
          });
        } catch (error) {
          setState((previous) => ({ ...previous, status: 'error', error: String(error.message ?? error) }));
        }
      }

      if (!supported) return null;
      const busy = state.status === 'loading';
      return h('div', { className: 'mrt-card' },
        h('div', { className: 'mrt-head', style: { marginBottom: '8px' } },
          h('div', { className: 'mrt-note', style: { flex: 1 } },
            state.status === 'ready' ? `聊天 / 事件（${state.total} 条）` : '聊天 / 事件'),
          h('button', {
            type: 'button', className: 'mrt-btn', disabled: busy,
            onClick: () => load(state.status === 'ready' ? state.offset + state.events.length : 0),
          }, busy ? '读取中…' : (state.status === 'ready' && state.truncated ? '加载更多' : '读取消息'))),
        state.error ? h('div', { className: 'mrt-err' }, state.error) : null,
        state.status === 'idle'
          ? h('div', { className: 'mrt-note' }, '按需解码聊天、进退服/死亡提示、命令反馈与玩家列表变化（MC 26.1–26.3）')
          : null,
        state.status === 'ready' && state.events.length > 0
          ? h('div', { className: 'mrt-scroll' },
            state.events.map((event, index) => h('div', {
              key: `${event.tick}-${index}`,
              className: 'mrt-note',
              style: { padding: '4px 2px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
            },
              h('span', { className: 'mrt-mono' }, `${formatDuration(event.timeSeconds)} · tick ${event.tick}`),
              '  ', event.text)))
          : null,
        state.status === 'ready' && state.events.length === 0
          ? h('div', { className: 'mrt-empty' }, '没有聊天 / 玩家事件')
          : null,
        state.status === 'ready'
          ? h('div', { className: 'mrt-note', style: { marginTop: '6px' } },
            `聊天 ${state.counts.chat} · 玩家列表 +${state.counts.player_list_add} / -${state.counts.player_list_remove}`
            + ` · 跳过 action-bar ${state.skipped} 条 · 解析失败 ${state.malformed + state.playerMalformed} 条`)
          : null);
    }

    function ReplayDetail({ analysis, api, reload }) {
      const meta = analysis.metadata ?? {};
      const isFlashback = analysis.kind === 'flashback';
      return h('div', { className: 'mrt-list' },
        h('div', { className: 'mrt-card' },
          h('div', { className: 'mrt-grid' },
            h(KV, { label: '格式', value: isFlashback ? 'Flashback' : 'ReplayMod' }),
            h(KV, { label: '名称', value: meta.name ?? analysis.fileName }),
            isFlashback
              ? h(KV, { label: '世界', value: meta.worldName ?? '—' })
              : h(KV, { label: '服务器', value: meta.serverName ?? (meta.singleplayer ? '单机' : '—') }),
            h(KV, {
              label: '版本',
              value: isFlashback
                ? `MC ${meta.versionString ?? '?'}`
                : `MC ${meta.mcversion ?? '?'}`,
            }),
            h(KV, {
              label: '时长',
              value: isFlashback
                ? `${meta.totalTicks} ticks · ${formatDuration(meta.durationSeconds)}`
                : `${meta.durationMs} ms · ${formatDuration(meta.durationSeconds)}`,
            }),
            isFlashback
              ? h(KV, { label: 'chunk 数', value: String(analysis.chunks.length) })
              : h(KV, {
                label: '包数',
                value: analysis.packets ? String(analysis.packets.packetCount) : '—',
              }),
            h(KV, { label: '模组', value: String(meta.modCount ?? 0) }),
            h(KV, {
              label: '附加',
              value: [
                analysis.hasIcon ? '图标' : null,
                analysis.hasBlockCache ? '方块缓存' : null,
              ].filter(Boolean).join(' · ') || '—',
            }))),

        isFlashback
          ? h(TrimPanel, { analysis, api })
          : null,

        isFlashback
          ? h(MarkerPanel, { analysis, api, onChanged: () => reload(analysis.path) })
          : null,

        isFlashback
          ? h(EventsPanel, { analysis, api })
          : null,

        isFlashback && analysis.chunks.some((c) => c.ok)
          ? h('div', { className: 'mrt-card' },
            h('div', { className: 'mrt-note', style: { marginBottom: '8px' } }, '动作分布'),
            h(ActionBars, { chunks: analysis.chunks }))
          : null,

        isFlashback
          ? h('div', { className: 'mrt-card' },
            h('div', { className: 'mrt-note', style: { marginBottom: '8px' } }, '分块明细'),
            h(ChunkTable, { chunks: analysis.chunks }))
          : null,

        h('div', { className: 'mrt-card' },
          h('div', { className: 'mrt-note', style: { marginBottom: '8px' } },
            `容器条目 (${analysis.entries.length})`),
          h('div', { className: 'mrt-scroll' },
            h('table', { className: 'mrt-table' },
              h('tbody', null,
                analysis.entries.map((entry) => h('tr', { key: entry.name },
                  h('td', { className: 'mrt-mono' }, entry.name),
                  h('td', null, formatBytes(entry.size)),
                  h('td', { className: 'mrt-mono' },
                    entry.size > 0
                      ? `${((entry.compressedSize / entry.size) * 100).toFixed(0)}%`
                      : '—'))))))));
    }

    function Panel() {
      const api = useApi();
      const [files, setFiles] = React.useState([]);
      const [roots, setRoots] = React.useState([]);
      const [selected, setSelected] = React.useState('');
      const [analysis, setAnalysis] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [manual, setManual] = React.useState('');

      const scan = React.useCallback(async () => {
        setBusy(true);
        setError('');
        try {
          const result = await api.find();
          if (!result.ok) throw new Error(result.error ?? 'scan failed');
          setFiles(result.found ?? []);
          setRoots(result.roots ?? []);
          if (!selected && result.found?.length > 0) {
            setSelected(result.found[0].path);
          }
        } catch (err) {
          setError(String(err.message ?? err));
        } finally {
          setBusy(false);
        }
      }, [api, selected]);

      React.useEffect(() => { scan(); }, []);

      const open = React.useCallback(async (path) => {
        if (!path) return;
        setSelected(path);
        setBusy(true);
        setError('');
        try {
          const result = await api.analyze(path);
          if (!result.ok) throw new Error(result.error ?? 'analyze failed');
          setAnalysis(result.analysis);
        } catch (err) {
          setAnalysis(null);
          setError(String(err.message ?? err));
        } finally {
          setBusy(false);
        }
      }, [api]);

      React.useEffect(() => {
        if (selected) open(selected);
      }, [selected, open]);

      return h('div', { className: 'mrt-root' },
        h('style', null, CSS),
        h('div', { className: 'mrt-head' },
          h('h2', { className: 'mrt-title' }, 'MC 回放解析'),
          h('button', {
            type: 'button',
            className: 'mrt-btn',
            disabled: busy,
            onClick: scan,
          }, busy ? '读取中…' : '重新扫描')),
        h('div', { className: 'mrt-note' },
          '支持 Flashback (.zip / .flashback) 与 ReplayMod (.mcpr)。'
          + '解析结果为结构级：容器条目、元数据、分块 tick 与动作直方图。'),

        h(DropZone, { onOpen: open, busy }),

        error ? h('div', { className: 'mrt-err' }, error) : null,

        h('div', { className: 'mrt-head' },
          h('input', {
            className: 'mrt-input',
            placeholder: '粘贴回放文件绝对路径…',
            value: manual,
            onChange: (event) => setManual(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && manual.trim()) open(manual.trim());
            },
          }),
          h('button', {
            type: 'button',
            className: 'mrt-btn mrt-btn-primary',
            disabled: !manual.trim() || busy,
            onClick: () => open(manual.trim()),
          }, '解析')),

        files.length > 0
          ? h('div', { className: 'mrt-card' },
            h('div', { className: 'mrt-note', style: { marginBottom: '8px' } },
              `发现 ${files.length} 个回放文件`),
            h('div', { className: 'mrt-list' },
              files.map((file) => h('button', {
                key: file.path,
                type: 'button',
                className: `mrt-file${file.path === selected ? ' mrt-file-active' : ''}`,
                onClick: () => open(file.path),
              },
                h('span', { className: 'mrt-file-main' },
                  h('div', { className: 'mrt-file-name' }, file.name),
                  h('div', { className: 'mrt-file-path' }, file.path)),
                h('span', { className: 'mrt-file-size' }, formatBytes(file.sizeBytes))))))
          : h('div', { className: 'mrt-empty' },
            busy ? '扫描中…' : '未找到回放文件，可粘贴路径直接解析。'),

        analysis ? h(ReplayDetail, { analysis, api, reload: open }) : null);
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'mc-replay-tools',
          order: 60,
          label: 'MC 回放',
        }, Panel));
      },
    };
  },
});
