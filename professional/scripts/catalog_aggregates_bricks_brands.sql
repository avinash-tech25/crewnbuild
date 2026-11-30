-- #############################################################################
--  CREWNBUILD -- MASTER CATALOG: BRANDS FOR AGGREGATES AND BRICKS (India, 'IN')
--  Database: crewnbuild (or crewnbuild_test)   Schema: professional   PostgreSQL 18
--
--  Run AFTER professional/scripts/catalog_aggregates_bricks_pipes.sql, whose
--  generic products this file copies. Neither that file nor the seed is changed.
--
--  At the supplier's Add Product > Brand step, Aggregates and Bricks offered only
--  "Generic (no brand)" except in AAC Blocks and Hollow Clay Blocks. The Brand step
--  lists the brands an active product of the subcategory uses, so each new brand
--  comes with one branded product next to every generic product:
--
--    Brands      Local Quarry, Local M-Sand Plant, Local Kiln, Local Fly Ash Unit,
--                Local Block Works                                   5 rows
--    Products    Aggregates 8 (Local Quarry 6, Local M-Sand Plant 2)
--                Bricks     6 (Local Kiln 2, Local Fly Ash Unit 1, Local Block Works 3)
--                                                                    14 rows
--    Variants    copied from the generic products: Coarse Aggregate 5, Solid and
--                Hollow Concrete Block 3 + 3, Concrete Paver Block 2   13 rows
--    Total                                                            32 rows
--
--  Rules followed (as the first file does):
--    * Insert only. No existing row is updated or deleted: the generic products stay
--      exactly as they are. catalog_products is unique on (country_code, slug) through
--      a PARTIAL index, so it uses WHERE NOT EXISTS; brands and variants use
--      ON CONFLICT DO NOTHING.
--    * A branded product copies its generic product's subcategory, unit, product type,
--      standard code, specifications, returns policy and variants (slug, name,
--      specifications, sort order, active flag) straight from the database, so the
--      two cannot differ. Only the slug, name, descriptions and brand are its own.
--    * normalized_name, search_keywords, highlights and faqs are built exactly as the
--      first file (and master_catalog_seed.sql) builds them.
--    * AAC Blocks and Hollow Clay Blocks, which already have branded products, get
--      nothing. A subcategory that has gained any other branded product since the
--      first file ran stops the run (guard), rather than being guessed about.
--    * Images, logos, supplier listings and price tiers are never written.
--    * All five brands are demo data, not real companies, and say so in their
--      manufacturer and description.
--
--  HOW TO RUN (from the repository root, after the first file)
--    psql -d crewnbuild -v ON_ERROR_STOP=1 -f professional/scripts/catalog_aggregates_bricks_brands.sql
--
--  DRY RUN: change the last line "COMMIT;" to "ROLLBACK;" and run it. Every
--  check below still runs and prints its result, then nothing is kept.
--  Any error (a failed guard included) aborts the transaction, so nothing is
--  written; with ON_ERROR_STOP the run also stops at once.
--
--  SAFE TO RUN AGAIN: a second run adds 0 rows and prints the same checks.
-- #############################################################################

SET client_encoding = 'UTF8';

BEGIN;

-- =============================================================================
-- 1. THE DATA (temporary tables, private to this run, dropped at the end)
-- =============================================================================

-- Brand slugs are global; none of these is used by the seed or the first file.
CREATE TEMP TABLE new_brands (
    slug         text PRIMARY KEY,
    name         text NOT NULL,
    manufacturer text NOT NULL,
    description  text NOT NULL,
    sort_order   integer NOT NULL
) ON COMMIT DROP;

INSERT INTO new_brands VALUES
-- Aggregates
('local-quarry',       'Local Quarry',       'Local quarry (demo data)',        'Local supplier brand, demo data.', 110),
('local-m-sand-plant', 'Local M-Sand Plant', 'Local M-Sand plant (demo data)',  'Local supplier brand, demo data.', 120),
-- Bricks (after Magicrete 210 ... Porotherm 240 from the first file)
('local-kiln',         'Local Kiln',         'Local brick kiln (demo data)',    'Local supplier brand, demo data.', 250),
('local-fly-ash-unit', 'Local Fly Ash Unit', 'Local fly ash unit (demo data)',  'Local supplier brand, demo data.', 260),
('local-block-works',  'Local Block Works',  'Local block works (demo data)',   'Local supplier brand, demo data.', 270);

