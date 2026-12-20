from pathlib import Path

from bench import seed_corpus


def test_seed_corpus_slug_always_identifies_the_same_geometry(monkeypatch):
    instances = Path(seed_corpus.__file__).resolve().parents[1] / "benchmarks" / "instances"
    # The seeder uses the same benchmark file at its container path.
    def open_instance(path, *args, **kwargs):
        assert path == "/app/benchmarks/instances/shirts.json"
        return (instances / "shirts.json").open(*args, **kwargs)

    monkeypatch.setattr(seed_corpus, "open", open_instance, raising=False)
    by_slug = {}
    for case in "ABCDEFGHIJK":
        files, _, _, _ = seed_corpus.case_files(case)
        if case == "I":
            assert files[0]["slug"] == "esicup1"
        for file in files:
            slug = file["slug"]
            original_case, original_parts = by_slug.setdefault(slug, (case, file["parts"]))
            assert original_parts == file["parts"], (
                f"slug {slug!r} maps to different geometries in T-{original_case} and T-{case}"
            )
