// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { App } from './App';
import { resolveSubject } from './api';
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const subjects = [
  { code: '9709', name: '数学' },
  { code: '9702', name: 'Physics' },
];
const group = {
  id: '9709_s23_12',
  number: '12',
  files: [
    {
      id: '9709_s23_qp_12.pdf',
      filename: '9709_s23_qp_12.pdf',
      kind: 'qp',
      source_url: 'https://cie.fraft.cn/obj/Common/Fetch/redir/9709_s23_qp_12.pdf',
      source: 'frankcie',
    },
  ],
};
function baseline(url: RequestInfo | URL) {
  const u = String(url);
  return u === '/api/settings'
    ? response({ download_dir: '/test/papers', merge_folders: false })
    : u === '/api/favorites'
      ? response({ favorites: [] })
      : u === '/api/jobs'
        ? response({ job: null })
        : u.includes('/catalog/subjects')
          ? response({ subjects })
          : u.includes('/catalog/matrix')
            ? response({ rows: [] })
            : u.includes('/catalog/availability')
              ? response({
                  seasons: [{ season: 'Jun', status: 'available', file_count: 38 }],
                  latest_available_season: 'Jun',
                })
              : u.includes('/downloads')
                ? response({ downloads: [] })
                : response({ status: 'ok' });
}
async function choose() {
  fireEvent.click(await screen.findByText('数学'));
  fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '查找试卷' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
}
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => baseline(url)),
  );
});
afterEach(() => {
  cleanup();
  history.replaceState(null, '', '/');
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
describe('1Paper user-directed workflow', () => {
  it('resolves only real catalogue names or an explicit four-digit code', () => {
    expect(resolveSubject('9709', subjects)?.name).toBe('数学');
    expect(resolveSubject('Physics', subjects)?.code).toBe('9702');
    expect(resolveSubject('../secret', subjects)).toBe(null);
    expect(resolveSubject('9708', subjects)?.name).toBe('科目 9708');
  });
  it('confirms a real catalogue subject and availability without automatically searching', async () => {
    render(<App />);
    await choose();
    expect(screen.getByLabelText('年份')).toBeTruthy();
    expect((screen.getByLabelText('考季') as HTMLSelectElement).value).toBe('Jun');
    expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes('/api/search'))).toBe(
      false,
    );
  });
  it('shows actual groups without automatically opening PDF', async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/api/search') ? response({ groups: [group] }) : baseline(url),
    );
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
    await screen.findByText('Paper 12');
    expect(screen.queryByRole('dialog')).toBe(null);
    expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes('/preview/'))).toBe(false);
  });
  it('preserves a server failure rather than presenting false results', async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/api/search')
        ? response({ error: '题源连接超时' }, 502)
        : baseline(url),
    );
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '题源连接超时');
    expect(screen.queryByText('Paper 12')).toBe(null);
  });
});
describe('stale requests', () => {
  it('ignores search responses after year changes', async () => {
    let finish!: (r: Response) => void;
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/api/search')
        ? await new Promise<Response>((r) => {
            finish = r;
          })
        : baseline(url),
    );
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
    fireEvent.change(screen.getByLabelText('年份'), { target: { value: '2023' } });
    finish(response({ groups: [{ id: 'old', number: '99', files: [] }] }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '查找试卷' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(screen.queryByText('Paper 99')).toBe(null);
  });
  it('ignores a search after leaving the search page', async () => {
    let finish!: (r: Response) => void;
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/api/search')
        ? await new Promise<Response>((r) => {
            finish = r;
          })
        : baseline(url),
    );
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
    fireEvent.click(screen.getByRole('button', { name: '下载管理' }));
    finish(response({ groups: [{ id: 'old', number: '99', files: [] }] }));
    await screen.findByText('还没有新的下载记录。');
    fireEvent.click(screen.getByRole('button', { name: '找卷' }));
    expect(screen.queryByText('Paper 99')).toBe(null);
  });
  it('ignores a PDF response after the preview is closed', async () => {
    let finish!: (r: Response) => void;
    const makeUrl = vi.fn(() => 'blob:test');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: makeUrl, revokeObjectURL: vi.fn() }),
    );
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/api/search')
        ? response({ groups: [group] })
        : String(url).includes('/preview')
          ? await new Promise<Response>((r) => {
              finish = r;
            })
          : baseline(url),
    );
    render(<App />);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
    await screen.findByText('Paper 12');
    fireEvent.click(screen.getByRole('button', { name: /^预览题卷 / }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByLabelText('关闭预览'));
    finish(new Response('%PDF-test', { headers: { 'content-type': 'application/pdf' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBe(null));
    expect(makeUrl).not.toHaveBeenCalled();
  });
  it('ignores a late availability probe after the year changes', async () => {
    let finish!: (r: Response) => void;
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes('/availability') && !String(url).includes('year=2023')
        ? await new Promise<Response>((r) => {
            finish = r;
          })
        : baseline(url),
    );
    render(<App />);
    fireEvent.click(await screen.findByText('数学'));
    fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
    await screen.findByText(/正在核对 .* 年的三个考季/);
    fireEvent.change(screen.getByLabelText('年份'), { target: { value: '2023' } });
    await waitFor(() =>
      expect((screen.getByLabelText('考季') as HTMLSelectElement).value).toBe('Jun'),
    );
    finish(
      response({
        seasons: [{ season: 'Nov', status: 'available', file_count: 50 }],
        latest_available_season: 'Nov',
      }),
    );
    await waitFor(() =>
      expect((screen.getByLabelText('考季') as HTMLSelectElement).value).toBe('Jun'),
    );
    expect(screen.queryByRole('option', { name: /10–11 月/ })).toBe(null);
  });
});
it('confirms FrankCIE QP/MS provenance and destination before creating a queue', async () => {
  const files = ['qp', 'ms'].map((kind) => ({
    id: `9709_s23_${kind}_12.pdf`,
    filename: `9709_s23_${kind}_12.pdf`,
    kind,
    source_url: `https://cie.fraft.cn/obj/Common/Fetch/redir/9709_s23_${kind}_12.pdf`,
    source: 'frankcie',
    destination: '/test/papers/' + kind + '.pdf',
  }));
  let starts = 0;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).includes('/api/search'))
      return response({ groups: [{ id: 'pair', number: '12', files }] });
    if (String(url) === '/api/batch/selection') {
      expect(JSON.parse(String(init?.body)).ids).toEqual(files.map((f) => f.id));
      return response({
        token: 'selection',
        files,
        queries: [],
        complete: true,
        count: 2,
        save_directory: '/test/papers',
        merge_folders: false,
      });
    }
    if (String(url) === '/api/jobs' && init?.method === 'POST') {
      starts++;
      return response({ job: { id: 'j1' } });
    }
    return baseline(url);
  });
  render(<App />);
  await choose();
  fireEvent.click(screen.getByRole('button', { name: '查找试卷' }));
  await screen.findByText('Paper 12');
  fireEvent.click(screen.getByLabelText('选择 Paper 12 整套'));
  fireEvent.click(screen.getByRole('button', { name: '下载所选 2 个文件' }));
  await screen.findByRole('dialog', { name: '确认下载' });
  expect(starts).toBe(0);
  expect(screen.getAllByText(/· FrankCIE/)).toHaveLength(2);
  expect(screen.getAllByText('保存到：/test/papers').length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '开始下载 2 份' }));
  await screen.findByText('还没有新的下载记录。');
  expect(starts).toBe(1);
});

