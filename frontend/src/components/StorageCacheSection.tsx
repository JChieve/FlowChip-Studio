import React, { useEffect } from 'react';
import { HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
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
        <h3 className="settings-section-title" style={{ margin: 0 }}>
          本地数据与仿真缓存管理
        </h3>
        <Button
          variant="secondary"
          size="sm"
          isLoading={loading}
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          label="刷新统计"
          onClick={() => refresh().catch(() => {})}
        />
      </div>

      <div className="settings-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="settings-row">
          <div className="settings-row-info">
            <HardDrive className="h-4 w-4 text-[var(--text-2)]" />
            <span>本地作业目录总占用</span>
          </div>
          <Badge
            variant="neutral"
            label={stats ? `${stats.jobs_size_mb} MB（${stats.job_count} 个作业）` : '加载中…'}
          />
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <Trash2 className="h-4 w-4 text-[var(--text-2)]" />
            <span>可清理重型仿真文件（.mph / 3D 流场）</span>
          </div>
          <Badge
            variant={stats && stats.heavy_cache_mb > 100 ? 'warning' : 'neutral'}
            label={stats ? `${stats.heavy_cache_mb} MB（${stats.heavy_file_count} 个文件）` : '—'}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            清理仅删除较早作业的 .mph 与 3D 流场大文件，完整保留所有历史 DXF/STEP 图纸与仿真指标。
          </span>
          <Button
            variant="secondary"
            size="sm"
            isLoading={cleaning}
            icon={<Trash2 className="h-3.5 w-3.5" />}
            label="一键清理旧缓存"
            onClick={handleCleanup}
          />
        </div>
      </div>
    </section>
  );
};
