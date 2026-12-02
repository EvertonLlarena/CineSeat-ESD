import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type SeatMap, type SeatStatus } from './api';

export type LiveMode = 'connecting' | 'live' | 'polling';

interface SeatChange {
  seatIds: string[];
  status: SeatStatus;
}

function applyChange(map: SeatMap, change: SeatChange): SeatMap {
  const counts = { ...map.counts };
  const rows = map.rows.map((row) => ({
    ...row,
    seats: row.seats.map((seat) => {
      if (!change.seatIds.includes(seat.id) || seat.status === change.status) return seat;
      counts[seat.status] -= 1;
      counts[change.status] += 1;
      return { ...seat, status: change.status };
    }),
  }));
  return { ...map, rows, counts };
}

/**
 * Loads the seat map and keeps it current through Server-Sent Events (ADR-007).
 * If the stream fails, it polls every 3 seconds until the stream comes back.
 */
export function useLiveSeatMap(sessionId: string) {
  const [map, setMap] = useState<SeatMap>();
  const [error, setError] = useState<string>();
  const [mode, setMode] = useState<LiveMode>('connecting');
  const pollTimer = useRef<ReturnType<typeof setInterval>>(undefined);

  const reload = useCallback(async () => {
    try {
      setMap((await api<SeatMap>(`/api/catalog/sessions/${sessionId}/seat-map`)).data);
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [sessionId]);

  useEffect(() => {
    void reload();
    const startPolling = () => {
      setMode('polling');
      pollTimer.current ??= setInterval(() => void reload(), 3000);
    };
    const stopPolling = () => {
      clearInterval(pollTimer.current);
      pollTimer.current = undefined;
    };

    if (typeof EventSource === 'undefined') {
      startPolling();
      return stopPolling;
    }
    const source = new EventSource(`/api/catalog/sessions/${sessionId}/events`);
    source.onopen = () => {
      stopPolling();
      setMode('live');
      void reload(); // catch up on anything missed while disconnected
    };
    source.addEventListener('seats', (event) => {
      const change = JSON.parse((event as MessageEvent<string>).data) as SeatChange;
      setMap((current) => (current ? applyChange(current, change) : current));
    });
    source.onerror = () => startPolling();
    return () => {
      source.close();
      stopPolling();
    };
  }, [sessionId, reload]);

  return { map, error, mode, reload };
}