it('never labels an unknown season available or enables search without confirmed files', async () => {
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes('/availability')
      ? response({
          seasons: [{ season: 'Jun', status: 'unknown', file_count: 0, error: 'timeout' }],
          latest_available_season: null,
        })
      : baseline(url),
  );
  render(<App />);
  fireEvent.click(await screen.findByText('数学'));
  fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
  await screen.findByText(/5–6 月：未确认/);
  expect((screen.getByRole('button', { name: '查找试卷' }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});
it('offers an explicit directory retry without auto-searching after an upstream failure', async () => {
  let calls = 0;
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes('/catalog/subjects')
      ? ++calls === 1
        ? response({ error: '上游411' }, 502)
        : response({ subjects })
      : baseline(url),
  );
  render(<App />);
  await screen.findByText(/题源目录暂不可用：上游411/);
  fireEvent.click(screen.getByRole('button', { name: '重新读取目录' }));
  await screen.findByText('数学');
  expect(calls).toBe(2);
  expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes('/api/search'))).toBe(false);
});
it('shows a source-prefixed subject code only once in the selected query', async () => {
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes('/catalog/subjects')
      ? response({ subjects: [{ code: '0450', name: '0450 - 商学 (IGCSE)' }] })
      : baseline(url),
  );
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '商学 (IGCSE) 0450' }));
  fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '查找试卷' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect((screen.getByRole('textbox', { name: '科目名称或代码' }) as HTMLInputElement).value).toBe(
    '0450 · 商学 (IGCSE)',
  );
  expect(document.querySelector('.subject-confirmed')).toBeNull();
  expect((document.querySelector('.query-details') as HTMLDetailsElement).open).toBe(false);
});
it('keeps secondary save options available without a permanent path row', async () => {
  render(<App />);
  await choose();
  const options = document.querySelector('.search-options') as HTMLDetailsElement;
  expect(options.open).toBe(false);
  options.open = true;
  fireEvent.click(screen.getByRole('button', { name: '修改保存位置' }));
  expect(screen.getByRole('heading', { name: '设置' })).toBeTruthy();
});
it('offers the complete returned catalogue, including entries beyond the old 24-card limit', async () => {
  const catalogue = Array.from({ length: 43 }, (_, i) => ({
    code: String(9700 + i),
    name: 'Test subject ' + i,
  }));
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes('/catalog/subjects') ? response({ subjects: catalogue }) : baseline(url),
  );
  render(<App />);
  await screen.findByRole('button', { name: 'Test subject 42 9742' });
  expect(document.querySelectorAll('[data-subject-code]')).toHaveLength(43);
  fireEvent.change(screen.getByRole('textbox', { name: '科目名称或代码' }), {
    target: { value: 'Test subject' },
  });
  expect(document.querySelectorAll('[data-subject-code]')).toHaveLength(43);
  fireEvent.click(screen.getByRole('button', { name: 'Test subject 42 9742' }));
  fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
  await waitFor(() =>
    expect((screen.getByRole('button', { name: '查找试卷' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect(vi.mocked(fetch).mock.calls.some((c) => String(c[0]).includes('subject=9742'))).toBe(true);
});

it('uses only the matrix by default and contacts availability only after a mode switch', async () => {
  render(<App />);
  fireEvent.click(await screen.findByText('数学'));
  await screen.findByRole('table');
  const requests = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  expect(requests().filter((url) => url.includes('/catalog/matrix'))).toHaveLength(1);
  expect(requests().some((url) => url.includes('/catalog/availability'))).toBe(false);
  expect(screen.queryByLabelText('考季')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '按单季查找' }));
  await waitFor(() =>
    expect(requests().filter((url) => url.includes('/catalog/availability'))).toHaveLength(1),
  );
  expect(screen.queryByRole('table')).toBeNull();
});

const localGroup = {
  ...group,
  files: group.files.map((file) => ({
    ...file,
    id: 'local~' + file.id,
    source: 'local',
    source_url: '1product-local:sha256:' + '0'.repeat(64),
  })),
};
function mockLocalLibrary(groups: unknown[]) {
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url) === '/api/library/local' ? response({ source: 'local', groups }) : baseline(url),
  );
}
function openLocalLibrary() {
  const box = screen.getByText('本地试卷文件夹').closest('details')!;
  box.open = true;
  fireEvent.click(screen.getByRole('button', { name: '打开本地题库' }));
}

