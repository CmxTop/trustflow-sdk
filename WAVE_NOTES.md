# Wave close-out

917, 916, 915, 914
Real code fixes for #921, #920, #919, #918.

- #921: retry helper and transient classifier no longer retry TypeError/RangeError or client-side argument/type/encoding mismatches
- #920: simulation error path extracts Soroban diagnostic events and includes them in the thrown/returned error
- #919: spec upgrade detection persists a content hash; missing cache is treated as first-fetch (unknown), not upgrade
- #918: spec parser and bindings generator handle zero-arg methods (empty inputs/outputs arrays)
930, 929, 928, 927
#230 #909 #912 #913