-- The first file's <name>_uses text for the subcategories this file adds to: the
-- first highlight and the first FAQ, word for word.
CREATE TEMP TABLE sub_uses (
    category    text NOT NULL,
    subcategory text NOT NULL,
    uses        text NOT NULL,
    PRIMARY KEY (category, subcategory)
) ON COMMIT DROP;

INSERT INTO sub_uses VALUES
('aggregates', 'coarse-aggregate', 'Concrete for foundations, columns, beams and slabs, and road and drainage work'),
('aggregates', 'river-sand',       'Concrete, masonry mortar and plastering'),
('aggregates', 'm-sand',           'Concrete and masonry mortar, as a replacement for river sand'),
('aggregates', 'p-sand',           'Wall and ceiling plastering'),
('aggregates', 'stone-dust',       'Filling, levelling and bedding under paver blocks'),
('aggregates', 'gsb-wmm',          'Sub base and base layers of roads, driveways and yards'),
('aggregates', 'rubble-boulders',  'Rubble masonry foundations, retaining walls, plinth filling and soling'),
('bricks',     'red-clay-bricks',  'Load bearing and partition walls, compound walls and general masonry'),
('bricks',     'fly-ash-bricks',   'Load bearing and partition walls and general masonry'),
('bricks',     'concrete-blocks',  'Load bearing walls, partition walls and compound walls'),
('bricks',     'paver-blocks',     'Driveways, parking areas, footpaths and outdoor flooring');

-- One branded product per generic product. generic_slug names the row it copies;
-- keywords are the generic product's extra search words (the brand name is added
-- by the keyword builder, as every other name is).
CREATE TEMP TABLE new_products (
    slug              text PRIMARY KEY,
    name              text NOT NULL,
    category          text NOT NULL,
    subcategory       text NOT NULL,
    generic_slug      text NOT NULL UNIQUE,
    brand             text NOT NULL,
    keywords          text NOT NULL,
    short_description text NOT NULL,
    description       text NOT NULL
) ON COMMIT DROP;

INSERT INTO new_products VALUES
-- ---- Aggregates ----
('local-quarry-crushed-stone-aggregate', 'Local Quarry Crushed Stone Aggregate', 'aggregates', 'coarse-aggregate', 'crushed-stone-aggregate', 'local-quarry',
 'aggregate gitti jelly blue metal stone chips crushed stone',
 'Local Quarry crushed stone coarse aggregate (blue metal / jelly), sold by the tonne.',
 'Local Quarry crushed stone coarse aggregate conforming to IS 383:2016, for concrete, foundations and road work. Sold loose by the tonne in single nominal sizes.'),
('local-quarry-river-sand', 'Local Quarry River Sand', 'aggregates', 'river-sand', 'natural-river-sand', 'local-quarry',
 'sand reti balu river sand fine aggregate',
 'Local Quarry natural river sand (fine aggregate), sold by the tonne.',
 'Local Quarry natural river sand used as fine aggregate under IS 383:2016, for concrete, masonry mortar and plastering. Sold loose by the tonne.'),
('local-m-sand-plant-m-sand-for-concrete', 'Local M-Sand Plant M-Sand for Concrete', 'aggregates', 'm-sand', 'm-sand-for-concrete', 'local-m-sand-plant',
 'sand msand manufactured sand crushed sand reti fine aggregate',
 'Local M-Sand Plant manufactured sand for concrete and masonry, sold by the tonne.',
 'Local M-Sand Plant manufactured sand made by crushing stone, used as fine aggregate under IS 383:2016 in concrete and masonry mortar. Sold loose by the tonne.'),
('local-m-sand-plant-p-sand-for-plastering', 'Local M-Sand Plant P-Sand for Plastering', 'aggregates', 'p-sand', 'p-sand-for-plastering', 'local-m-sand-plant',
 'sand psand plastering sand plaster sand manufactured sand reti',
 'Local M-Sand Plant manufactured sand graded for plastering, sold by the tonne.',
 'Local M-Sand Plant manufactured sand graded for wall and ceiling plastering. Sold loose by the tonne.'),
