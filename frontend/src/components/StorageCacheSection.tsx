import React, { useEffect } from 'react';
import { HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { useStorageCache } from '../hooks/useStorageCache';

interface StorageCacheSectionProps {
  onShowToast?: (msg: string) => void;
}

export const StorageCacheSection: React.FC<StorageCacheSectionProps> = ({ onShowToast }) => {
  const { stats, loading, cleaning, refresh, cleanup } = useStorageCache();

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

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
