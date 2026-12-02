import { Counter, Histogram, type Registry } from '@cineseat/service-kit';

export interface ReservationMetrics {
  outcomes: Counter;
  releaseDelay: Histogram;
}

export function createMetrics(registry: Registry): ReservationMetrics {
  return {
    outcomes: new Counter({
      name: 'reservations_total',
      help: 'Reservation operations by outcome',
      labelNames: ['outcome'],
      registers: [registry],
    }),
    // Criterion 4: how long after its deadline an abandoned hold is released.
    releaseDelay: new Histogram({
      name: 'seat_release_delay_seconds',
      help: 'Time between a hold expiring and its seats being released',
      buckets: [0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 30],
      registers: [registry],
    }),
  };
}
