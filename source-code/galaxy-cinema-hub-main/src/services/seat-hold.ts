import { apiCall, API_ENDPOINTS } from "@/lib/api";

// Preserve click/exit/re-entry order even when requests overlap.
let pending: Promise<unknown> = Promise.resolve();

export function queueSeatChange<T>(change: () => Promise<T>): Promise<T> {
  const result = pending.then(change);
  pending = result.catch(() => undefined);
  return result;
}

export function releaseSeats(showtimeId: string, seatIds?: number[]) {
  return apiCall(API_ENDPOINTS.SHOWTIME_RELEASE_SEATS(Number(showtimeId)), {
    method: "POST",
    body: JSON.stringify(seatIds ? { seat_ids: seatIds } : {}),
  });
}
