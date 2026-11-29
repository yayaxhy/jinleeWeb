CREATE TABLE "WithdrawalForfeiture" (
    "withdrawalId" TEXT NOT NULL,
    "ownerDiscordId" TEXT,
    "amount" DECIMAL(19,4) NOT NULL,
    "reason" TEXT NOT NULL,
    "operatorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WithdrawalForfeiture_pkey" PRIMARY KEY ("withdrawalId"),
    CONSTRAINT "WithdrawalForfeiture_positive_amount" CHECK ("amount" > 0),
    CONSTRAINT "WithdrawalForfeiture_reason_length" CHECK (char_length(btrim("reason")) BETWEEN 1 AND 500)
);

CREATE INDEX "WithdrawalForfeiture_createdAt_idx" ON "WithdrawalForfeiture"("createdAt");
CREATE INDEX "WithdrawalForfeiture_ownerDiscordId_createdAt_idx" ON "WithdrawalForfeiture"("ownerDiscordId", "createdAt");

ALTER TABLE "WithdrawalForfeiture" ADD CONSTRAINT "WithdrawalForfeiture_withdrawalId_fkey"
    FOREIGN KEY ("withdrawalId") REFERENCES "Withdraw"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
