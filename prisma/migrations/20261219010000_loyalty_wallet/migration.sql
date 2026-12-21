-- Schema and legacy asset archive. Do not launch the clients until the
-- opening snapshot has been posted with the old workers stopped.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL TIME ZONE 'UTC';

-- Stop both clients before cutover. No legacy amount is copied into an
-- existing DLM account. Reject unidentified or inconsistent funds first.
LOCK TABLE "DlmUser","Member","LoyaltyPoint","PEIWAN","DetachedDiscordAccount",
  "AccountBinding","AccountOwnership" IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='"Member"'::regclass
                 AND tgname='member_retired_identity_guard' AND tgenabled IN ('O','A')) THEN
    RAISE EXCEPTION 'member_registration_guard_missing';
  END IF;
  IF EXISTS (SELECT 1 FROM "DlmUser" WHERE "totalBalance" <> income + recharge)
    OR EXISTS (
      SELECT 1 FROM "Member" m
      LEFT JOIN "DetachedDiscordAccount" a ON a."memberKey"=m."discordUserId"
      LEFT JOIN "DlmUser" d ON d."discordUserId"=m."discordUserId" OR (d."discordUserId" IS NULL AND d."dlmId"=a."ownerDlmId")
      LEFT JOIN "LoyaltyPoint" l ON l."discordUserId"=m."discordUserId"
      WHERE (m.income,m.recharge,m."totalBalance",m."totalSpent") IS DISTINCT FROM
            (coalesce(d.income,0),coalesce(d.recharge,0),coalesce(d."totalBalance",0),coalesce(d."totalSpent",0))
         OR (d."dlmId" IS NULL AND coalesce(l.points,0)<>0)
         OR (a."memberKey" IS NOT NULL AND d."discordUserId" IS NOT NULL)
    ) THEN RAISE EXCEPTION 'wallet_preflight_mismatch';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Member" m
    LEFT JOIN "DetachedDiscordAccount" a ON a."memberKey"=m."discordUserId"
    LEFT JOIN "DlmUser" d ON d."discordUserId"=m."discordUserId" OR (d."discordUserId" IS NULL AND d."dlmId"=a."ownerDlmId")
    LEFT JOIN "AccountBinding" b ON b.provider='DISCORD' AND b."providerUserId"=m."discordUserId"
    WHERE (b.id IS NOT NULL AND b."dlmId" IS DISTINCT FROM d."dlmId")
       OR (d."dlmId" IS NULL AND (
         a."memberKey" IS NOT NULL OR m."discordUserId" !~ '^[0-9]{17,20}$'
         OR EXISTS (SELECT 1 FROM "AccountOwnership" o WHERE o."identityKind"='DISCORD' AND o."identityKey"=m."discordUserId")
       ))
    UNION ALL
    SELECT 1 FROM "DetachedDiscordAccount" a
    LEFT JOIN "DlmUser" d ON d."dlmId"=a."ownerDlmId"
    LEFT JOIN "Member" m ON m."discordUserId"=a."memberKey"
    WHERE a."memberKey" NOT LIKE 'detached:%' OR m."discordUserId" IS NULL OR d."dlmId" IS NULL OR d."discordUserId" IS NOT NULL
    UNION ALL
    SELECT 1 FROM "AccountBinding" b JOIN "DlmUser" d ON b."dlmId"=d."dlmId"
    WHERE b.provider='DISCORD' AND b."providerUserId" IS DISTINCT FROM d."discordUserId"
  ) THEN RAISE EXCEPTION 'member_identity_preflight_mismatch';
  END IF;
END $$;

-- Match the existing 28-character lowercase identifier format. A collision
-- must abort the transaction instead of reassigning an existing profile.
CREATE FUNCTION public.new_profile_dlm_id() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT 'dlmc' || right(replace(pg_catalog.gen_random_uuid()::text,'-',''),24)
$$;

