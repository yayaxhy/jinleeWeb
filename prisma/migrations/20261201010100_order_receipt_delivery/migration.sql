BEGIN;

CREATE TABLE "OrderReceiptDelivery" (
    "orderId" TEXT NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "recipientId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "attemptedAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3) DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "claimToken" TEXT,
    "messageId" TEXT,
    PRIMARY KEY ("orderId", "recipientId", "position")
);
CREATE INDEX "OrderReceiptDelivery_nextAttemptAt_orderId_idx"
ON "OrderReceiptDelivery"("nextAttemptAt", "orderId");

COMMIT;