it('returns from the local library to the existing matrix without clearing its draft or querying again', async () => {
  mockLocalLibrary([localGroup]);
  render(<App />);
  fireEvent.click(await screen.findByText('数学'));
  await screen.findByRole('table');
  const matrix = screen.getByRole('heading', { name: /9709 · 年份/ });
  const year = screen.getByLabelText<HTMLInputElement>('目录起始年');
  const draft = String(Number(year.value) - 1);
  fireEvent.change(year, { target: { value: draft } });
  openLocalLibrary();
  const local = await screen.findByRole('heading', { name: '本地题库' });
  expect(document.activeElement).toBe(local);
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /选择 9709_s23_qp/ }));
  fireEvent.click(screen.getByRole('button', { name: '返回试卷矩阵' }));
  expect(screen.queryByRole('heading', { name: '本地题库' })).toBeNull();
  expect(document.activeElement).toBe(matrix);
  expect(screen.getByRole('table')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('目录起始年').value).toBe(draft);
  expect(
    vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/catalog/matrix')),
  ).toHaveLength(1);
  openLocalLibrary();
  expect(
    (await screen.findByRole<HTMLInputElement>('checkbox', { name: /选择 9709_s23_qp/ })).checked,
  ).toBe(false);
});

it('can close an empty local library without choosing a subject', async () => {
  mockLocalLibrary([]);
  render(<App />);
  await screen.findByRole('textbox', { name: '科目名称或代码' });
  openLocalLibrary();
  const back = await screen.findByRole('button', { name: '返回找卷' });
  expect(screen.getByRole('heading', { name: '未找到试卷' })).toBeTruthy();
  fireEvent.click(back);
  expect(screen.queryByRole('heading', { name: '本地题库' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '科目名称或代码' }));
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/catalog/matrix'))).toBe(
    false,
  );
});

