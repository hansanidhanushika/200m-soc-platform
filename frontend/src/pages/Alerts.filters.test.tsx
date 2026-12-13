import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Alerts from './Alerts';
import { get } from '../lib/api';

vi.mock('../lib/auth', () => ({ useAuth: () => ({ me: { id: 'analyst' }, can: () => false }) }));
vi.mock('../lib/api', async (original) => ({
  ...await original<typeof import('../lib/api')>(),
  get: vi.fn(),
}));
afterEach(cleanup);

it('preserves host scope and all severities when selecting a status', async () => {
  vi.mocked(get).mockResolvedValue({ items: [], total: 0 });
  render(<MemoryRouter initialEntries={['/app/alerts?host=sensor']}><QueryClientProvider client={new QueryClient()}><Alerts /></QueryClientProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Show all severities' }));
  fireEvent.click(screen.getByRole('button', { name: 'New', exact: true }));
  expect(screen.getByRole('button', { name: 'All severities' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'New' }).getAttribute('aria-pressed')).toBe('true');
  await waitFor(() => expect(get).toHaveBeenCalledWith('/api/alerts', expect.objectContaining({ severity: [], status: ['new'], host: 'sensor' })));
});
