import type { SeatMap, SeatStatus } from './api';

const LABEL: Record<SeatStatus, string> = { AVAILABLE: 'disponível', HELD: 'reservado', SOLD: 'vendido' };
const AISLE_AFTER = 6;

interface Props {
  map: SeatMap;
  selected: string[];
  max: number;
  disabled?: boolean;
  onToggle(seatId: string): void;
}

/** The room, seen from the screen. Each seat is a toggle button with its state spelled out. */
export function SeatGrid({ map, selected, max, disabled, onToggle }: Props) {
  const full = selected.length >= max;
  return (
    <div className="room">
      <div className="screen" aria-hidden="true">
        <span>TELA</span>
      </div>
      <div className="seat-rows" role="group" aria-label="Mapa de assentos">
        {map.rows.map((row) => (
          <div className="seat-row" key={row.label}>
            <span className="row-label" aria-hidden="true">
              {row.label}
            </span>
            {row.seats.map((seat) => {
              const isSelected = selected.includes(seat.id);
              const unavailable = seat.status !== 'AVAILABLE' && !isSelected;
              return (
                <button
                  key={seat.id}
                  type="button"
                  className={`seat seat-${isSelected ? 'selected' : seat.status.toLowerCase()}${seat.number === AISLE_AFTER ? ' seat-aisle' : ''}`}
                  aria-pressed={isSelected}
                  aria-label={`${seat.id}, ${isSelected ? 'selecionado' : LABEL[seat.status]}`}
                  disabled={disabled || unavailable || (full && !isSelected)}
                  onClick={() => onToggle(seat.id)}
                >
                  <span aria-hidden="true">{seat.number}</span>
                </button>
              );
            })}
            <span className="row-label" aria-hidden="true">
              {row.label}
            </span>
          </div>
        ))}
      </div>
      <ul className="legend" aria-label="Legenda">
        <li><span className="swatch seat-available" /> Disponível ({map.counts.AVAILABLE})</li>
        <li><span className="swatch seat-selected" /> Sua seleção</li>
        <li><span className="swatch seat-held" /> Reservado ({map.counts.HELD})</li>
        <li><span className="swatch seat-sold" /> Vendido ({map.counts.SOLD})</li>
      </ul>
    </div>
  );
}
