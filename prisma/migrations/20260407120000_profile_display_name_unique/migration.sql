-- Deduplicate profile display names, then enforce global uniqueness

UPDATE profiles AS p
SET "displayName" = LEFT(
  p."displayName" || '_' || REPLACE(SUBSTRING(p.id::text, 1, 12), '-', ''),
  50
)
WHERE p.id IN (
  SELECT id
  FROM (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY "displayName"
        ORDER BY "createdAt" ASC, id ASC
      ) AS rn
    FROM profiles
  ) AS ranked
  WHERE ranked.rn > 1
);

CREATE UNIQUE INDEX "profiles_displayName_key" ON "profiles" ("displayName");
