-- Read-only checks of the master catalog (the old seed's verification queries 6c-6e,
-- renamed). Run each SELECT on its own after app/seeds/master_catalog_seed.sql.

-- -----------------------------------------------------------------------------
-- 6c. VERIFICATION: duplicate checks across the whole catalog (read-only).
--     Every row should say duplicates = 0.
-- -----------------------------------------------------------------------------
SELECT 'category slug (per country)' AS natural_key, count(*) AS duplicates
  FROM (SELECT country_code, slug FROM professional.catalog_categories GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'subcategory slug (per category)', count(*)
  FROM (SELECT category_id, slug FROM professional.catalog_subcategories GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'brand slug', count(*)
  FROM (SELECT slug FROM professional.catalog_brands GROUP BY 1 HAVING count(*) > 1) d
UNION ALL
SELECT 'product slug (per country)', count(*)
  FROM (SELECT country_code, slug FROM professional.catalog_products GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'product name (per country, active)', count(*)
  FROM (SELECT country_code, normalized_name FROM professional.catalog_products WHERE is_active GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'variant slug (per product)', count(*)
  FROM (SELECT product_id, slug FROM professional.catalog_product_variants GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL
SELECT 'unit code', count(*)
  FROM (SELECT code FROM professional.catalog_units GROUP BY 1 HAVING count(*) > 1) d;

-- -----------------------------------------------------------------------------
-- 6d. STEEL VERIFICATION (read-only). Run each SELECT on its own in pgAdmin.
-- -----------------------------------------------------------------------------
-- Steel category
SELECT c.id, c.country_code, c.slug, c.name, c.is_active
  FROM professional.catalog_categories c
 WHERE c.country_code = 'IN' AND c.slug = 'steel';

-- Steel subcategories (20 expected)
SELECT s.id, s.slug, s.name, s.sort_order, s.is_active
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 ORDER BY s.sort_order, s.name;

-- Steel brands (13 expected) and how many Steel products each has
SELECT b.id, b.slug, b.name, b.manufacturer, b.is_active, count(p.id) AS steel_products
  FROM professional.catalog_brands b
  LEFT JOIN professional.catalog_products p
         ON p.brand_id = b.id
        AND p.subcategory_id IN (SELECT s.id FROM professional.catalog_subcategories s
                                   JOIN professional.catalog_categories c ON c.id = s.category_id
                                  WHERE c.country_code = 'IN' AND c.slug = 'steel')
 WHERE b.slug IN ('tata-tiscon', 'jsw-neosteel', 'sail', 'vizag-steel', 'jindal-panther', 'kamdhenu', 'shyam-steel', 'electrosteel', 'tata-structura', 'apl-apollo', 'jindal-stainless', 'tata-bluescope', 'generic-steel')
 GROUP BY b.id, b.slug, b.name, b.manufacturer, b.is_active
 ORDER BY b.sort_order, b.name;

-- Steel products
SELECT p.id, s.name AS subcategory, b.name AS brand, p.name AS product, u.code AS unit,
       p.product_type, p.standard_code, p.is_active,
       (SELECT count(*) FROM professional.catalog_product_variants v WHERE v.product_id = p.id) AS variants
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b   ON b.id = p.brand_id
  LEFT JOIN professional.catalog_units u    ON u.id = p.unit_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 ORDER BY s.sort_order, b.name, p.name;

-- Steel product variants
SELECT p.name AS product, v.id, v.slug, v.name AS variant, COALESCE(vu.code, u.code) AS unit,
       v.specifications, v.sort_order, v.is_active
  FROM professional.catalog_product_variants v
  JOIN professional.catalog_products p      ON p.id = v.product_id
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_units u    ON u.id = p.unit_id
  LEFT JOIN professional.catalog_units vu   ON vu.id = v.unit_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 ORDER BY s.sort_order, p.name, v.sort_order;

-- Counts by category / subcategory
SELECT c.name AS category, s.name AS subcategory,
       count(DISTINCT p.id) AS products, count(v.id) AS variants
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c ON c.id = s.category_id
  LEFT JOIN professional.catalog_products p ON p.subcategory_id = s.id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 GROUP BY ROLLUP ((c.name), (s.sort_order, s.name))
 ORDER BY c.name NULLS LAST, s.sort_order NULLS LAST;

-- Orphan products: a broken subcategory / category / brand / unit reference
-- (expected: no rows)
SELECT p.id, p.slug, p.name,
       (s.id IS NULL) AS missing_subcategory, (c.id IS NULL) AS missing_category,
       (p.brand_id IS NOT NULL AND b.id IS NULL) AS missing_brand,
       (p.unit_id IS NULL OR u.id IS NULL) AS missing_unit
  FROM professional.catalog_products p
  LEFT JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  LEFT JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b        ON b.id = p.brand_id
  LEFT JOIN professional.catalog_units u         ON u.id = p.unit_id
 WHERE p.country_code = 'IN'
   AND (s.id IS NULL OR c.id IS NULL OR (p.brand_id IS NOT NULL AND b.id IS NULL)
        OR (c.slug = 'steel' AND (p.unit_id IS NULL OR u.id IS NULL)));

-- Orphan variants: a broken product / unit reference (expected: no rows)
SELECT v.id, v.slug, v.name,
       (p.id IS NULL) AS missing_product,
       (v.unit_id IS NOT NULL AND vu.id IS NULL) AS missing_unit
  FROM professional.catalog_product_variants v
  LEFT JOIN professional.catalog_products p ON p.id = v.product_id
  LEFT JOIN professional.catalog_units vu   ON vu.id = v.unit_id
 WHERE p.id IS NULL OR (v.unit_id IS NOT NULL AND vu.id IS NULL);

-- Duplicate Steel products / variants (expected: no rows)
SELECT 'product slug' AS duplicate_of, p.slug AS value, count(*) AS rows
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 GROUP BY p.slug HAVING count(*) > 1
UNION ALL
SELECT 'product name', p.normalized_name, count(*)
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 GROUP BY p.normalized_name HAVING count(*) > 1
UNION ALL
SELECT 'variant slug of ' || p.slug, v.slug, count(*)
  FROM professional.catalog_product_variants v
  JOIN professional.catalog_products p      ON p.id = v.product_id
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug = 'steel'
 GROUP BY p.slug, v.slug HAVING count(*) > 1;

-- -----------------------------------------------------------------------------
-- 6e. CEMENT VERIFICATION (read-only). Run each SELECT on its own in pgAdmin.
--     A new catalog section can copy these, changing 'cement' to its category slug.
-- -----------------------------------------------------------------------------
-- Cement subcategories (4 expected) with their products and variants
SELECT s.name AS subcategory, count(DISTINCT p.id) AS products, count(v.id) AS variants
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c ON c.id = s.category_id
  LEFT JOIN professional.catalog_products p ON p.subcategory_id = s.id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE c.country_code = 'IN' AND c.slug = 'cement'
 GROUP BY s.sort_order, s.name
 ORDER BY s.sort_order;

-- Cement brands (8 expected) and how many Cement products each has
SELECT b.slug, b.name, b.manufacturer, b.is_active, (b.logo_url IS NOT NULL) AS has_logo, count(p.id) AS cement_products
  FROM professional.catalog_brands b
  JOIN professional.catalog_products p ON p.brand_id = b.id
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug = 'cement'
 GROUP BY b.slug, b.name, b.manufacturer, b.is_active, b.logo_url, b.sort_order
 ORDER BY b.sort_order;

-- What a supplier sees, dropdown by dropdown: Cement -> subcategory -> brand
-- -> product -> variant, with the unit and the Grade / Size the listing copies.
SELECT s.name AS subcategory, b.name AS brand, p.name AS product,
       COALESCE(v.name, '(sold in one form)') AS variant,
       COALESCE(vu.code, u.code) AS unit,
       p.specifications->>'Grade' AS grade,
       v.specifications->>'Size' AS size
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id AND s.is_active
  JOIN professional.catalog_categories c    ON c.id = s.category_id AND c.is_active
  JOIN professional.catalog_brands b        ON b.id = p.brand_id AND b.is_active
  LEFT JOIN professional.catalog_units u    ON u.id = p.unit_id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id AND v.is_active
  LEFT JOIN professional.catalog_units vu   ON vu.id = v.unit_id
 WHERE c.country_code = 'IN' AND c.slug = 'cement' AND p.is_active
 ORDER BY s.sort_order, b.sort_order, p.name, v.sort_order;

-- -----------------------------------------------------------------------------
-- 6f. AGGREGATES, BRICKS AND PIPES VERIFICATION (read-only). Run each SELECT on its
--     own in pgAdmin. Moved here, unchanged in what they check, from the old
--     catalog_aggregates_bricks_pipes.sql, whose rows are now CATALOG SECTIONS of
--     master_catalog_seed.sql. 4m-4o name the 14 Local-brand products (that
--     file's Part B) in place of its temporary table.
-- -----------------------------------------------------------------------------
-- 4a. Per category.  aggregates 7 / 16 / 10 / 2;  bricks 6 / 17 / 28 / 7;  pipes 8 / 25 / 132 / 8
SELECT c.slug AS category, c.name, c.sort_order, c.is_active,
       count(DISTINCT s.id) AS subcategories, count(DISTINCT p.id) AS products,
       count(DISTINCT v.id) AS variants, count(DISTINCT p.brand_id) AS brands
  FROM professional.catalog_categories c
  LEFT JOIN professional.catalog_subcategories s    ON s.category_id = c.id
  LEFT JOIN professional.catalog_products p         ON p.subcategory_id = s.id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
 GROUP BY c.slug, c.name, c.sort_order, c.is_active
 ORDER BY c.sort_order;

-- 4b. Per subcategory (21 rows, every one with at least one product).
SELECT c.slug AS category, s.slug AS subcategory, s.sort_order, s.is_active,
       count(DISTINCT p.id) AS products, count(v.id) AS variants
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c            ON c.id = s.category_id
  LEFT JOIN professional.catalog_products p         ON p.subcategory_id = s.id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
 GROUP BY c.sort_order, c.slug, s.sort_order, s.slug, s.is_active
 ORDER BY c.sort_order, s.sort_order;

-- 4c. Per brand in these categories (17 brands with 39 products, plus "(generic)" for
--     brand_id NULL: aggregates 8, bricks 7, pipes 4 = 19 products).
SELECT c.slug AS category, COALESCE(b.name, '(generic)') AS brand, b.slug, b.manufacturer,
       count(DISTINCT p.id) AS products, count(v.id) AS variants
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b   ON b.id = p.brand_id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
 GROUP BY c.sort_order, c.slug, b.sort_order, b.name, b.slug, b.manufacturer
 ORDER BY c.sort_order, b.sort_order NULLS FIRST;

-- 4d. Per product (58 rows): unit, standard, grade, variants and policy.
SELECT c.slug AS category, s.slug AS subcategory, COALESCE(b.name, '(generic)') AS brand,
       p.slug, p.name, u.code AS unit, p.standard_code, p.specifications ->> 'Grade' AS grade,
       (SELECT count(*) FROM professional.catalog_product_variants v WHERE v.product_id = p.id) AS variants,
       left(p.returns_exchange_policy, 40) AS policy_starts, p.is_active
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b   ON b.id = p.brand_id
  LEFT JOIN professional.catalog_units u    ON u.id = p.unit_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
 ORDER BY c.sort_order, s.sort_order, b.sort_order NULLS FIRST, p.name;

-- 4e. Totals at each level (expected: 1 unit Metre, 17 brands, 3, 21, 58, 170).
SELECT 'units (Metre)' AS level, count(*) AS rows FROM professional.catalog_units WHERE code = 'Metre'
UNION ALL
SELECT 'brands (new slugs)', count(*) FROM professional.catalog_brands
 WHERE slug IN ('magicrete', 'biltech', 'birla-aerocon', 'porotherm', 'astral', 'ashirvad', 'supreme',
                'finolex-pipes', 'prince-pipes', 'jain-irrigation', 'electrosteel-castings', 'jindal-saw',
                'local-quarry', 'local-m-sand-plant', 'local-kiln', 'local-fly-ash-unit', 'local-block-works')
UNION ALL
SELECT 'categories', count(*) FROM professional.catalog_categories
 WHERE country_code = 'IN' AND slug IN ('aggregates', 'bricks', 'pipes')
UNION ALL
SELECT 'subcategories', count(*) FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
UNION ALL
SELECT 'products', count(*) FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
UNION ALL
SELECT 'variants', count(*) FROM professional.catalog_product_variants v
  JOIN professional.catalog_products p ON p.id = v.product_id
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes');

-- 4f. Products without a unit (expected: no rows).
SELECT p.slug, p.name
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_units u    ON u.id = p.unit_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes') AND u.id IS NULL;

-- 4g. Subcategories without products (expected: no rows).
SELECT c.slug AS category, s.slug AS subcategory
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c ON c.id = s.category_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
   AND NOT EXISTS (SELECT 1 FROM professional.catalog_products p WHERE p.subcategory_id = s.id);

-- 4h. Broken links in the whole India catalog (expected: no rows): a product whose
--     subcategory, category, brand or unit is missing or in another country; a variant
--     whose product or unit is missing or whose unit differs from its product's.
SELECT 'product' AS kind, p.slug, p.name,
       (s.id IS NULL) AS missing_subcategory, (c.id IS NULL OR c.country_code <> 'IN') AS bad_category,
       (p.brand_id IS NOT NULL AND b.id IS NULL) AS missing_brand,
       (p.unit_id IS NOT NULL AND u.id IS NULL) AS missing_unit, false AS unit_differs
  FROM professional.catalog_products p
  LEFT JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  LEFT JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b        ON b.id = p.brand_id
  LEFT JOIN professional.catalog_units u         ON u.id = p.unit_id
 WHERE p.country_code = 'IN'
   AND (s.id IS NULL OR c.id IS NULL OR c.country_code <> 'IN'
        OR (p.brand_id IS NOT NULL AND b.id IS NULL) OR (p.unit_id IS NOT NULL AND u.id IS NULL))
UNION ALL
SELECT 'variant', v.slug, v.name, false, (p.id IS NULL), false,
       (v.unit_id IS NOT NULL AND vu.id IS NULL), (p.id IS NOT NULL AND v.unit_id IS DISTINCT FROM p.unit_id)
  FROM professional.catalog_product_variants v
  LEFT JOIN professional.catalog_products p      ON p.id = v.product_id
  LEFT JOIN professional.catalog_units vu        ON vu.id = v.unit_id
  LEFT JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  LEFT JOIN professional.catalog_categories c    ON c.id = s.category_id
 WHERE p.id IS NULL
    OR (v.unit_id IS NOT NULL AND vu.id IS NULL)
    -- the unit rule is the seed's, so it is checked only for the new categories
    OR (c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes') AND v.unit_id IS DISTINCT FROM p.unit_id);

-- 4i. Reachable from the supplier's dropdowns: active category > subcategory >
--     brand (or generic) > product (> an active variant when it has variants).
--     Expected: no rows.
SELECT p.slug, c.is_active AS category_active, s.is_active AS subcategory_active,
       b.is_active AS brand_active, p.is_active AS product_active
  FROM professional.catalog_products p
  JOIN professional.catalog_subcategories s ON s.id = p.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  LEFT JOIN professional.catalog_brands b   ON b.id = p.brand_id
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks', 'pipes')
   AND (NOT c.is_active OR NOT s.is_active OR NOT p.is_active OR (b.id IS NOT NULL AND NOT b.is_active)
        OR (EXISTS (SELECT 1 FROM professional.catalog_product_variants v0 WHERE v0.product_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM professional.catalog_product_variants v
                             WHERE v.product_id = p.id AND v.is_active)));

-- =============================================================================
-- 4 (cont.). CHECKS ON PART B (brands)
-- =============================================================================

-- 4k. The five brands and what uses them.
--     local-quarry 6 products / 5 variants; local-m-sand-plant 2 / 0; local-kiln 2 / 0;
--     local-fly-ash-unit 1 / 0; local-block-works 3 / 8.
SELECT b.slug, b.name, b.manufacturer, b.description, b.sort_order, b.is_active,
       count(DISTINCT p.id) AS products, count(v.id) AS variants
  FROM professional.catalog_brands b
  LEFT JOIN professional.catalog_products p         ON p.brand_id = b.id
  LEFT JOIN professional.catalog_product_variants v ON v.product_id = p.id
 WHERE b.slug IN ('local-quarry', 'local-m-sand-plant', 'local-kiln', 'local-fly-ash-unit', 'local-block-works')
 GROUP BY b.slug, b.name, b.manufacturer, b.description, b.sort_order, b.is_active
 ORDER BY b.sort_order;

-- 4l. The Brand step per subcategory of Aggregates and Bricks: the brands an active
--     product uses, "(generic)" for brand_id NULL. Expected: every subcategory has
--     (generic) plus one brand; AAC Blocks and Hollow Clay Blocks are unchanged
--     (Magicrete, Biltech, Birla Aerocon and generic; Porotherm only).
SELECT c.slug AS category, s.slug AS subcategory,
       string_agg(DISTINCT COALESCE(b.name, '(generic)'), ', ') AS brands_offered,
       count(DISTINCT p.id) AS products
  FROM professional.catalog_subcategories s
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  JOIN professional.catalog_products p      ON p.subcategory_id = s.id AND p.is_active
  LEFT JOIN professional.catalog_brands b   ON b.id = p.brand_id AND b.is_active
 WHERE c.country_code = 'IN' AND c.slug IN ('aggregates', 'bricks')
 GROUP BY c.sort_order, c.slug, s.sort_order, s.slug
 ORDER BY c.sort_order, s.sort_order;

-- 4m. Each branded product beside its generic product (14 rows; every "same_*"
--     column true, variants equal).
SELECT p.slug AS branded, p.generic_slug AS generic, b.name AS brand, u.code AS unit,
       x.standard_code,
       (x.unit_id = g.unit_id)                                AS same_unit,
       (x.specifications = g.specifications)                  AS same_specifications,
       (x.standard_code IS NOT DISTINCT FROM g.standard_code) AS same_standard,
       (x.subcategory_id = g.subcategory_id)                  AS same_subcategory,
       (SELECT count(*) FROM professional.catalog_product_variants v WHERE v.product_id = x.id) AS variants,
       (SELECT count(*) FROM professional.catalog_product_variants v WHERE v.product_id = g.id) AS generic_variants,
       (g.brand_id IS NULL)                                   AS generic_still_generic
  FROM (VALUES
        ('local-quarry-crushed-stone-aggregate', 'crushed-stone-aggregate', 'aggregates', 'coarse-aggregate'),
        ('local-quarry-river-sand', 'natural-river-sand', 'aggregates', 'river-sand'),
        ('local-m-sand-plant-m-sand-for-concrete', 'm-sand-for-concrete', 'aggregates', 'm-sand'),
        ('local-m-sand-plant-p-sand-for-plastering', 'p-sand-for-plastering', 'aggregates', 'p-sand'),
        ('local-quarry-stone-dust', 'stone-dust', 'aggregates', 'stone-dust'),
        ('local-quarry-granular-sub-base', 'granular-sub-base', 'aggregates', 'gsb-wmm'),
        ('local-quarry-wet-mix-macadam', 'wet-mix-macadam', 'aggregates', 'gsb-wmm'),
        ('local-quarry-rubble-stone', 'rubble-stone', 'aggregates', 'rubble-boulders'),
        ('local-kiln-red-clay-brick', 'red-clay-brick', 'bricks', 'red-clay-bricks'),
        ('local-kiln-wire-cut-red-brick', 'wire-cut-red-brick', 'bricks', 'red-clay-bricks'),
        ('local-fly-ash-unit-fly-ash-brick', 'fly-ash-brick', 'bricks', 'fly-ash-bricks'),
        ('local-block-works-solid-concrete-block', 'solid-concrete-block', 'bricks', 'concrete-blocks'),
        ('local-block-works-hollow-concrete-block', 'hollow-concrete-block', 'bricks', 'concrete-blocks'),
        ('local-block-works-concrete-paver-block', 'concrete-paver-block', 'bricks', 'paver-blocks')
     ) AS p (slug, generic_slug, category, subcategory)
  JOIN professional.catalog_products x    ON x.country_code = 'IN' AND x.slug = p.slug
  JOIN professional.catalog_products g    ON g.country_code = 'IN' AND g.slug = p.generic_slug
  JOIN professional.catalog_brands b      ON b.id = x.brand_id
  LEFT JOIN professional.catalog_units u  ON u.id = x.unit_id
 ORDER BY p.category, p.subcategory, p.slug;

-- 4n. Totals of Part B is responsible for (expected: 5 brands, 14 products, 13 variants).
SELECT 'brands (new slugs)' AS level, count(*) AS rows FROM professional.catalog_brands
 WHERE slug IN ('local-quarry', 'local-m-sand-plant', 'local-kiln', 'local-fly-ash-unit', 'local-block-works')
UNION ALL
SELECT 'branded products', count(*) FROM professional.catalog_products x
 WHERE x.country_code = 'IN' AND x.slug IN ('local-quarry-crushed-stone-aggregate', 'local-quarry-river-sand', 'local-m-sand-plant-m-sand-for-concrete', 'local-m-sand-plant-p-sand-for-plastering', 'local-quarry-stone-dust', 'local-quarry-granular-sub-base', 'local-quarry-wet-mix-macadam', 'local-quarry-rubble-stone', 'local-kiln-red-clay-brick', 'local-kiln-wire-cut-red-brick', 'local-fly-ash-unit-fly-ash-brick', 'local-block-works-solid-concrete-block', 'local-block-works-hollow-concrete-block', 'local-block-works-concrete-paver-block')
UNION ALL
SELECT 'their variants', count(*) FROM professional.catalog_product_variants v
  JOIN professional.catalog_products x ON x.id = v.product_id
 WHERE x.country_code = 'IN' AND x.slug IN ('local-quarry-crushed-stone-aggregate', 'local-quarry-river-sand', 'local-m-sand-plant-m-sand-for-concrete', 'local-m-sand-plant-p-sand-for-plastering', 'local-quarry-stone-dust', 'local-quarry-granular-sub-base', 'local-quarry-wet-mix-macadam', 'local-quarry-rubble-stone', 'local-kiln-red-clay-brick', 'local-kiln-wire-cut-red-brick', 'local-fly-ash-unit-fly-ash-brick', 'local-block-works-solid-concrete-block', 'local-block-works-hollow-concrete-block', 'local-block-works-concrete-paver-block');

-- 4o. Reachable from the supplier's dropdowns: active category > subcategory >
--     brand > product (> an active variant when it has variants). Expected: no rows.
SELECT x.slug, c.is_active AS category_active, s.is_active AS subcategory_active,
       b.is_active AS brand_active, x.is_active AS product_active
  FROM professional.catalog_products x
  JOIN professional.catalog_subcategories s ON s.id = x.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  JOIN professional.catalog_brands b        ON b.id = x.brand_id
 WHERE x.country_code = 'IN' AND x.slug IN ('local-quarry-crushed-stone-aggregate', 'local-quarry-river-sand', 'local-m-sand-plant-m-sand-for-concrete', 'local-m-sand-plant-p-sand-for-plastering', 'local-quarry-stone-dust', 'local-quarry-granular-sub-base', 'local-quarry-wet-mix-macadam', 'local-quarry-rubble-stone', 'local-kiln-red-clay-brick', 'local-kiln-wire-cut-red-brick', 'local-fly-ash-unit-fly-ash-brick', 'local-block-works-solid-concrete-block', 'local-block-works-hollow-concrete-block', 'local-block-works-concrete-paver-block')
   AND (NOT c.is_active OR NOT s.is_active OR NOT x.is_active OR NOT b.is_active
        OR (EXISTS (SELECT 1 FROM professional.catalog_product_variants v0 WHERE v0.product_id = x.id)
            AND NOT EXISTS (SELECT 1 FROM professional.catalog_product_variants v
                             WHERE v.product_id = x.id AND v.is_active)));

-- 4j. Duplicates across India's catalog (expected: every row 0).
SELECT 'product slug' AS natural_key, count(*) AS duplicates
  FROM (SELECT slug FROM professional.catalog_products WHERE country_code = 'IN' GROUP BY slug HAVING count(*) > 1) d
UNION ALL
SELECT 'product name (active)', count(*)
  FROM (SELECT normalized_name FROM professional.catalog_products WHERE country_code = 'IN' AND is_active
         GROUP BY normalized_name HAVING count(*) > 1) d
UNION ALL
SELECT 'brand name', count(*)
  FROM (SELECT lower(name) FROM professional.catalog_brands GROUP BY lower(name) HAVING count(*) > 1) d;
