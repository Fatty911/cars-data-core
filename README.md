# cars-data-core

Market-neutral processing for vehicle catalogues. The Python module validates batches, orders recovery, checks asset integrity, reconciles partial updates and verifies observation coverage. The browser module groups comparable evidence and handles range filters and stable multi-level sorts.

Change the modules here, increment VERSION and run the Python and Node tests in the release workflow. A passing main revision publishes a versioned GitHub Release. Consumers check for new releases independently and keep an offline copy bound to the version and both SHA-256 digests in cars-core.lock.json. An upgrade replaces only the shared Python module, the marked browser block and the lock. Each consumer owns its adapters, tests and publication policy.

Run `python tools/sync_cars_core.py check` in a consumer to check the installed bytes. Run `python tools/sync_cars_core.py update` in a clean checkout to test the latest release. Use `--source` with a local core checkout for development. The updater itself is reviewed separately when its contract changes.
