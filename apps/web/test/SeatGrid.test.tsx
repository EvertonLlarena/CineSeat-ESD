// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SeatMap } from '../src/api';

const seat = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
import { SeatGrid } from '../src/SeatGrid';

afterEach(cleanup);

function seatMap(): SeatMap {
  const rows = 'ABCDEFGHIJ'.split('').map((label) => ({
    label,
    seats: Array.from({ length: 12 }, (_, i) => ({ id: `${label}${i + 1}`, number: i + 1, status: 'AVAILABLE' as const })),
  }));
  rows[0]!.seats[0]!.status = 'SOLD' as never;
  rows[0]!.seats[1]!.status = 'HELD' as never;
  return { sessionId: 's', rows, counts: { AVAILABLE: 118, HELD: 1, SOLD: 1 } };
}

describe('SeatGrid', () => {
  it('renders all 120 seats with their state spelled out for screen readers', () => {
    render(<SeatGrid map={seatMap()} selected={[]} max={4} onToggle={() => undefined} />);
    expect(screen.getAllByRole('button')).toHaveLength(120);
    expect(seat('A1, vendido').disabled).toBe(true);
    expect(seat('A2, reservado').disabled).toBe(true);
    expect(seat('A3, disponível').disabled).toBe(false);
  });

  it('toggles an available seat', async () => {
    const onToggle = vi.fn();
    render(<SeatGrid map={seatMap()} selected={[]} max={4} onToggle={onToggle} />);
    await userEvent.click(seat('B7, disponível'));
    expect(onToggle).toHaveBeenCalledWith('B7');
  });

  it('blocks a fifth seat but still lets a selected one be removed', () => {
    render(<SeatGrid map={seatMap()} selected={['C1', 'C2', 'C3', 'C4']} max={4} onToggle={() => undefined} />);
    expect(seat('C5, disponível').disabled).toBe(true);
    const selected = seat('C1, selecionado');
    expect(selected.disabled).toBe(false);
    expect(selected.getAttribute('aria-pressed')).toBe('true');
  });
});
