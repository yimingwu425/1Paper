// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DownloadsPage } from './DownloadsPage';
import type { PaperWorkspace } from './usePaperWorkspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const MiB = 1024 * 1024;
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

function makeModel(downloads: PaperWorkspace['downloads']): PaperWorkspace {
  return {
    downloads,
    loadHistory: vi.fn(async () => {}),
    historyBusy: false,
    historyVerified: false,
    historyError: '',
    queueRevision: 0,
    setQueueRevision: vi.fn(),
    setPage: vi.fn(),
    setPreview: vi.fn(),
  } as unknown as PaperWorkspace;
}

it('hides export controls on empty list, quick-selects supported pairs, and copies exported path', async () => {
  const emptyRender = render(<DownloadsPage model={makeModel([])} />);
  expect(screen.queryByRole('button', { name: '导出至 1Question 文件夹' })).toBeNull();
  emptyRender.unmount();

  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  const requests = vi.fn(async (url: string) => {
    if (url === '/api/catalog/subjects') return json({ subjects: [] });
    if (url === '/api/jobs') return json({ job: null });
    if (url === '/api/exports/question-folder') {
      return json({
        path: '/tmp/1Question-导入包-20261225-0320',
        folder_name: '1Question-导入包-20261225-0320',
        count: 2,
        paired_count: 1,
        total_bytes: 6 * MiB,
        warnings: [],
      });
    }
    return json({});
  });
  vi.stubGlobal('fetch', requests);

  const downloads = [
    {
      filename: '9709_s24_qp_12.pdf',
      path: '/tmp/9709_s24_qp_12.pdf',
      sha256: 'a',
      bytes: 4 * MiB,
      status: 'available',
    },
    {
      filename: '9709_s24_ms_12.pdf',
      path: '/tmp/9709_s24_ms_12.pdf',
      sha256: 'b',
      bytes: 2 * MiB,
      status: 'available',
    },
    {
      filename: '9702_s24_qp_22.pdf',
      path: '/tmp/9702_s24_qp_22.pdf',
      sha256: 'c',
      bytes: 3 * MiB,
      status: 'available',
    },
    {
      filename: '0580_s24_qp_12.pdf',
      path: '/tmp/0580_s24_qp_12.pdf',
      sha256: 'd',
      bytes: 2 * MiB,
      status: 'available',
    },
    {
      filename: '0580_s24_ms_12.pdf',
      path: '/tmp/0580_s24_ms_12.pdf',
      sha256: 'e',
      bytes: 2 * MiB,
      status: 'available',
    },
  ];

  render(<DownloadsPage model={makeModel(downloads)} />);

  const exportButton = screen.getByRole<HTMLButtonElement>('button', {
    name: '导出至 1Question 文件夹',
  });
  expect(exportButton.disabled).toBe(true);

  fireEvent.click(screen.getByRole('button', { name: /一键选齐可导入配对（1 对）/ }));
  expect(exportButton.disabled).toBe(false);
  const summary = screen.getByRole('status', { name: '导出预检摘要' });
  expect(summary.textContent).toContain('已选 2 / 100 份');
  expect(summary.textContent).toContain('成对 QP/MS：1 对');
  expect(summary.textContent).toContain('6.00 MiB / 240 MiB');

  fireEvent.click(exportButton);
  await screen.findByText('/tmp/1Question-导入包-20261225-0320');
  expect(screen.getByText(/已导出 1Question-导入包-20261225-0320/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '复制路径' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith('/tmp/1Question-导入包-20261225-0320'),
  );
  await screen.findByRole('button', { name: '已复制路径' });
});

it('blocks export in live preflight for unsupported subjects and oversize PDFs', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/catalog/subjects' ? json({ subjects: [] }) : json({ job: null }),
    ),
  );
  const downloads = [
    {
      filename: '0580_s24_qp_12.pdf',
      path: '/tmp/0580_s24_qp_12.pdf',
      sha256: 'a',
      bytes: 2 * MiB,
      status: 'available',
    },
    {
      filename: '9709_s24_qp_12.pdf',
      path: '/tmp/9709_s24_qp_12.pdf',
      sha256: 'b',
      bytes: 26 * MiB,
      status: 'available',
    },
  ];
  render(<DownloadsPage model={makeModel(downloads)} />);
  const exportButton = screen.getByRole<HTMLButtonElement>('button', {
    name: '导出至 1Question 文件夹',
  });

  fireEvent.click(screen.getByLabelText('合卷选择 0580_s24_qp_12.pdf'));
  expect(screen.getByText(/不支持科目：0580/)).toBeTruthy();
  expect(exportButton.disabled).toBe(true);

  fireEvent.click(screen.getByLabelText('合卷选择 0580_s24_qp_12.pdf'));
  fireEvent.click(screen.getByLabelText('合卷选择 9709_s24_qp_12.pdf'));
  expect(screen.getByText(/超过 25 MiB：9709_s24_qp_12.pdf/)).toBeTruthy();
  expect(exportButton.disabled).toBe(true);
});
