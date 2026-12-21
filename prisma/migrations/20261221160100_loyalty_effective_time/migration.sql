-- Apply after loyalty_operations. All stored instants are UTC, like the receipts.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout='5s';

-- The one-time VIP entitlement was considered but deliberately not awarded.
-- Keep this decision through retries, downgrades and subsequent upgrades.
ALTER TABLE "VipBenefitGrant" ADD COLUMN "pointsSkipped" boolean NOT NULL DEFAULT false;

ALTER TABLE "LoyaltyRule" ADD COLUMN "effectiveAt" timestamp(3),
  ADD CONSTRAINT "loyalty_rule_effective_day" CHECK ("effectiveAt" IS NULL OR
    (status='PUBLISHED' AND "startsOn"=("effectiveAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date::text));

-- Only one midnight appointment per series and day. Later replacements on
-- that day have separate, database-assigned instants.
DROP INDEX loyalty_rule_published_start;
CREATE UNIQUE INDEX loyalty_rule_published_start ON "LoyaltyRule"(series,"startsOn")
  WHERE status='PUBLISHED' AND "effectiveAt" IS NULL;
CREATE UNIQUE INDEX loyalty_rule_published_instant ON "LoyaltyRule"(series,"effectiveAt")
  WHERE status='PUBLISHED' AND "effectiveAt" IS NOT NULL;
CREATE UNIQUE INDEX loyalty_cancelled_removed ON "LoyaltyOperation"(related)
  WHERE action='HIDE' AND status='SUCCESS';

-- Preserve the date-only view contract for day previews. A posting uses the
-- half-open instant interval instead, including during both DST transitions.
CREATE OR REPLACE VIEW loyalty_calendar AS
WITH versions AS (
  SELECT r.*,coalesce(r."effectiveAt","startsOn"::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC') AS lo
  FROM "LoyaltyRule" r WHERE status='PUBLISHED'
), boundaries AS (
  SELECT v.*,lead(lo) OVER w AS following,lead("startsOn"::date) OVER w AS following_day
  FROM versions v WINDOW w AS (PARTITION BY series ORDER BY lo,id)
)
SELECT id,series,kind,status,name,settings,"startsOn","endsOn","stopBefore",revision,"basedOn","createdAt","updatedAt",
  least("endsOn"::date,"stopBefore"::date-1,following_day-1)::text AS "lastDay",
  "effectiveAt",lo AS "validFrom",
  least(following,least("endsOn"::date+1,"stopBefore"::date)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC') AS "validUntil"
FROM boundaries;

CREATE OR REPLACE FUNCTION loyalty_protect_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR TG_TABLE_NAME='LoyaltyOperation' OR OLD.status IN ('CANCELLED','DELETED') THEN
    RAISE EXCEPTION 'loyalty_history_locked';
  END IF;
  IF OLD.status='PUBLISHED' AND (
    (to_jsonb(NEW)-ARRAY['status','revision','stopBefore','updatedAt']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','revision','stopBefore','updatedAt']) OR
    (NEW.status <> 'PUBLISHED' AND (NEW.status <> 'CANCELLED' OR OLD."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text))
    OR (NEW."stopBefore" IS DISTINCT FROM OLD."stopBefore" AND
      (OLD.kind NOT IN ('WEEKLY','DATED','PROMO') OR OLD."stopBefore" IS NOT NULL
       OR NEW."stopBefore" IS NULL OR NEW."stopBefore" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text))
  ) THEN RAISE EXCEPTION 'loyalty_published_version_locked'; END IF;
  IF NEW.status='PUBLISHED' AND OLD.status='DRAFT' THEN
    IF NEW."effectiveAt" IS NOT NULL THEN
      -- The client can request immediate publication, but cannot backdate it.
      NEW."effectiveAt" := clock_timestamp() AT TIME ZONE 'UTC';
      IF NEW."startsOn" <> (NEW."effectiveAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date::text THEN
        RAISE EXCEPTION 'loyalty_day_changed';
      END IF;
    ELSIF NEW."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text THEN
      RAISE EXCEPTION 'loyalty_past_date';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Keep the two cumulative contribution bases and all previous charges. Only
-- the interval boundaries and ordering change for intra-day rate adjustments.
CREATE OR REPLACE FUNCTION loyalty_budget_periods(account_id text, omit_source text DEFAULT NULL)
RETURNS TABLE(version integer, "startsOn" text, percent numeric, paid numeric, promotional numeric,
  payout numeric, referrals numeric, discount numeric, positive numeric, cashback numeric, loss numeric,
  basis numeric, earned numeric, missing bigint) LANGUAGE sql STABLE AS $$
WITH rates AS (
  SELECT id,"startsOn",(settings->>'percent')::numeric AS rate,
         "validFrom" AS lo, "validUntil" AS hi
  FROM loyalty_calendar WHERE kind='RATE' AND "validFrom" <= (statement_timestamp() AT TIME ZONE 'UTC')
), posts AS (
  SELECT a.posted,a.paid,a.promotional,a.payout,a.referrals,a.discount,greatest(0,a.margin) AS positive,
    CASE WHEN a.paid>0 THEN greatest(0,a.margin)*(a.paid-a.promotional)/a.paid ELSE 0 END AS eligible,
    greatest(0,-a.margin) AS loss,0::numeric AS cashback,a.complete AS ok
  FROM loyalty_finance a JOIN "LoyaltyProgram" p ON p.id=1 AND a.posted>=p."historyFrom"
  WHERE a.owner=account_id AND a.source IS DISTINCT FROM omit_source
  UNION ALL
  SELECT i."timeCreatedAt",0,0,0,0,0,0,0,0,greatest(0,i."balanceAfter"-i."balanceBefore"),true
  FROM "IndividualTransaction" i JOIN "LoyaltyProgram" p ON p.id=1 AND i."timeCreatedAt">=p."historyFrom"
  WHERE i."dlmId"=account_id AND i."typeOfTransaction"='充值返现'
), per_rate AS (
  SELECT r.id,r."startsOn",r.rate,r.lo,
    coalesce(sum(p.paid) FILTER (WHERE p.ok),0) AS paid,
    coalesce(sum(p.promotional) FILTER (WHERE p.ok),0) AS promotional,
    coalesce(sum(p.payout) FILTER (WHERE p.ok),0) AS payout,
    coalesce(sum(p.referrals) FILTER (WHERE p.ok),0) AS referrals,
    coalesce(sum(p.discount) FILTER (WHERE p.ok),0) AS discount,
    coalesce(sum(p.positive) FILTER (WHERE p.ok),0) AS positive,
    coalesce(sum(p.eligible) FILTER (WHERE p.ok),0) AS eligible,
    coalesce(sum(p.loss) FILTER (WHERE p.ok),0) AS loss,
    coalesce(sum(p.cashback) FILTER (WHERE p.ok),0) AS cashback,
    count(*) FILTER (WHERE p.ok IS FALSE) AS missing
  FROM rates r LEFT JOIN posts p ON p.posted>=r.lo AND (r.hi IS NULL OR p.posted<r.hi)
  GROUP BY r.id,r."startsOn",r.rate,r.lo
), running AS (
  SELECT *,least(sum(positive-cashback) OVER w,sum(eligible) OVER w) AS total_basis
  FROM per_rate WINDOW w AS (ORDER BY lo,id)
), delta AS (
  SELECT *,total_basis-lag(total_basis,1,0::numeric) OVER (ORDER BY lo,id) AS change FROM running
)
SELECT id,"startsOn",rate,paid,promotional,payout,referrals,discount,positive,cashback,loss,change,
       change*rate/100,missing
FROM delta ORDER BY lo,id
$$;

COMMIT;
