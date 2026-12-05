import { Search, Layers, Star, Settings as SettingsIcon, FolderDown } from 'lucide-react';
import { ThemeToggle } from './ThemeControl';
import type { PaperWorkspace } from './usePaperWorkspace';
export function PaperSidebar({
  page,
  setPage,
  onResetSearch,
  inert,
}: Pick<PaperWorkspace, 'page' | 'setPage'> & { onResetSearch?: () => void; inert: boolean }) {
  const routes = [
    { id: 'search' as const, label: '找卷', icon: Search },
    { id: 'batch' as const, label: '批量下载', icon: Layers },
    { id: 'downloads' as const, label: '下载管理', icon: FolderDown },
    { id: 'settings' as const, label: '设置', icon: SettingsIcon },
    { id: 'favorites' as const, label: '收藏', icon: Star },
  ];
  return (
    <aside className="sidebar" inert={inert}>
      <button
        className="brand"
        onClick={() => {
          onResetSearch?.();
          setPage('search');
        }}
      >
        <img src="/icons/1paper.svg" width="36" height="36" alt="" />
        1Paper
      </button>
      <nav aria-label="主导航">
        {routes.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={page === id ? 'selected' : ''}
            aria-current={page === id ? 'page' : undefined}
            onClick={() => {
              if (id === 'search') onResetSearch?.();
              setPage(id);
            }}
          >
            <Icon size={18} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <div className="sidebar-footer">
        <ThemeToggle storageKey="cpaper.1mdesign.theme" />
      </div>
    </aside>
  );
}