-- No cascading references: the cutover evidence survives later rebinding,
-- identity consolidation and deletion of a retired Discord membership.
CREATE TABLE "LegacyMemberAssetSnapshot" (
  "memberKey" text PRIMARY KEY, "dlmId" text, "pointsDlmId" text,
  "profileDlmId" text NOT NULL UNIQUE,
  income decimal(19,4) NOT NULL, recharge decimal(19,4) NOT NULL,
  "totalBalance" decimal(19,4) NOT NULL, "totalSpent" decimal(19,4) NOT NULL,
  points decimal(19,4), "peiwanId" integer, "peiwanBalance" decimal(19,4), "dlmPoints" decimal(19,4),
  "capturedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "LegacyMemberAssetSnapshot" ("memberKey","dlmId","pointsDlmId",income,recharge,"totalBalance","totalSpent",points,"peiwanId","peiwanBalance","dlmPoints","profileDlmId")
SELECT m."discordUserId",d."dlmId",l."dlmId",m.income,m.recharge,m."totalBalance",m."totalSpent",l.points,p."PEIWANID",p.balance,d."loyaltyPoints",
       coalesce(d."dlmId",public.new_profile_dlm_id())
FROM "Member" m
LEFT JOIN "DetachedDiscordAccount" a ON a."memberKey"=m."discordUserId"
LEFT JOIN "DlmUser" d ON d."discordUserId"=m."discordUserId" OR (d."discordUserId" IS NULL AND d."dlmId"=a."ownerDlmId")
LEFT JOIN "LoyaltyPoint" l ON l."discordUserId"=m."discordUserId"
LEFT JOIN "PEIWAN" p ON p."discordUserId"=m."discordUserId";

-- Match on both original identities, including profiles without a DLM ID.
-- The old balance is evidence only and is never credited to a wallet.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "PEIWAN" p
    LEFT JOIN "LegacyMemberAssetSnapshot" s ON s."memberKey"=p."discordUserId"
    WHERE s."peiwanId" IS DISTINCT FROM p."PEIWANID"
       OR s."peiwanBalance" IS DISTINCT FROM p.balance
  ) THEN RAISE EXCEPTION 'peiwan_balance_snapshot_mismatch';
  END IF;
END $$;
ALTER TABLE "PEIWAN" DROP COLUMN "balance" RESTRICT;

ALTER TABLE "DlmUser" ADD COLUMN "bonusBalance" decimal(19,4) NOT NULL DEFAULT 0 CHECK ("bonusBalance" >= 0);
DROP TRIGGER IF EXISTS member_wallet_mirror_to_dlm_user ON "Member";
DROP TRIGGER IF EXISTS member_balance_consistency ON "Member";
DROP TRIGGER IF EXISTS trigger_member_recharge_update ON "Member";
DROP TRIGGER IF EXISTS order_funding_balance_event ON "Member";

-- Every member has one DLM profile owner. Retain the Discord primary key for
-- historical order/role references, and reverse the old foreign key direction.
-- Only the prior discordUserId -> member reference is removed.
ALTER TABLE "DlmUser" DROP CONSTRAINT "DlmUser_discordUserId_fkey";
ALTER TABLE "Member" ADD COLUMN "dlmId" text, ADD COLUMN birthday date, ADD COLUMN "avatarUrl" text;

-- Do not infer a login from server membership. Existing balances, LoginEvents
-- and AccountBindings remain untouched, including those of WeChat-only users.
INSERT INTO "DlmUser" ("dlmId","discordUserId","updatedAt")
SELECT "profileDlmId","memberKey",CURRENT_TIMESTAMP
FROM "LegacyMemberAssetSnapshot" WHERE "dlmId" IS NULL;
UPDATE "Member" m SET "dlmId"=s."profileDlmId", "avatarUrl"=d."discordAvatarUrl"
FROM "LegacyMemberAssetSnapshot" s JOIN "DlmUser" d ON d."dlmId"=s."profileDlmId"
WHERE m."discordUserId"=s."memberKey";

-- Verify all old amounts before removing the redundant columns, including
-- null-safe checks for users that did not have a wallet before this transaction.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "Member" m
    FULL JOIN "LegacyMemberAssetSnapshot" s ON s."memberKey"=m."discordUserId"
    LEFT JOIN "DlmUser" d ON d."dlmId"=m."dlmId"
    LEFT JOIN "DetachedDiscordAccount" a ON a."ownerDlmId"=d."dlmId"
    WHERE s."memberKey" IS NULL OR d."dlmId" IS NULL
       OR s."profileDlmId" IS DISTINCT FROM d."dlmId"
       OR coalesce(d."discordUserId",a."memberKey") IS DISTINCT FROM m."discordUserId"
       OR (s.income,s.recharge,s."totalBalance",s."totalSpent") IS DISTINCT FROM
          (m.income,m.recharge,m."totalBalance",m."totalSpent")
       OR (d.income,d.recharge,d."totalBalance",d."totalSpent",d."loyaltyPoints",d."bonusBalance") IS DISTINCT FROM
          (s.income,s.recharge,s."totalBalance",s."totalSpent",coalesce(s."dlmPoints",0),0)
  ) THEN RAISE EXCEPTION 'member_profile_snapshot_mismatch';
  END IF;
