"""GridFS uses a single tenant and version for both metadata and bytes."""
from types import SimpleNamespace

import pytest
from gridfs.errors import NoFile

from worker_common import crypto


class Cursor(list):
    def sort(self, field, direction):
        assert (field, direction) == ("uploadDate", -1)
        return Cursor(sorted(self, key=lambda version: version._id, reverse=True))

    def limit(self, n):
        return Cursor(self[:n])


class Bucket:
    def __init__(self):
        self.versions = [
            SimpleNamespace(_id=i, filename=name, metadata={"ownerId": owner},
                            read=lambda i=i: bytes([i]))
            for i, owner, name in [(1, "A", "part"), (2, "A", "part"), (3, "B", "part"),
                                   (4, None, "part"), (5, "A", "other")]
        ]

    def find(self, query):
        return Cursor(v for v in self.versions if v.filename == query["filename"]
                      and v.metadata["ownerId"] == query["metadata.ownerId"])

    def delete(self, ident):
        self.versions = [v for v in self.versions if v._id != ident]


def test_read_latest_owned_version_only():
    bucket = Bucket()
    assert crypto.read_gridfs(bucket, "part", "A") == bytes([2])
    assert crypto.read_gridfs(bucket, "part", "B") == bytes([3])
    with pytest.raises(NoFile):
        crypto.read_gridfs(bucket, "part", "C")
    bucket.versions[1].metadata["enc"] = True
    with pytest.raises(crypto.VaultLockedError):
        crypto.read_gridfs(bucket, "part", "A")
    assert crypto.read_gridfs(bucket, "part", "B") == bytes([3])


def test_delete_all_and_only_matching_versions():
    bucket = Bucket()
    crypto.delete_owned_gridfs(bucket, "part", "A")
    crypto.delete_owned_gridfs(bucket, "part", "A")
    assert [v._id for v in bucket.versions] == [3, 4, 5]


@pytest.mark.parametrize("owner", [None, "", {"id": "A"}])
def test_missing_or_malformed_owner_cannot_match_unowned_data(owner):
    bucket = Bucket()
    with pytest.raises(ValueError):
        crypto.read_gridfs(bucket, "part", owner)
    with pytest.raises(ValueError):
        crypto.delete_owned_gridfs(bucket, "part", owner)
    assert len(bucket.versions) == 5
