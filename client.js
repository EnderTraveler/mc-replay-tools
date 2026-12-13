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
.mrt-mark { position:absolute; top:0; bottom:0; width:2px;
  background: var(--dsw-alias-state-warn-primary); }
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

    function ChunkTimeline({ chunks, totalTicks, markers }) {
      if (chunks.length === 0) return null;
      const total = totalTicks > 0
        ? totalTicks
        : chunks.reduce((acc, c) => acc + (c.ticks ?? c.declaredDuration ?? 0), 0);
      if (total <= 0) return null;

      let offset = 0;
      const segments = chunks.map((chunk) => {
        const span = chunk.ticks ?? chunk.declaredDuration ?? 0;
        const left = (offset / total) * 100;
        const width = (span / total) * 100;
        offset += span;
        return { chunk, left, width, span };
      });

      const markerTicks = Object.keys(markers ?? {}).map(Number).filter(Number.isFinite);

      return h('div', null,
        h('div', { className: 'mrt-timeline' },
          segments.map(({ chunk, left, width }) => h('div', {
            key: chunk.name,
            className: 'mrt-chunk',
            style: { left: `${left}%`, width: `${Math.max(width, 0.2)}%` },
            title: `${chunk.name}: ${chunk.ticks ?? chunk.declaredDuration} ticks, `
              + `${formatBytes(chunk.size)}`,
          }, width > 4 ? chunk.name.replace('.flashback', '') : '')),
          markerTicks.map((tick) => h('div', {
            key: `m${tick}`,
            className: 'mrt-mark',
            style: { left: `${(tick / total) * 100}%` },
            title: `marker @${tick}`,
          }))),
        h('div', { className: 'mrt-note', style: { marginTop: '6px' } },
          `${chunks.length} chunk(s) · ${total} ticks · ${formatDuration(total / 20)}`));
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

    function ReplayDetail({ analysis }) {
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
          ? h('div', { className: 'mrt-card' },
            h('div', { className: 'mrt-note', style: { marginBottom: '8px' } }, '时间轴'),
            h(ChunkTimeline, {
              chunks: analysis.chunks,
              totalTicks: meta.totalTicks,
              markers: meta.markers,
            }))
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

        analysis ? h(ReplayDetail, { analysis }) : null);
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