END $$;

ALTER TABLE "Member" ALTER COLUMN "dlmId" SET NOT NULL,
  DROP COLUMN income RESTRICT, DROP COLUMN recharge RESTRICT,
  DROP COLUMN "totalBalance" RESTRICT, DROP COLUMN "totalSpent" RESTRICT;
CREATE UNIQUE INDEX "Member_dlmId_key" ON "Member"("dlmId");
ALTER TABLE "Member" ADD CONSTRAINT "Member_dlmId_fkey"
  FOREIGN KEY ("dlmId") REFERENCES "DlmUser"("dlmId") ON DELETE NO ACTION ON UPDATE CASCADE
  DEFERRABLE INITIALLY DEFERRED;

-- The existing member_retired_identity_guard runs first (alphabetical order)
-- and serializes registration with migration on the Discord identity lock.
-- The insert path also covers upsert, bulk joins and a simultaneous OAuth login.
CREATE FUNCTION public.resolve_new_member_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id text;
BEGIN
  IF NEW."discordUserId" IS NULL OR btrim(NEW."discordUserId")='' THEN
    RAISE EXCEPTION 'empty_member_key';
  END IF;
  IF NEW."discordUserId" LIKE 'detached:%' THEN
    SELECT "ownerDlmId" INTO owner_id FROM "DetachedDiscordAccount"
      WHERE "memberKey"=NEW."discordUserId";
  ELSE
    SELECT "dlmId" INTO owner_id FROM "DlmUser" WHERE "discordUserId"=NEW."discordUserId";
    IF owner_id IS NULL AND NEW."dlmId" IS NOT NULL THEN
      -- Only an explicitly named owner may attach an unbound account.
      SELECT "dlmId" INTO owner_id FROM "DlmUser"
      WHERE "dlmId"=NEW."dlmId" AND "discordUserId" IS NULL;
    ELSIF owner_id IS NULL THEN
      IF EXISTS (SELECT 1 FROM "AccountBinding" WHERE provider='DISCORD'
                 AND "providerUserId"=NEW."discordUserId") THEN
        RAISE EXCEPTION 'member_discord_binding_conflict';
      END IF;
      INSERT INTO "DlmUser" ("dlmId","discordUserId","updatedAt")
      VALUES (public.new_profile_dlm_id(),NEW."discordUserId",clock_timestamp() AT TIME ZONE 'UTC')
      ON CONFLICT ("discordUserId") DO NOTHING RETURNING "dlmId" INTO owner_id;
      IF owner_id IS NULL THEN
        SELECT "dlmId" INTO owner_id FROM "DlmUser" WHERE "discordUserId"=NEW."discordUserId";
      END IF;
    END IF;
  END IF;
  IF owner_id IS NULL OR (NEW."dlmId" IS NOT NULL AND NEW."dlmId"<>owner_id) THEN
    RAISE EXCEPTION 'member_dlm_owner_mismatch';
  END IF;
  NEW."dlmId" := owner_id;
  RETURN NEW;
END $$;
CREATE TRIGGER member_set_dlm_owner BEFORE INSERT ON "Member"
FOR EACH ROW EXECUTE FUNCTION public.resolve_new_member_owner();

-- Account migrations can re-key the Discord side and its existing FK children.
-- A detached storage key must never become a public Discord login.
CREATE FUNCTION public.rekey_member_discord_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_id text := CASE WHEN NEW."discordUserId" LIKE 'detached:%' THEN NULL ELSE NEW."discordUserId" END;
BEGIN
  IF NEW."dlmId" IS DISTINCT FROM OLD."dlmId" OR btrim(NEW."discordUserId")='' THEN
    RAISE EXCEPTION 'member_rekey_owner_mismatch';
  END IF;
  UPDATE "DlmUser" SET "discordUserId"=next_id, "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE "dlmId"=NEW."dlmId" AND ("discordUserId"=OLD."discordUserId"
      OR "discordUserId" IS NOT DISTINCT FROM next_id
      OR ("discordUserId" IS NULL AND OLD."discordUserId" LIKE 'detached:%'));
  IF NOT FOUND THEN RAISE EXCEPTION 'member_rekey_owner_mismatch'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER member_rekey_discord AFTER UPDATE OF "discordUserId" ON "Member"