('local-quarry-stone-dust', 'Local Quarry Stone Dust', 'aggregates', 'stone-dust', 'stone-dust', 'local-quarry',
 'stone dust quarry dust crusher dust',
 'Local Quarry stone dust, sold by the tonne.',
 'Local Quarry stone dust from crushing stone, for filling, levelling and bedding under paver blocks. Sold loose by the tonne.'),
('local-quarry-granular-sub-base', 'Local Quarry Granular Sub Base (GSB)', 'aggregates', 'gsb-wmm', 'granular-sub-base', 'local-quarry',
 'gsb granular sub base road base',
 'Local Quarry granular sub base material for roads and yards, sold by the tonne.',
 'Local Quarry granular sub base material for the sub base layer of roads, driveways and yards. Sold loose by the tonne.'),
('local-quarry-wet-mix-macadam', 'Local Quarry Wet Mix Macadam (WMM)', 'aggregates', 'gsb-wmm', 'wet-mix-macadam', 'local-quarry',
 'wmm wet mix macadam road base',
 'Local Quarry wet mix macadam for road and yard base layers, sold by the tonne.',
 'Local Quarry wet mix macadam for the base layer of roads, driveways and yards. Sold loose by the tonne.'),
('local-quarry-rubble-stone', 'Local Quarry Rubble Stone', 'aggregates', 'rubble-boulders', 'rubble-stone', 'local-quarry',
 'rubble boulders stone size stone soling',
 'Local Quarry rubble stone for masonry, soling and filling, sold by the tonne.',
 'Local Quarry rubble stone for rubble masonry foundations, retaining walls, plinth filling and soling. Sold loose by the tonne.'),

-- ---- Bricks ----
('local-kiln-red-clay-brick', 'Local Kiln Red Clay Brick', 'bricks', 'red-clay-bricks', 'red-clay-brick', 'local-kiln',
 'brick bricks eent int red brick clay brick',
 'Local Kiln common burnt clay building brick.',
 'Local Kiln common burnt clay building brick conforming to IS 1077, for load bearing and partition walls and general masonry.'),
('local-kiln-wire-cut-red-brick', 'Local Kiln Wire Cut Red Brick', 'bricks', 'red-clay-bricks', 'wire-cut-red-brick', 'local-kiln',
 'brick bricks eent int wire cut machine made brick',
 'Local Kiln wire cut burnt clay building brick.',
 'Local Kiln machine extruded, wire cut burnt clay building brick conforming to IS 1077, for walls and exposed brickwork.'),
('local-fly-ash-unit-fly-ash-brick', 'Local Fly Ash Unit Fly Ash Brick', 'bricks', 'fly-ash-bricks', 'fly-ash-brick', 'local-fly-ash-unit',
 'brick bricks fly ash flyash eent int',
 'Local Fly Ash Unit fly ash building brick.',
 'Local Fly Ash Unit fly ash brick conforming to IS 12894, for load bearing and partition walls and general masonry.'),
('local-block-works-solid-concrete-block', 'Local Block Works Solid Concrete Block', 'bricks', 'concrete-blocks', 'solid-concrete-block', 'local-block-works',
 'concrete block solid block cement block',
 'Local Block Works solid concrete masonry block, 400 x 200 mm face.',
 'Local Block Works solid concrete masonry block conforming to IS 2185 (Part 1), for load bearing, partition and compound walls.'),
('local-block-works-hollow-concrete-block', 'Local Block Works Hollow Concrete Block', 'bricks', 'concrete-blocks', 'hollow-concrete-block', 'local-block-works',
 'concrete block hollow block cement block',
 'Local Block Works hollow concrete masonry block, 400 x 200 mm face.',
 'Local Block Works hollow concrete masonry block conforming to IS 2185 (Part 1), for load bearing, partition and compound walls.'),
('local-block-works-concrete-paver-block', 'Local Block Works Concrete Paver Block', 'bricks', 'paver-blocks', 'concrete-paver-block', 'local-block-works',
 'paver block pavers interlocking paving',
 'Local Block Works precast concrete paver block, priced per square foot.',
 'Local Block Works precast concrete paver block conforming to IS 15658, for driveways, parking areas, footpaths and outdoor flooring. Priced per square foot laid.');

