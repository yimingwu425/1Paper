import { useCallback, useEffect, useState } from 'react';

const pages = ['search', 'batch', 'downloads', 'settings', 'favorites'] as const;
type Page = (typeof pages)[number];
function fromHash(): Page {
  return pages.find((page) => location.hash === '#/' + page) ?? 'search';
}

export function usePaperRoute() {
  const [page, setPage] = useState(fromHash);
  useEffect(() => {
    const update = () => setPage(fromHash());
    window.addEventListener('hashchange', update);
    window.addEventListener('popstate', update);
    return () => {
      window.removeEventListener('hashchange', update);
      window.removeEventListener('popstate', update);
    };
  }, []);
  const navigate = useCallback((page: Page) => {
    const hash = '#/' + page;
    if (hash !== location.hash) history.pushState(null, '', hash);
    setPage(page);
  }, []);
  return [page, navigate] as const;
}
