import React, { useEffect, useState } from 'react';
import { FolderOpen, FolderSync, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { useStorageCache } from '../hooks/useStorageCache';

interface StorageCacheSectionProps {
  onShowToast?: (msg: string) => void;
}

export const StorageCacheSection: React.FC<StorageCacheSectionProps> = ({ onShowToast }) => {
  const { stats, loading, cleaning, refresh, cleanup } = useStorageCache();
  const [dataDir, setDataDir] = useState<string | null>(null);
  const [changingDir, setChangingDir] = useState(false);

  useEffect(() => {
    refresh().catch(() => {});
    if (window.flowchipDesktop?.getDataDir) {
      window.flowchipDesktop.getDataDir().then(setDataDir).catch(() => {});
    }
  }, [refresh]);

  const handleOpenDir = async () => {
    if (!window.flowchipDesktop?.openDataDir) return;
    const res = await window.flowchipDesktop.openDataDir();
    if (!res.ok) {
      onShowToast?.(res.error ? `打开目录失败：${res.error}` : '无法打开存储目录');
    }
  };

  const handleChooseDir = async () => {
    if (!window.flowchipDesktop?.chooseDataDir) return;
    setChangingDir(true);
    try {
      const res = await window.flowchipDesktop.chooseDataDir();
      if (res.canceled) return;
      if (res.unchanged) {
        onShowToast?.('存储目录未变更');
        return;
      }
      if (res.ok && res.path) {
        setDataDir(res.path);
        onShowToast?.(`已切换存储目录至 ${res.path}，正在重新加载…`);
        await refresh().catch(() => {});
        window.setTimeout(() => window.location.reload(), 600);
      } else {
        onShowToast?.(res.error ? `切换目录失败：${res.error}` : '切换存储目录失败，请重试');
      }
    } finally {
      setChangingDir(false);
    }
  };

  const handleCleanup = async () => {
    try {
      const res = await cleanup(3);
      if (res.removed_files > 0) {
        onShowToast?.(`已清理 ${res.removed_files} 个旧仿真大文件，释放 ${res.freed_mb} MB`);
      } else {
        onShowToast?.('暂无可清理的旧仿真缓存（默认保留最近 3 次作业）');
      }
    } catch {
      onShowToast?.('清理本地缓存失败，请检查后端服务状态');
    }
  };

  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>本地数据与仿真缓存管理</h3>
        <button
          type="button"
          className="btn btn-sm"
          disabled={loading}
          onClick={() => refresh().catch(() => {})}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>{loading ? '刷新中…' : '刷新统计'}</span>
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5 }}>
        {dataDir && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingBottom: 8, borderBottom: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ opacity: 0.8 }}>当前数据与模型存储目录</span>
              <div style={{ display: 'inline-flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleOpenDir()}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>打开目录</span>
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={changingDir}
                  onClick={() => void handleChooseDir()}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <FolderSync className="h-3.5 w-3.5" />
                  <span>{changingDir ? '切换中…' : '更改目录'}</span>
                </button>
              </div>
            </div>
            <div
              className="mono"
              title={dataDir}
              style={{
                fontSize: 11.5,
                padding: '5px 8px',
                borderRadius: 6,
                background: 'var(--surface-2)',
                border: '1px solid var(--border)',
                wordBreak: 'break-all',
              }}
            >
              {dataDir}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <HardDrive className="h-4 w-4" />
            本地作业目录总占用
          </span>
          <span className="mono">
            {stats ? `${stats.jobs_size_mb} MB（${stats.job_count} 个作业）` : '加载中…'}
          </span>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Trash2 className="h-4 w-4" />
            可清理重型仿真文件（.mph / 3D 流场）
          </span>
          <span className="mono">
            {stats ? `${stats.heavy_cache_mb} MB（${stats.heavy_file_count} 个文件）` : '—'}
          </span>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, opacity: 0.72 }}>
            清理仅删除较早作业的 .mph 与 3D 流场大文件，保留所有历史 DXF/STEP 与指标。
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={cleaning}
            onClick={handleCleanup}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{cleaning ? '清理中…' : '一键清理旧缓存'}</span>
          </button>
        </div>
      </div>
    </section>
  );
};