-- =============================================================================
-- 2. GUARDS: stop, writing nothing, if this database or these lists are not
--    what the script expects.
-- =============================================================================
DO $guard$
DECLARE
    v_list text;
BEGIN
    IF current_database() NOT IN ('crewnbuild', 'crewnbuild_test') THEN
        RAISE EXCEPTION 'WRONG DATABASE: connected to "%", expected "crewnbuild" or "crewnbuild_test".', current_database();
    END IF;

    SELECT string_agg(name, ', ') INTO v_list
      FROM (VALUES ('catalog_categories'), ('catalog_subcategories'), ('catalog_brands'), ('catalog_units'),
                   ('catalog_products'), ('catalog_product_variants')) AS t(name)
     WHERE to_regclass('professional.' || name) IS NULL;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Missing table(s) professional.%. Run the Professional migrations first.', v_list;
    END IF;

    -- The lists must agree with each other and with the request.
    SELECT string_agg(p.slug, ', ') INTO v_list FROM new_products p
     WHERE NOT EXISTS (SELECT 1 FROM new_brands b WHERE b.slug = p.brand)
        OR NOT EXISTS (SELECT 1 FROM sub_uses u WHERE u.category = p.category AND u.subcategory = p.subcategory)
        OR p.category NOT IN ('aggregates', 'bricks')
        OR p.subcategory IN ('aac-blocks', 'hollow-clay-blocks')
        OR (p.brand = 'local-m-sand-plant' AND p.subcategory NOT IN ('m-sand', 'p-sand'))
        OR p.slug = p.generic_slug;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Product(s) with an unlisted brand or subcategory, in a subcategory this file must not touch, or reusing the generic slug: %', v_list;
    END IF;
    SELECT string_agg(b.slug, ', ') INTO v_list FROM new_brands b
     WHERE NOT EXISTS (SELECT 1 FROM new_products p WHERE p.brand = b.slug);
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Brand(s) with no product (the Brand step would never show them): %', v_list;
    END IF;

    -- Every generic product to copy must be in the catalog, where the list says, generic and active.
    SELECT string_agg(p.generic_slug, ', ') INTO v_list
      FROM new_products p
     WHERE NOT EXISTS (
            SELECT 1
              FROM professional.catalog_products g
              JOIN professional.catalog_subcategories s ON s.id = g.subcategory_id
              JOIN professional.catalog_categories c    ON c.id = s.category_id
             WHERE g.country_code = 'IN' AND g.slug = p.generic_slug
               AND c.country_code = 'IN' AND c.slug = p.category AND s.slug = p.subcategory
               AND g.brand_id IS NULL AND g.is_active AND g.unit_id IS NOT NULL);
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Generic product(s) missing, moved, branded, inactive or without a unit: %. Run catalog_aggregates_bricks_pipes.sql first.', v_list;
    END IF;

    -- Only subcategories with generic products alone (this file's own rows aside).
    SELECT string_agg(DISTINCT c.slug || '/' || s.slug || ' (' || x.slug || ')', ', ') INTO v_list
      FROM professional.catalog_products x
      JOIN professional.catalog_subcategories s ON s.id = x.subcategory_id
      JOIN professional.catalog_categories c    ON c.id = s.category_id
      JOIN sub_uses u                           ON u.category = c.slug AND u.subcategory = s.slug
     WHERE c.country_code = 'IN' AND x.brand_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM new_products p WHERE p.slug = x.slug);
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Subcategory(ies) already have branded products, so no brand is added here: %', v_list;
    END IF;

    -- Lengths (catalog and supplier listing columns).
    SELECT string_agg(p.slug, ', ') INTO v_list FROM new_products p
     WHERE length(p.name) > 160 OR length(p.slug) > 140;
    IF v_list IS NULL THEN
        SELECT string_agg(b.slug, ', ') INTO v_list FROM new_brands b
         WHERE length(b.slug) > 80 OR length(b.name) > 120 OR length(b.manufacturer) > 160;
    END IF;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Too long for the catalog or listing columns: %', v_list;
    END IF;

    -- A brand slug already used by a different brand.
    SELECT string_agg(b.slug || ' (is "' || x.name || '" / ' || coalesce(x.manufacturer, 'no manufacturer') || ')', ', ') INTO v_list
      FROM new_brands b JOIN professional.catalog_brands x ON x.slug = b.slug
     WHERE x.name <> b.name OR x.manufacturer IS DISTINCT FROM b.manufacturer;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Brand slug(s) already belong to another brand: %', v_list;
    END IF;
    -- The same brand name under another slug.
    SELECT string_agg(b.name || ' (already ' || x.slug || ')', ', ') INTO v_list
      FROM new_brands b JOIN professional.catalog_brands x ON lower(x.name) = lower(b.name) AND x.slug <> b.slug;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Brand name(s) already used by another brand: %', v_list;
    END IF;

    -- A product slug already in India's catalog somewhere else, or under another brand.
    SELECT string_agg(p.slug || ' (now in ' || coalesce(c.slug, '?') || '/' || coalesce(s.slug, '?')
                      || ', brand ' || coalesce(b.slug, 'generic') || ')', ', ') INTO v_list
      FROM new_products p
      JOIN professional.catalog_products x ON x.country_code = 'IN' AND x.slug = p.slug
      LEFT JOIN professional.catalog_subcategories s ON s.id = x.subcategory_id
      LEFT JOIN professional.catalog_categories c ON c.id = s.category_id
      LEFT JOIN professional.catalog_brands b ON b.id = x.brand_id
     WHERE c.slug IS DISTINCT FROM p.category OR s.slug IS DISTINCT FROM p.subcategory
        OR b.slug IS DISTINCT FROM p.brand;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Product slug(s) already used elsewhere in the catalog: %', v_list;
    END IF;
    -- An active product of the same name under another slug (the generic ones included).
    SELECT string_agg(p.name || ' (already ' || x.slug || ')', ', ') INTO v_list
      FROM new_products p
      JOIN professional.catalog_products x
        ON x.country_code = 'IN' AND x.is_active AND x.normalized_name = lower(btrim(p.name)) AND x.slug <> p.slug;
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Product name(s) already used by another active product: %', v_list;
    END IF;

    RAISE NOTICE 'Guards passed.';
