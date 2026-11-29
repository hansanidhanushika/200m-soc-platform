import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui';
import { get, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import Uptime from './Uptime';

vi.mock('../lib/api', () => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../lib/auth', () => ({ useAuth: vi.fn() }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const firstOfMonth = new Date().toISOString().slice(0, 7) + '-01';
const monitor = {
  id: 'site', name: 'SOC website', url: 'https://example.com', method: 'HEAD', status: 'up',
  last_checked_at: null, consecutive_failures: 0, tags: [], created_at: '2020-01-01T00:00:00Z',
};

function renderUptime() {
  vi.mocked(useAuth).mockReturnValue({ can: () => true } as unknown as ReturnType<typeof useAuth>);
  vi.mocked(get).mockImplementation(async (path) => {
    if (path === '/api/uptime/monitors') return { items: [monitor], total: 1 };
    if (path.endsWith('/history')) return [{ day: firstOfMonth, checks: 12, down: 1, degraded: 0, avg_response_time_ms: 90 }];
    if (path.endsWith('/checks')) return { items: [], total: 0 };
    if (path.endsWith('/site')) return monitor;
    return {};
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ToastProvider><Uptime /></ToastProvider></QueryClientProvider>);
}

it('tests the current monitor settings without saving and clears stale results on edits', async () => {
  vi.mocked(post).mockResolvedValue({ status: 'up', status_code: 200, response_time_ms: 73, error: null });
  renderUptime();
  fireEvent.click(screen.getByRole('button', { name: 'Add monitor' }));
  const url = screen.getByRole('textbox', { name: 'URL' });
  fireEvent.change(url, { target: { value: 'https://example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
  await screen.findByText('HTTP 200');
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith('/api/uptime/test', {
    url: 'https://example.com', method: 'HEAD', expected_status: 200, timeout_seconds: 10,
  });
  fireEvent.change(url, { target: { value: 'https://example.org' } });
  expect(screen.queryByText('HTTP 200')).toBeNull();
});

it('selects a day with downtime and filters its detailed checks', async () => {
  renderUptime();
  fireEvent.click(await screen.findByText('SOC website'));
  const day = await screen.findByRole('button', { name: firstOfMonth + ': Downtime observed' });
  expect(day.textContent).toBe('');
  expect(screen.getByRole('dialog').classList.contains('drawer-wide')).toBe(true);
  expect(screen.getByRole('region', { name: 'Previous months' })).toBeTruthy();
  fireEvent.click(day);
  await screen.findByText(/1 failed of 12 checks/);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Failed checks only' }));
  expect(get).toHaveBeenCalledWith('/api/uptime/monitors/site/checks', {
    page: 1, limit: 50, day: firstOfMonth, failures_only: true,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Show recent checks' }));
  expect(await screen.findByRole('heading', { name: 'Recent checks' })).toBeTruthy();
});
