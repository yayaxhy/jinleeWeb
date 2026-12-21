BEGIN;
SET LOCAL lock_timeout='5s';

-- Existing listings and previously issued grants keep the original policy.
ALTER TABLE "PointShopItem" ADD COLUMN "allowAllUsers" boolean NOT NULL DEFAULT false;
ALTER TABLE "PointShopGrant" ADD COLUMN "budgetExempt" boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT "PointShopGrant_budget_exempt_no_hold" CHECK (NOT "budgetExempt" OR "subsidyHold" = 0);

COMMIT;
