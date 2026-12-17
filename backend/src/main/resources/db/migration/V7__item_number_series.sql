-- Optional custom number series per stall (e.g. 1001–1099). New items in the stall take the next free number in it.
-- Both NULL = the default series (first stall 101–199, second 201–299…).
ALTER TABLE stalls ADD COLUMN code_from INT, ADD COLUMN code_to INT;
ALTER TABLE stalls ADD CONSTRAINT stalls_code_series CHECK (
  (code_from IS NULL AND code_to IS NULL)
  OR (code_from BETWEEN 1 AND 99999 AND code_to BETWEEN code_from AND 99999));