it('opens local PDFs and submits merge-print even with FrankCIE unavailable', async () => {
  const pdf = () => new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } });
  const merge = vi.fn(() => pdf());
  const createUrl = vi.fn(() => 'blob:local');
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: createUrl,
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const path = String(url);
    if (path === '/api/catalog/subjects') return response({ error: 'FrankCIE 离线' }, 502);
    if (path === '/api/library/local') return response({ source: 'local', groups: [localGroup] });
    if (path === '/api/preview/local~9709_s23_qp_12.pdf') return pdf();
    if (path === '/api/exports/merge-save') return new Response(null, { status: 404 });
    if (path === '/api/exports/merge') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        filenames: ['9709_s23_qp_12.pdf'],
        order: 'qp_first',
      });
      return merge();
    }
    return baseline(url);
  });
  try {
    render(<App />);
    await screen.findByText(/题源目录暂不可用：FrankCIE 离线/);
    openLocalLibrary();
    fireEvent.click(await screen.findByRole('button', { name: /^预览题卷 / }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(createUrl).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('关闭预览'));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 9709_s23_qp_12.pdf' }));
    fireEvent.change(screen.getByLabelText('合卷顺序'), { target: { value: 'qp_first' } });
    fireEvent.click(screen.getByRole('button', { name: '合卷导出 PDF（1）' }));
    await waitFor(() => expect(anchor).toHaveBeenCalledTimes(1));
    expect(merge).toHaveBeenCalledTimes(1);
  } finally {
    anchor.mockRestore();
  }
});

it('removes a confirmed local file and its merge selection only after DELETE succeeds', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const name = localGroup.files[0].filename;
  let attempts = 0;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (url === '/api/library/local') return response({ groups: [localGroup] });
    if (url === '/api/library/local/' + name && init?.method === 'DELETE') {
      return ++attempts === 1 ? response({ error: '文件占用' }, 409) : response({ deleted: name });
    }
    return baseline(url);
  });
  try {
    render(<App />);
    await screen.findByText('数学');
    openLocalLibrary();
    const remove = await screen.findByRole('button', { name: '移除 ' + name });
    fireEvent.click(screen.getByLabelText('选择 ' + name));
    fireEvent.click(remove);
    expect(attempts).toBe(0);
    fireEvent.click(remove);
    await screen.findByText('文件占用');
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole('button', { name: '移除 ' + name })).toBeNull());
    expect(screen.getByRole('button', { name: '合卷导出 PDF（0）' })).toHaveProperty(
      'disabled',
      true,
    );
  } finally {
    confirm.mockRestore();
  }
});

