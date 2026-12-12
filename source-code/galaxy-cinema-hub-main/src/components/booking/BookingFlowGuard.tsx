import React, { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { useAuth, useBooking } from "@/contexts/AppContext";
import { BookingService } from "@/services/booking.service";

import { queueSeatChange, releaseSeats } from "@/services/seat-hold";
import { toast } from "@/hooks/use-toast";

const isBookingPath = (path: string) => path.startsWith("/booking");
// Do NOT cancel pending booking when leaving from the success or failed page
// (backend has already handled the booking status at that point)
const isBookingTerminalPath = (path: string) =>
  path === "/booking/success" || path === "/booking/failed";

const BookingFlowGuard: React.FC = () => {
  const location = useLocation();
  const { user } = useAuth();
  const { selectedShowtime, clearBooking } = useBooking();
  const previousPathRef = useRef(location.pathname);

  useEffect(() => {
    const previousPath = previousPathRef.current;
    const currentPath = location.pathname;
    previousPathRef.current = currentPath;

    const hasLeftBookingFlow =
      isBookingPath(previousPath) &&
      !isBookingPath(currentPath) &&
      !isBookingTerminalPath(previousPath);

    if (!hasLeftBookingFlow) {
      return;
    }

    const userId = user?.id;
    const showtimeId = selectedShowtime?.id;

    clearBooking();
    if (!userId || !showtimeId) return;

    void queueSeatChange(async () => {
      try {
        await releaseSeats(String(showtimeId));
      } finally {
        const existing = await BookingService.getBookingByUserAndShowtime(userId, showtimeId);
        if (existing.success && existing.data?.status === "Pending") {
          await BookingService.cancel(String(existing.data.id));
        }
      }
    }).catch(() => {
      toast({ title: "Chưa xác nhận trả ghế", description: "Vui lòng kiểm tra lại sơ đồ ghế.", variant: "destructive" });
    });
  }, [location.pathname, user?.id, selectedShowtime?.id, clearBooking]);

  return null;
};

export default BookingFlowGuard;
