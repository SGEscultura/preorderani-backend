-- Profile fields
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "farming_experience" VARCHAR(100);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "about_farm" TEXT;

-- Harvest image
ALTER TABLE "harvests" ADD COLUMN IF NOT EXISTS "harvest_image_url" TEXT;

-- Invoice breakdown
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "total_amount" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "downpayment_due" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "remaining_balance" DECIMAL(10,2) NOT NULL DEFAULT 0;

-- Reviews
CREATE TABLE IF NOT EXISTS "reviews" (
  "review_id" SERIAL NOT NULL,
  "pre_order_id" INTEGER NOT NULL,
  "consumer_id" INTEGER NOT NULL,
  "farmer_id" INTEGER NOT NULL,
  "harvest_id" INTEGER NOT NULL,
  "rating" INTEGER NOT NULL,
  "comment" TEXT,
  "created_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reviews_pkey" PRIMARY KEY ("review_id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "reviews_pre_order_id_key" ON "reviews"("pre_order_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reviews_pre_order_id_fkey') THEN
    ALTER TABLE "reviews" ADD CONSTRAINT "reviews_pre_order_id_fkey"
      FOREIGN KEY ("pre_order_id") REFERENCES "pre_orders"("pre_order_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reviews_consumer_id_fkey') THEN
    ALTER TABLE "reviews" ADD CONSTRAINT "reviews_consumer_id_fkey"
      FOREIGN KEY ("consumer_id") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reviews_farmer_id_fkey') THEN
    ALTER TABLE "reviews" ADD CONSTRAINT "reviews_farmer_id_fkey"
      FOREIGN KEY ("farmer_id") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reviews_harvest_id_fkey') THEN
    ALTER TABLE "reviews" ADD CONSTRAINT "reviews_harvest_id_fkey"
      FOREIGN KEY ("harvest_id") REFERENCES "harvests"("harvest_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;