it('filters downloads, verifies files, opens Finder and shows queue history without duplicate initial reads', async () => {
  const filename = '9709_s23_ms_12.pdf',
    path = '/test/' + filename;
  const record = { filename, path, id: filename, sha256: 'hash', status: 'available' };
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (url === '/api/exports/question-folder')
      return response({
        path: '/test/export',
        count: 1,
        paired_count: 0,
        warnings: ['缺少对应 QP'],
      });
    if (url === '/api/preferences/open-directory') return response({ opened: true });
    if (url === '/api/downloads') return response({ downloads: [record] });
    if (url === '/api/downloads?verify=true')
      return response({ downloads: [{ ...record, status: 'changed' }] });
    const job = {
      id: 'J1',
      status: 'completed',
      total: 1,
      completed: 1,
      failed: 0,
      cancelled: 0,
      items: [],
    };
    if (url === '/api/jobs') return response({ job });
    if (url === '/api/jobs/history') return response({ jobs: [job] });
    if (url === '/api/legacy/history') return response({ history: [] });
    return baseline(url);
  });
  history.replaceState(null, '', '/#/downloads');
  render(<App />);
  await screen.findByText(filename);
  await screen.findByText('已完成');
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/downloads')).toHaveLength(1);
  const filter = screen.getByRole('searchbox');
  fireEvent.change(filter, { target: { value: 'Physics' } });
  expect(screen.queryByText(filename)).toBeNull();
  fireEvent.change(filter, { target: { value: '数学' } });
  fireEvent.click(await screen.findByLabelText('在 Finder 中显示 ' + filename));
  expect(fetch).toHaveBeenCalledWith(
    '/api/downloads/open-file',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ path }) }),
  );
  fireEvent.click(screen.getByLabelText('合卷选择 ' + filename));
  expect(screen.getByRole('button', { name: '合卷导出 PDF（1）' })).toHaveProperty(
    'disabled',
    false,
  );
  fireEvent.click(screen.getByText('导出至 1Question 文件夹'));
  await screen.findByText('/test/export');
  expect(screen.getByText('缺少对应 QP')).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith(
    '/api/exports/question-folder',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ filenames: [filename] }) }),
  );
  fireEvent.click(screen.getByText('在 Finder 中打开'));
  expect(fetch).toHaveBeenCalledWith(
    '/api/preferences/open-directory',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ path: '/test/export' }) }),
  );
  fireEvent.click(screen.getByText('核验完整性'));
  await screen.findByText('本地文件与原校验值不一致');
  expect(screen.queryByText('导出至 1Question 文件夹')).toBeNull();
  expect(screen.getByLabelText('预览 ' + filename)).toHaveProperty('disabled', true);
  expect(screen.getByRole('button', { name: '合卷导出 PDF（0）' })).toHaveProperty(
    'disabled',
    true,
  );
  fireEvent.click(screen.getByText('队列历史'));
  await screen.findByText('J1');
});

it('keeps the exact preview failure and retry inside the dialog, then opens the downloaded PDF', async () => {
  const filename = '9709_s23_ms_12.pdf';
  let tries = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: () => 'blob:retried',
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (url === '/api/downloads')
      return response({
        downloads: [{ id: filename, filename, path: '/test/' + filename, status: 'available' }],
      });
    if (url === '/api/preview/' + filename)
      return ++tries === 1 ? response({ error: '原卷读取超时' }, 502) : new Response('%PDF-');
    return baseline(url);
  });
  history.replaceState(null, '', '/#/downloads');
  render(<App />);
  fireEvent.click(await screen.findByLabelText('预览 ' + filename));
  const error = await screen.findByText('原卷读取超时');
  expect(error.closest('[role=dialog]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试预览' }));
  expect((await screen.findByTitle(filename)).getAttribute('src')).toBe('blob:retried');
  expect(tries).toBe(2);
});
