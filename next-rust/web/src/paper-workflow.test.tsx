// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PaperFile } from './api';
import { PaperMatrix } from './PaperMatrix';
import { PaperReader } from './PaperReader';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function pdf(name: string, kind: string): PaperFile {
  return { id: name, filename: name, source_url: '', kind };
}
const json = (value: unknown) => new Response(JSON.stringify(value));

it('requires an explicit directory year apply, matches real components, and batches only the selected years and file types', async () => {
  const year = new Date().getFullYear();
  const old = pdf('old.pdf', 'qp');
  const current = pdf('current.pdf', 'qp');
  const scheme = pdf('scheme.pdf', 'ms');
  const invalid = pdf('invalid.pdf', 'qp');
  const rows = [
    {
      year,
      season: 'Jun',
      status: 'available',
      groups: [
        { id: 'today', number: '22', files: [current, scheme] },
        { id: 'no', number: '2misc', files: [invalid] },
        { id: 'no2', number: '220', files: [invalid] },
      ],
    },
    {
      year: year - 1,
      season: 'Nov',
      status: 'available',
      groups: [{ id: 'older', number: '2', files: [old] }],
    },
  ];
  const requests = vi.fn(async () => json({ rows }));
  vi.stubGlobal('fetch', requests);
  const download = vi.fn();
  render(
    <PaperMatrix
      subject={{ code: '9702', name: 'Physics' }}
      onDownload={download}
      onPreview={vi.fn()}
      busy={false}
    />,
  );
  await screen.findByRole('button', { name: `${year} Jun Paper 2 QP MS` });
  fireEvent.change(screen.getByLabelText('目录起始年'), { target: { value: year - 1 } });
  expect(requests).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '应用年份' }));
  await screen.findByRole('button', { name: `${year} Jun Paper 2 QP MS` });
  expect(requests).toHaveBeenLastCalledWith(
    `/api/catalog/matrix?subject=9702&years=${year - 1}..${year}`,
    expect.anything(),
  );
  fireEvent.click(screen.getByRole('button', { name: '批选 Paper 2' }));
  expect(screen.getByRole('button', { name: '核对 3 份下载' })).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('批选起始年'), { target: { value: year } });
  fireEvent.click(screen.getByLabelText('MS', { selector: 'input' }));
  fireEvent.click(screen.getByRole('button', { name: '核对 1 份下载' }));
  expect(download.mock.calls).toEqual([[[current.id]]]);
});

it('uses same-season lookup after local matching and never replaces the main QP iframe', async () => {
  const qp = pdf('9702_s24_qp_22.pdf', 'qp');
  const ms = pdf('9702_s24_ms_22.pdf', 'ms');
  const gt = pdf('9702_s24_gt.pdf', 'gt');
  const er = pdf('9702_s24_er.pdf', 'er');
  const endpoint = '/api/preview/' + qp.id + '/companions';
  const requests = vi.fn(async (url: string) => {
    if (url === endpoint) return json({ ms });
    if (url === endpoint + '?lookup=true') return json({ gt, er });
    return new Response('fixture');
  });
  vi.stubGlobal('fetch', requests);
  vi.stubGlobal('URL', class extends URL {});
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:companion'), revokeObjectURL: vi.fn() });
  render(<PaperReader file={qp} initialUrl="blob:question" />);
  const same = screen.getByTitle(qp.filename);
  for (const [name, file] of [
    ['并排对照 MS', ms],
    ['查看分数线 (GT)', gt],
    ['查看考官报告 (ER)', er],
  ] as const) {
    const button = await screen.findByRole('button', { name });
    await vi.waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await screen.findByTitle(file.filename);
    expect(screen.getByTitle(qp.filename)).toBe(same);
  }
  fireEvent.click(screen.getByRole('button', { name: '单页预览' }));
  expect(screen.getByTitle(qp.filename)).toBe(same);
  expect(same.getAttribute('src')).toBe('blob:question');
  expect(requests.mock.calls.map(([url]) => url).slice(0, 2)).toEqual([
    endpoint,
    endpoint + '?lookup=true',
  ]);
});

it('downloads the merge-save URL without requesting a blob or repeating failed export requests', async () => {
  const { MergePrint } = await import('./MergePrint');
  const requests = vi
    .fn()
    .mockResolvedValueOnce(json({ download_url: '/api/exports/merge/123' }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: '合卷不可用' }), { status: 500 }));
  vi.stubGlobal('fetch', requests);
  const anchors: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchors.push(this.pathname);
  });
  try {
    render(<MergePrint filenames={['a.pdf']} />);
    const button = screen.getByRole('button', { name: '合卷导出 PDF（1）' });
    fireEvent.click(button);
    await waitFor(() => expect(anchors).toEqual(['/api/exports/merge/123']));
    fireEvent.click(button);
    await screen.findByText('合卷不可用');
    expect(requests.mock.calls.map(([url]) => url)).toEqual([
      '/api/exports/merge-save',
      '/api/exports/merge-save',
    ]);
  } finally {
    click.mockRestore();
  }
});

it('keeps supplementary kinds and 0x papers in a distinct cell and scrolls to its variants', async () => {
  const extra = ['ci', 'in', 'ir', 'sr'];
  const groups = [
    { id: 'main', number: '22', files: ['qp', ...extra].map((k) => pdf(k + '.pdf', k)) },
    { id: 'zero', number: '02', files: [pdf('zero.pdf', 'ms')] },
    { id: 'gt', number: '', files: [pdf('gt.pdf', 'gt')] },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => json({ rows: [{ year: 2025, season: 'Jun', status: 'available', groups }] })),
  );
  const scroll = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  const download = vi.fn();
  try {
    render(
      <PaperMatrix
        subject={{ code: '9702', name: 'Physics' }}
        onPreview={vi.fn()}
        onDownload={download}
        busy={false}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: '2025 Jun 附加 MS CI IN IR SR' }));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
    fireEvent.click(screen.getByRole('button', { name: '下载本格全部原件' }));
    expect(download).toHaveBeenCalledWith([...extra.map((k) => k + '.pdf'), 'zero.pdf']);
    expect(screen.getByRole('button', { name: '2025 Jun Paper 2 QP' })).toBeTruthy();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});