END
$guard$;

-- =============================================================================
-- 3. INSERTS: only what is missing. Nothing is updated or deleted.
-- =============================================================================

-- Brands (logo_url is uploaded in Admin > Master Catalog > Brands)
INSERT INTO professional.catalog_brands (slug, name, manufacturer, description, sort_order, is_active)
SELECT b.slug, b.name, b.manufacturer, b.description, b.sort_order, true
  FROM new_brands b
ON CONFLICT (slug) DO NOTHING;

-- Products: partial unique index (country_code, slug), so WHERE NOT EXISTS. Everything
-- but the slug, name, descriptions and brand is the generic product's (g).
-- search_keywords, highlights and faqs are built as the first file builds them.
INSERT INTO professional.catalog_products
    (country_code, subcategory_id, brand_id, slug, name, normalized_name, short_description, description,
     product_type, standard_code, unit_id, specifications, search_keywords, highlights, faqs,
     returns_exchange_policy, is_active)
SELECT 'IN', g.subcategory_id, b.id, p.slug, p.name, lower(btrim(p.name)), p.short_description, p.description,
       g.product_type, g.standard_code, g.unit_id, g.specifications, kw.keywords, hl.highlights, fq.faqs,
       g.returns_exchange_policy, true
  FROM new_products p
  JOIN sub_uses ns                          ON ns.category = p.category AND ns.subcategory = p.subcategory
  JOIN professional.catalog_products g      ON g.country_code = 'IN' AND g.slug = p.generic_slug
  JOIN professional.catalog_subcategories s ON s.id = g.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  JOIN professional.catalog_units u         ON u.id = g.unit_id
  JOIN professional.catalog_brands b        ON b.slug = p.brand
  -- The generic product's active variant names: "Available as" and the search words.
  LEFT JOIN LATERAL (
        SELECT string_agg(gv.name, ', ' ORDER BY gv.sort_order, gv.name) AS sizes,
               string_agg(gv.name, ' ' ORDER BY gv.sort_order, gv.name)  AS names
          FROM professional.catalog_product_variants gv
         WHERE gv.product_id = g.id AND gv.is_active) v ON true
  -- Search keywords: the extra words plus every name the product is known by.
  CROSS JOIN LATERAL (
        SELECT string_agg(DISTINCT lower(word), ' ') AS keywords
          FROM regexp_split_to_table(
                   concat_ws(' ', p.keywords, p.name, b.name, c.name || ' ' || s.name,
                             g.product_type, g.standard_code, u.name, v.names),
                   '[^[:alnum:].]+') AS word
         WHERE word <> '') kw
  -- Highlights: its use, each specification, its standard, its sizes.
  CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(h.line ORDER BY h.ord, h.sub), '[]'::jsonb) AS highlights
          FROM (SELECT 1 AS ord, 0::bigint AS sub, ns.uses AS line
                UNION ALL
                SELECT 2, e.n, e.key || ': ' || e.value
                  FROM jsonb_each_text(g.specifications) WITH ORDINALITY AS e(key, value, n)
                UNION ALL
                SELECT 3, 0, 'Conforms to ' || g.standard_code
                UNION ALL
                SELECT 4, 0, 'Available as: ' || v.sizes) AS h
         WHERE h.line IS NOT NULL) hl
  -- FAQs: the same questions the first file asks; one with no answer is left out.
  CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('question', f.q, 'answer', f.ans) ORDER BY f.o), '[]'::jsonb) AS faqs
          FROM (VALUES (1, 'What is ' || p.name || ' used for?', ns.uses || '.'),
                       (3, 'Where can it be applied?', (g.specifications ->> 'Application') || '.'),
                       (4, 'Which standard does it conform to?', g.standard_code),
                       (5, 'Which sizes is it available in?', v.sizes || '.')) AS f(o, q, ans)
         WHERE f.ans IS NOT NULL) fq
 WHERE NOT EXISTS (SELECT 1 FROM professional.catalog_products x
                    WHERE x.country_code = 'IN' AND x.slug = p.slug);

