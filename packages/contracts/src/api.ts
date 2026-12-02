import { z } from 'zod';

/** Seats are named by row letter and number, from A1 to J12. */
export const SEAT_ID_PATTERN = /^[A-J](?:[1-9]|1[0-2])$/;
export const MAX_SEATS_PER_RESERVATION = 4;

export const SeatId = z.string().regex(SEAT_ID_PATTERN, 'invalid seat id');

export const RegisterRequest = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128),
});

export const LoginRequest = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
});

export const TokenResponse = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
});

export const CreateReservationRequest = z.object({
  sessionId: z.uuid(),
  seatIds: z
    .array(SeatId)
    .min(1)
    .max(MAX_SEATS_PER_RESERVATION)
    .refine((ids) => new Set(ids).size === ids.length, 'seat ids must be unique'),
});

export const ReservationStatus = z.enum(['HELD', 'PAYMENT_PENDING', 'CONFIRMED', 'RELEASED']);

export const SeatStatus = z.enum(['AVAILABLE', 'HELD', 'SOLD']);

export const ErrorResponse = z.object({
  error: z.string(),
  message: z.string().optional(),
});

export type RegisterRequest = z.infer<typeof RegisterRequest>;
export type LoginRequest = z.infer<typeof LoginRequest>;
export type TokenResponse = z.infer<typeof TokenResponse>;
export type CreateReservationRequest = z.infer<typeof CreateReservationRequest>;
export type ReservationStatus = z.infer<typeof ReservationStatus>;
export type SeatStatus = z.infer<typeof SeatStatus>;
