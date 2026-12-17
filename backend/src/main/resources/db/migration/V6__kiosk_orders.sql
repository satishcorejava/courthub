-- Self-order kiosk: orders tapped in by customers on a screen at the business. They are held (payment_status
-- 'awaiting', so kitchens don't see them) until the cashier takes payment, and expire like unpaid online orders.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_source_check;
ALTER TABLE orders ADD CONSTRAINT orders_source_check CHECK (source IN ('online', 'counter', 'kiosk'));
