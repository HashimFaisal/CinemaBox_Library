-- Identity registry, Phase 2 (src/registry.js, src/linker.js).
--
-- dubbed is now the copy rank of a title, lower wins an external id:
--   0  original (or a title whose language matches the work)
--   1  Arabic-only title of a non-Arabic work (e.g. a Turkish series listed
--      only as "بائعة الزهور" while "Çiçekçi Kız-بائعة الزهور" is the original)
--   2  dubbed copy ("... مدبلج"), which was 1 before this migration
-- linker: version of the matching rules (linker.js LINKER_VERSION) that made
--   the row, so titles left unlinked by older rules are checked again.

UPDATE claims SET dubbed = 2 WHERE dubbed = 1;
UPDATE titles SET dubbed = 2 WHERE dubbed = 1;
ALTER TABLE titles ADD COLUMN linker INTEGER NOT NULL DEFAULT 1;
