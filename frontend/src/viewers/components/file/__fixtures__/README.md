# ACD browsing fixture

`acd-fbd-context.json` contains the authored `aoi-context` input map from
Ladder Visualizer's `tests/fixtures/exploded-preview/fbd-context/cases.json` at
commit `db11975a126af059cd9f1aecfd7ee19471a26bd2`.

The source fixture is redistributable under that repository's AGPL license.
It uses sanitized, authored FBD topology and synthetic scope shadows. It does
not contain private project data or an ACD binary. These inputs test context
resolution and rendering; they do not establish Studio importability or SDK
source authenticity.

The Explorer tests add a second sheet and an unrelated large default to test
navigation and bounded reads. The backend capture is mocked as verified;
publisher-signature validation belongs to the Go service tests.