-- Variants: every variant of the generic product, as it is (slug, name, specifications,
-- sort order, active flag), with the branded product's unit (the same unit).
INSERT INTO professional.catalog_product_variants (product_id, slug, name, unit_id, specifications, sort_order, is_active)
SELECT x.id, gv.slug, gv.name, x.unit_id, gv.specifications, gv.sort_order, gv.is_active
  FROM new_products p
  JOIN professional.catalog_products x         ON x.country_code = 'IN' AND x.slug = p.slug
  JOIN professional.catalog_products g         ON g.country_code = 'IN' AND g.slug = p.generic_slug
  JOIN professional.catalog_product_variants gv ON gv.product_id = g.id
ON CONFLICT (product_id, slug) DO NOTHING;

-- Every branded product must now match its generic product (subcategory, unit, type,
-- standard, specifications, policy, the same variant slugs) under its brand, and the
-- generic product must still be generic; otherwise the whole run is rolled back.
DO $after$
DECLARE
    v_list text;
BEGIN
    SELECT string_agg(p.slug, ', ') INTO v_list
      FROM new_products p
      JOIN professional.catalog_products g ON g.country_code = 'IN' AND g.slug = p.generic_slug
     WHERE g.brand_id IS NOT NULL
        OR NOT EXISTS (
            SELECT 1
              FROM professional.catalog_products x
              JOIN professional.catalog_brands b ON b.id = x.brand_id
             WHERE x.country_code = 'IN' AND x.slug = p.slug AND b.slug = p.brand AND x.is_active
               AND x.subcategory_id = g.subcategory_id
               AND x.unit_id = g.unit_id
               AND x.product_type IS NOT DISTINCT FROM g.product_type
               AND x.standard_code IS NOT DISTINCT FROM g.standard_code
               AND x.specifications = g.specifications
               AND x.returns_exchange_policy IS NOT DISTINCT FROM g.returns_exchange_policy)
        OR EXISTS (
            SELECT gv.slug FROM professional.catalog_product_variants gv WHERE gv.product_id = g.id
            EXCEPT
            SELECT v.slug FROM professional.catalog_product_variants v
              JOIN professional.catalog_products x ON x.id = v.product_id
             WHERE x.country_code = 'IN' AND x.slug = p.slug)
        OR EXISTS (
            SELECT v.slug FROM professional.catalog_product_variants v
              JOIN professional.catalog_products x ON x.id = v.product_id
             WHERE x.country_code = 'IN' AND x.slug = p.slug
            EXCEPT
            SELECT gv.slug FROM professional.catalog_product_variants gv WHERE gv.product_id = g.id);
    IF v_list IS NOT NULL THEN
        RAISE EXCEPTION 'Not a faithful branded copy of its generic product (rolled back): %', v_list;
    END IF;
    RAISE NOTICE 'Every branded product is in place and matches its generic product.';