FOR EACH ROW WHEN (OLD."discordUserId" IS DISTINCT FROM NEW."discordUserId")
EXECUTE FUNCTION public.rekey_member_discord_identity();

-- Validate the final state, not intermediate rows during a merge or rebind.
-- A WeChat-only account can have neither a public ID nor a profile.
CREATE FUNCTION public.check_member_identity(owner_id text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "DlmUser" d
    LEFT JOIN "Member" m ON m."dlmId"=d."dlmId"
    LEFT JOIN "DetachedDiscordAccount" a ON a."ownerDlmId"=d."dlmId"
    WHERE d."dlmId"=owner_id AND (
      m."discordUserId" IS DISTINCT FROM coalesce(d."discordUserId",a."memberKey")
      OR d."discordUserId" LIKE 'detached:%'
      OR (a."memberKey" IS NOT NULL AND (d."discordUserId" IS NOT NULL OR a."memberKey" NOT LIKE 'detached:%'))
    )
  ) OR EXISTS (
    SELECT 1 FROM "DetachedDiscordAccount" a WHERE a."ownerDlmId"=owner_id AND
      NOT EXISTS (SELECT 1 FROM "DlmUser" d WHERE d."dlmId"=owner_id)
  ) OR EXISTS (
    SELECT 1 FROM "AccountBinding" b JOIN "DlmUser" d ON b."dlmId"=d."dlmId"
    WHERE b."dlmId"=owner_id AND b.provider='DISCORD'
      AND b."providerUserId" IS DISTINCT FROM d."discordUserId"
  ) THEN RAISE EXCEPTION 'member_dlm_identity_mismatch'; END IF;
END $$;
CREATE FUNCTION public.validate_member_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_owner text; new_owner text;
BEGIN
  IF TG_TABLE_NAME='DetachedDiscordAccount' THEN
    IF TG_OP<>'INSERT' THEN old_owner:=OLD."ownerDlmId"; END IF;
    IF TG_OP<>'DELETE' THEN new_owner:=NEW."ownerDlmId"; END IF;
  ELSE
    IF TG_OP<>'INSERT' THEN old_owner:=OLD."dlmId"; END IF;
    IF TG_OP<>'DELETE' THEN new_owner:=NEW."dlmId"; END IF;
  END IF;
  IF old_owner IS NOT NULL THEN PERFORM public.check_member_identity(old_owner); END IF;
  IF new_owner IS NOT NULL AND new_owner IS DISTINCT FROM old_owner THEN
    PERFORM public.check_member_identity(new_owner);
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER member_identity_check AFTER INSERT OR DELETE OR UPDATE OF "discordUserId","dlmId" ON "Member"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_member_identity();
CREATE CONSTRAINT TRIGGER dlm_identity_check AFTER INSERT OR DELETE OR UPDATE OF "discordUserId","dlmId" ON "DlmUser"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_member_identity();
CREATE CONSTRAINT TRIGGER discord_binding_identity_check AFTER INSERT OR UPDATE OF provider,"providerUserId","dlmId" ON "AccountBinding"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.provider='DISCORD') EXECUTE FUNCTION public.validate_member_identity();
CREATE CONSTRAINT TRIGGER detached_identity_check AFTER INSERT OR DELETE OR UPDATE ON "DetachedDiscordAccount"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_member_identity();

-- Old processes must fail their transactions, never silently credit an
-- inactive wallet. Metadata and foreign-key updates remain available.
CREATE FUNCTION public.protect_legacy_assets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'legacy_asset_write_disabled' USING ERRCODE='23514';
END $$;
CREATE TRIGGER reject_legacy_point_write BEFORE INSERT OR UPDATE OF points ON "LoyaltyPoint"
FOR EACH ROW EXECUTE FUNCTION public.protect_legacy_assets();

CREATE FUNCTION public.ensure_dlm_balance_consistency()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW."totalBalance" IS DISTINCT FROM OLD."totalBalance"
     AND (NEW.income, NEW."bonusBalance", NEW.recharge) IS NOT DISTINCT FROM
         (OLD.income, OLD."bonusBalance", OLD.recharge) THEN
    RAISE EXCEPTION 'total_balance_is_derived';
  END IF;
  NEW."totalBalance" := NEW.income + NEW."bonusBalance" + NEW.recharge;
  RETURN NEW;
