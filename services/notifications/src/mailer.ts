import type { ReservationCancelled, ReservationConfirmed } from '@cineseat/contracts';
import nodemailer from 'nodemailer';

export interface Mailer {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

export function smtpMailer(url: string, from = 'CineSeat <nao-responda@cineseat.local>'): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
  };
}

const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const REASONS: Record<ReservationCancelled['reason'], string> = {
  expired: 'o prazo de 5 minutos para pagamento terminou',
  payment_declined: 'o pagamento foi recusado',
  payment_voided: 'não foi possível confirmar o pagamento, que foi cancelado sem cobrança',
};

export function composeEmail(event: ReservationConfirmed | ReservationCancelled) {
  const seats = event.seatIds.join(', ');
  if (event.type === 'reservation.confirmed') {
    return {
      to: event.userEmail,
      subject: `Reserva confirmada: assentos ${seats}`,
      text: `Olá, ${event.userName}!\n\nSua compra foi confirmada.\nAssentos: ${seats}\nValor: ${money(event.amountCents)}\nReserva: ${event.reservationId}\n\nBom filme!`,
    };
  }
  return {
    to: event.userEmail,
    subject: `Reserva cancelada: assentos ${seats}`,
    text: `Olá, ${event.userName}.\n\nSua reserva dos assentos ${seats} foi cancelada porque ${REASONS[event.reason]}.\nOs assentos voltaram a ficar disponíveis.\nReserva: ${event.reservationId}`,
  };
}