END
$after$;

-- =============================================================================
-- 4. READ-ONLY CHECKS (each SELECT prints its own result)
--    Expected after a run on the first file's data: the numbers in the comments.
-- =============================================================================

-- 4a. The five brands and what uses them.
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

-- 4b. The Brand step per subcategory of Aggregates and Bricks: the brands an active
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

-- 4c. Each branded product beside its generic product (14 rows; every "same_*"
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
  FROM new_products p
  JOIN professional.catalog_products x    ON x.country_code = 'IN' AND x.slug = p.slug
  JOIN professional.catalog_products g    ON g.country_code = 'IN' AND g.slug = p.generic_slug
  JOIN professional.catalog_brands b      ON b.id = x.brand_id
  LEFT JOIN professional.catalog_units u  ON u.id = x.unit_id
 ORDER BY p.category, p.subcategory, p.slug;

-- 4d. Totals this file is responsible for (expected: 5 brands, 14 products, 13 variants).
SELECT 'brands (new slugs)' AS level, count(*) AS rows FROM professional.catalog_brands
 WHERE slug IN ('local-quarry', 'local-m-sand-plant', 'local-kiln', 'local-fly-ash-unit', 'local-block-works')
UNION ALL
SELECT 'branded products', count(*) FROM professional.catalog_products x
 WHERE x.country_code = 'IN' AND x.slug IN (SELECT slug FROM new_products)
UNION ALL
SELECT 'their variants', count(*) FROM professional.catalog_product_variants v
  JOIN professional.catalog_products x ON x.id = v.product_id
 WHERE x.country_code = 'IN' AND x.slug IN (SELECT slug FROM new_products);

-- 4e. Reachable from the supplier's dropdowns: active category > subcategory >
--     brand > product (> an active variant when it has variants). Expected: no rows.
SELECT x.slug, c.is_active AS category_active, s.is_active AS subcategory_active,
       b.is_active AS brand_active, x.is_active AS product_active
  FROM professional.catalog_products x
  JOIN professional.catalog_subcategories s ON s.id = x.subcategory_id
  JOIN professional.catalog_categories c    ON c.id = s.category_id
  JOIN professional.catalog_brands b        ON b.id = x.brand_id
 WHERE x.country_code = 'IN' AND x.slug IN (SELECT slug FROM new_products)
   AND (NOT c.is_active OR NOT s.is_active OR NOT x.is_active OR NOT b.is_active
        OR (EXISTS (SELECT 1 FROM professional.catalog_product_variants v0 WHERE v0.product_id = x.id)
            AND NOT EXISTS (SELECT 1 FROM professional.catalog_product_variants v
                             WHERE v.product_id = x.id AND v.is_active)));

-- 4f. Duplicates across India's catalog (expected: every row 0).
SELECT 'product slug' AS natural_key, count(*) AS duplicates
  FROM (SELECT slug FROM professional.catalog_products WHERE country_code = 'IN' GROUP BY slug HAVING count(*) > 1) d
UNION ALL
SELECT 'product name (active)', count(*)
  FROM (SELECT normalized_name FROM professional.catalog_products WHERE country_code = 'IN' AND is_active
         GROUP BY normalized_name HAVING count(*) > 1) d
UNION ALL
SELECT 'brand name', count(*)
  FROM (SELECT lower(name) FROM professional.catalog_brands GROUP BY lower(name) HAVING count(*) > 1) d;

-- Dry run: replace COMMIT with ROLLBACK.
COMMIT;