END $$;
CREATE TRIGGER dlm_balance_consistency BEFORE INSERT OR UPDATE OF income,"bonusBalance",recharge,"totalBalance" ON "DlmUser"
FOR EACH ROW EXECUTE FUNCTION public.ensure_dlm_balance_consistency();

-- Existing funding events and their cursors stay in place. Newly recorded
-- events always carry a DLM payer, including linked and detached accounts.
CREATE OR REPLACE FUNCTION public.record_order_funding_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Order" o WHERE o.status='RUNNING' AND
      (o."hostDlmId"=NEW."dlmId" OR (o."hostDlmId" IS NULL AND o."hostId"=NEW."discordUserId"))
  ) THEN
    INSERT INTO "OrderFundingBalanceEvent" ("dlmId","occurredAt","balanceBefore","balanceAfter")
    VALUES (NEW."dlmId",CASE WHEN current_setting('app.order_funding_payer',true)=NEW."dlmId"
                  THEN current_setting('app.order_funding_at')::timestamptz AT TIME ZONE 'UTC'
                  ELSE date_trunc('milliseconds',clock_timestamp() AT TIME ZONE 'UTC') END,
            OLD."totalBalance",NEW."totalBalance");
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS order_funding_balance_event ON "DlmUser";
CREATE TRIGGER order_funding_balance_event AFTER UPDATE ON "DlmUser"
FOR EACH ROW WHEN (OLD."totalBalance" IS DISTINCT FROM NEW."totalBalance")
EXECUTE FUNCTION public.record_order_funding_balance();

CREATE OR REPLACE FUNCTION public.notify_member_recharge() RETURNS trigger AS $$
DECLARE delta numeric;
BEGIN
  IF NEW."discordUserId" IS NULL OR lower(COALESCE(current_setting('bot.skip_recharge_notify', true), 'off')) IN ('on','true','1') THEN RETURN NEW; END IF;
  delta := CASE WHEN current_setting('bot.transfer_credit',true)='true'
    THEN NEW."totalBalance"-OLD."totalBalance"
    ELSE NEW.recharge+NEW."bonusBalance"-OLD.recharge-OLD."bonusBalance" END;
  IF delta > 0 THEN
    PERFORM pg_notify('member_recharge_channel',json_build_object(
      'discordId',NEW."discordUserId",'amount',delta,'balanceAfter',NEW."totalBalance"
    )::text);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trigger_member_recharge_update AFTER UPDATE OF income,recharge,"bonusBalance" ON "DlmUser"
FOR EACH ROW EXECUTE FUNCTION public.notify_member_recharge();

