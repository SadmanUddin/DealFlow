def image($name):
  type == "string" and test("^ghcr\\.io/sadmanuddin/dealflow-" + $name + "@sha256:[a-f0-9]{64}\\z");
type == "object" and
  (keys == ["commit", "images", "run_id", "schema", "version"]) and
  .schema == 1 and
  (.version | type == "string" and test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\z") and length <= 60) and
  (.commit | type == "string" and test("^[a-f0-9]{40}\\z")) and
  (.run_id | type == "string" and test("^[1-9][0-9]{0,19}\\z")) and
  (.images | type == "object" and keys == ["backend", "clamav", "frontend"]) and
  (.images.backend | image("backend")) and
  (.images.frontend | image("frontend")) and
  (.images.clamav | image("clamav"))