ALTER TABLE order_audit ADD COLUMN "hostFromBonus" decimal(19,4) NOT NULL DEFAULT 0;
ALTER TABLE gift_audit ADD COLUMN "giverFromBonus" decimal(19,4) NOT NULL DEFAULT 0;
ALTER TABLE order_discount_audit
  ADD COLUMN "incomeDelta" decimal(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN "bonusBalanceDelta" decimal(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN "totalSpentReduction" decimal(19,4) NOT NULL DEFAULT 0;
ALTER TABLE order_discount_audit DROP CONSTRAINT IF EXISTS order_discount_audit_amount_check;
ALTER TABLE order_discount_audit ADD CONSTRAINT order_discount_audit_amount_check CHECK (
  amount>0 AND "rechargeDelta">=0 AND "incomeDelta">=0 AND "bonusBalanceDelta">=0
  AND amount="rechargeDelta"+"incomeDelta"+"bonusBalanceDelta"
  AND (("auditVersion"=1 AND "rechargeDelta"=amount AND "totalSpentReduction"=0)
    OR ("auditVersion"=2 AND "totalSpentReduction"="incomeDelta"+"rechargeDelta"))
);
ALTER TABLE "RedEnvelope"
  ADD COLUMN "creatorDlmId" text,
  ADD COLUMN "bonusPool" decimal(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN "originalBonus" decimal(19,4) NOT NULL DEFAULT 0,
  ADD COLUMN "spendExtra" decimal(19,4) NOT NULL DEFAULT 0;
CREATE INDEX "RedEnvelope_creatorDlmId_idx" ON "RedEnvelope"("creatorDlmId");
ALTER TABLE "PointShopGrant" ADD COLUMN "subsidyHold" decimal(19,4) NOT NULL DEFAULT 0 CHECK ("subsidyHold">=0);

CREATE TABLE "GiftLoyaltyOwner" (
  "giftName" text NOT NULL REFERENCES "Gift"("GiftName") ON DELETE CASCADE ON UPDATE CASCADE,
  "dlmId" text NOT NULL REFERENCES "DlmUser"("dlmId") ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("giftName","dlmId")
);
CREATE UNIQUE INDEX "GiftLoyaltyOwner_giftName_key" ON "GiftLoyaltyOwner" ("giftName");
CREATE INDEX "GiftLoyaltyOwner_dlmId_idx" ON "GiftLoyaltyOwner" ("dlmId");
CREATE TABLE "LoyaltyProgram" (
  id integer PRIMARY KEY CHECK (id=1),
  "launchedAt" timestamp(3) NOT NULL,
  "introEndsAt" timestamp(3) NOT NULL,
  "historyFrom" timestamp(3) NOT NULL
);
CREATE TABLE "LoyaltySpend" (
  "sourceKey" text PRIMARY KEY, "dlmId" text NOT NULL, "businessDay" text NOT NULL, "sourceOwner" text NOT NULL,
  "eligiblePaid" decimal(19,4) NOT NULL CHECK ("eligiblePaid">=0),
  "vipRate" decimal(8,4) NOT NULL, coupon boolean NOT NULL, "weekendEligible" boolean NOT NULL,
  awarded decimal(19,4) NOT NULL, reversed boolean NOT NULL DEFAULT false,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "LoyaltySpend_dlmId_businessDay_reversed_idx" ON "LoyaltySpend" ("dlmId","businessDay",reversed);
CREATE TABLE "LoyaltyLedger" (
  "openingMirror" decimal(19,4),
  id bigserial PRIMARY KEY, "dlmId" text NOT NULL, reason text NOT NULL, "sourceKey" text,
  delta decimal(19,4) NOT NULL, "balanceBefore" decimal(19,4) NOT NULL, "balanceAfter" decimal(19,4) NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("balanceAfter" - "balanceBefore" = delta)
);
CREATE INDEX "LoyaltyLedger_dlmId_id_idx" ON "LoyaltyLedger" ("dlmId",id);
CREATE TABLE "LegacyLoyaltySource" (
  "sourceKey" text PRIMARY KEY, "originalDlmId" text NOT NULL,
  "openingId" bigint NOT NULL REFERENCES "LoyaltyLedger"(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "LegacyLoyaltySource_openingId_idx" ON "LegacyLoyaltySource" ("openingId");
-- The DLM wallet is the single posting point. Updating the Discord mirror
-- cannot generate a second receipt. Settings are transaction-local.
CREATE FUNCTION public.record_loyalty_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  why text := COALESCE(NULLIF(current_setting('dlm.loyalty_reason',true),''),'OTHER');
  source text := NULLIF(current_setting('dlm.loyalty_source',true),'');
BEGIN
  IF why IN ('MERGE','OPENING') THEN RETURN NEW; END IF;
  INSERT INTO "LoyaltyLedger" ("dlmId",reason,"sourceKey",delta,"balanceBefore","balanceAfter")
  VALUES (NEW."dlmId",why,source,NEW."loyaltyPoints"-OLD."loyaltyPoints",OLD."loyaltyPoints",NEW."loyaltyPoints");
  IF why <> 'TRANSFER' THEN
    PERFORM set_config('dlm.loyalty_reason','',true), set_config('dlm.loyalty_source','',true);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER record_loyalty_change AFTER UPDATE OF "loyaltyPoints" ON "DlmUser"
FOR EACH ROW WHEN (OLD."loyaltyPoints" IS DISTINCT FROM NEW."loyaltyPoints")
EXECUTE FUNCTION public.record_loyalty_change();

-- Reversals and coupon restores must affect the same owner's future budget.
-- Use the current owner of the payment, even after account consolidation.
CREATE VIEW loyalty_contribution AS
WITH old_vouchers AS (
  SELECT "orderId", "consumeAmount" AS amount FROM "Coupon" WHERE status='USED' AND "orderId" IS NOT NULL
  UNION ALL SELECT "consumeOrderId","consumeAmount" FROM "PointShopGrant" WHERE status='USED' AND "consumeOrderId" IS NOT NULL
  UNION ALL SELECT "consumeOrderId","consumeAmount" FROM "LotteryDraw" WHERE status='USED' AND "consumeOrderId" IS NOT NULL
), historic AS (
  SELECT "orderId", CASE WHEN count(*)=1 AND min(amount)>0 THEN min(amount) END AS amount
  FROM old_vouchers GROUP BY "orderId"
)
SELECT coalesce(t."fromDlmId",i."dlmId",a."hostDlmId") AS owner,
       a."createdAt" AS posted, 'order:'||a."orderId" AS source,
       a.gross-coalesce(c.amount,h.amount,0) AS paid, coalesce(c.amount,h.amount,0) AS discount,
       a."hostFromBonus"-coalesce(c."bonusBalanceDelta",0) AS promotional,
       a."netAmount" AS payout, coalesce(a."bossReferralAmount",0)+coalesce(a."workerReferralAmount",0) AS referrals
FROM order_audit a JOIN "Transaction" t ON t."Transid"=a."paymentTransactionId"
LEFT JOIN "IndividualTransaction" i ON i."transactionId"=a."hostIndividualTransactionId"
LEFT JOIN order_discount_audit c ON c."orderId"=a."orderId"
LEFT JOIN historic h ON h."orderId"=a."orderId"
WHERE (c.amount IS NOT NULL OR h."orderId" IS NULL OR h.amount BETWEEN 0 AND a.gross)
AND NOT EXISTS (SELECT 1 FROM revert r WHERE r."originalTransactionId"='ORDER:'||a."orderId" AND r.status='SUCCESS')
UNION ALL
SELECT coalesce(t."fromDlmId",i."dlmId",a."giverDlmId"), a."createdAt", 'gift:'||a.id,
       a.payable, a.gross-a.payable, a."giverFromBonus", a."netAmount", coalesce(a."bossReferralAmount",0)+coalesce(a."workerReferralAmount",0)
FROM gift_audit a JOIN "Transaction" t ON t."Transid"=a."paymentTransactionId"
LEFT JOIN "IndividualTransaction" i ON i."transactionId"=a."individualTransactionId"
WHERE NOT EXISTS (SELECT 1 FROM revert r WHERE r."originalTransactionId"=a."individualTransactionId" AND r.status='SUCCESS');

-- The three-month opening window has a FIXED lower bound. Calendar rollover
-- never deletes unused allowance. Only a real shortfall consumes it.
CREATE FUNCTION personal_loyalty_budget(account_id text) RETURNS numeric LANGUAGE sql STABLE AS $$
WITH entry AS (
  SELECT paid-payout-referrals AS margin,paid,promotional FROM loyalty_contribution a
  JOIN "LoyaltyProgram" p ON p.id=1 AND a.posted >= p."historyFrom"
  WHERE a.owner=account_id
), cashback AS (
  SELECT coalesce(sum(greatest(0,i."balanceAfter"-i."balanceBefore")),0) AS cost
  FROM "IndividualTransaction" i JOIN "LoyaltyProgram" p ON p.id=1 AND i."timeCreatedAt">=p."historyFrom"
  WHERE i."dlmId"=account_id AND i."typeOfTransaction"='充值返现'
), held AS (
  SELECT coalesce(sum("subsidyHold"),0) AS cost FROM "PointShopGrant"
  WHERE "dlmId"=account_id AND "status"='ACTIVE' AND "deliveryStatus"='DELIVERED'
    AND "deliveryType"='COUPON'
    -- Use the same instant as the shop quote even if the wallet lock had to wait.
    AND ("expiresAt" IS NULL OR "expiresAt">statement_timestamp() AT TIME ZONE 'UTC')
)
-- Do not create allowance from an all-grant payment. Cap the earnings basis
-- by its paid share, but do not subtract the same top-up gift a second time.
SELECT trunc(least(coalesce(sum(greatest(margin,0)),0)-(SELECT cost FROM cashback),
                   coalesce(sum(CASE WHEN paid>0 THEN greatest(margin,0)*(paid-promotional)/paid ELSE 0 END),0))*0.15
             -coalesce(sum(greatest(-margin,0)),0)-(SELECT cost FROM held),4)
FROM entry
$$;
COMMIT;
