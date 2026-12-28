"""A damaged history database is kept aside and replaced; anything else isn't."""

import asyncio
import os
import sqlite3
import time

import pytest

from app.core import timeseries
from app.core.timeseries import TimeSeriesStore


async def _record(store, count=3, start=0):
    now = time.time() - 60
    for i in range(start, start + count):
        await store.record_sample("g", now + i, 100.0, 200.0, 0.0, 100.0, 50.0, "UTC")


async def _samples(store):
    return len((await store.get_samples(gateway="g"))["samples"])


def _kept(tmp_path):
    return sorted(
        p.name
        for p in tmp_path.glob("ts.db.damaged-*")
        if not p.name.endswith(("-wal", "-shm"))
    )


async def _healthy_file(path, count=200, start=0):
    store = TimeSeriesStore(str(path))
    await _record(store, count, start)
    await store.stop()


def _garbage(path):
    path.write_bytes(os.urandom(50_000))


def _truncated(path):
    data = path.read_bytes()
    path.write_bytes(data[: len(data) // 2])


@pytest.mark.asyncio
@pytest.mark.parametrize("damage", [_garbage, _truncated])
async def test_damaged_file_is_kept_and_history_restarts(tmp_path, damage):
    path = tmp_path / "ts.db"
    await _healthy_file(path)
    damage(path)
    before = path.read_bytes()

    store = TimeSeriesStore(str(path))
    try:
        await _record(store, 4)  # the first write finds the damage
        assert await _samples(store) == 3
        kept = _kept(tmp_path)
        assert len(kept) == 1
        assert (tmp_path / kept[0]).read_bytes() == before
    finally:
        await store.stop()

    reopened = TimeSeriesStore(str(path))
    try:
        assert await _samples(reopened) == 3
        assert _kept(tmp_path) == kept
    finally:
        await reopened.stop()


@pytest.mark.asyncio
@pytest.mark.parametrize("found_by", ["chart", "status"])
async def test_query_that_finds_damage_starts_recovery(tmp_path, found_by):
    """Damage in old rows breaks the charts while new samples still save."""
    path = tmp_path / "ts.db"
    await _healthy_file(path, 2000, start=-3000)
    conn = sqlite3.connect(path)
    roots = [r[0] for r in conn.execute("SELECT rootpage FROM sqlite_master")]
    pages = conn.execute("PRAGMA page_count").fetchone()[0]
    conn.close()
    store = TimeSeriesStore(str(path))
    assert (await store.get_samples(limit=1))["count"] == 1  # reader is open
    with open(path, "r+b") as f:
        middle = range(max(roots) + 5, pages - 5)
        assert len(middle) > 10
        for page in middle:
            f.seek((page - 1) * 4096)
            f.write(os.urandom(4096))
    try:
        await _record(store, 1)
        assert store._write_failures == 0  # recording doesn't notice
        if found_by == "status":
            await store.status()  # hides the error from its caller
        else:
            with pytest.raises(sqlite3.DatabaseError):
                await store.get_samples(limit=10_000)
        await _record(store, 3)
        assert len(_kept(tmp_path)) == 1
        assert (await store.get_samples(limit=10_000))["count"] == 3
    finally:
        await store.stop()


@pytest.mark.asyncio
async def test_query_on_the_writer_connection_notes_damage(tmp_path):
    """Without a read-only connection, a query that fails to open the file and
    returns an empty result still starts recovery."""
    path = tmp_path / "ts.db"
    _garbage(path)
    store = TimeSeriesStore(str(path))
    store._read_unavailable = True
    try:
        assert (await store.get_samples())["samples"] == []
        assert store._damaged
    finally:
        await store.stop()


@pytest.mark.asyncio
async def test_second_damaged_copy_does_not_replace_the_first(tmp_path):
    path = tmp_path / "ts.db"
    contents = set()
    for _ in range(2):  # both within a second
        _garbage(path)
        contents.add(path.read_bytes())
        store = TimeSeriesStore(str(path))
        await _record(store, 2)
        await store.stop()
    assert {(tmp_path / name).read_bytes() for name in _kept(tmp_path)} == contents


@pytest.mark.asyncio
async def test_damage_while_running_with_a_reader_open(tmp_path):
    path = tmp_path / "ts.db"
    store = TimeSeriesStore(str(path))
    signal = {("PW1", "temp"): 25.0}
    now = time.time()
    try:
        await _record(store, 5)
        assert await store.record_signal_sample("g", now - 600, signal)
        assert await _samples(store) == 5  # opens the read connection
        store._conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        with open(path, "r+b") as f:
            f.write(os.urandom(path.stat().st_size))
        store._damaged = True
        queries = [_samples(store) for _ in range(20)]
        results = await asyncio.gather(
            _record(store, 3, start=10), *queries, return_exceptions=True
        )
        assert results[0] is None  # recording never raises
        for result in results[1:]:  # a query can still hit the old file
            assert isinstance(result, sqlite3.DatabaseError) or result <= 5
        assert await _samples(store) == 3  # the new file, not the old one
        assert await store.record_signal_sample("g", now, signal)
        series = (await store.get_signal_series())["series"]
        assert [s["metric"] for s in series] == ["temp"]
        assert len(_kept(tmp_path)) == 1
    finally:
        await store.stop()


@pytest.mark.asyncio
@pytest.mark.skipif(timeseries.fcntl is None, reason="no file locks on Windows")
async def test_two_servers_recover_the_same_file_once(tmp_path):
    """Both find the damage at the same moment; only one may move the file."""
    for attempt in range(20):
        folder = tmp_path / str(attempt)
        folder.mkdir()
        path = folder / "ts.db"
        _garbage(path)
        stores = [TimeSeriesStore(str(path)) for _ in range(2)]
        try:
            await asyncio.gather(*(_record(s, 2) for s in stores))
            await asyncio.gather(*(_record(s, 2, start=10) for s in stores))
            assert len(_kept(folder)) == 1
            assert not any(s._recovery_off for s in stores)
            for store in stores:
                assert (await store.get_samples(gateway="g"))["samples"]
        finally:
            for store in stores:
                await store.stop()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["moved", "deleted", "restored"])
async def test_replaced_file_is_followed(tmp_path, change):
    """SQLite keeps writing to a file that was renamed or deleted."""
    path = tmp_path / "ts.db"
    backup = tmp_path / "backup.db"
    await _healthy_file(backup, 5, start=-100)
    store = TimeSeriesStore(str(path))
    try:
        await _record(store, 3)
        assert await _samples(store) == 3  # opens the read connection
        for suffix in ("", "-wal", "-shm"):
            if change == "deleted":
                os.remove(f"{path}{suffix}")
            else:
                os.rename(f"{path}{suffix}", tmp_path / f"old.db{suffix}")
        if change == "restored":
            os.rename(backup, path)
        await store.maintenance()
        await _record(store, 2, start=10)
        assert await _samples(store) == (7 if change == "restored" else 2)
        conn = sqlite3.connect(path)
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        conn.close()
    finally:
        await store.stop()


@pytest.mark.asyncio
@pytest.mark.parametrize("servers", [1, 2])
async def test_restoring_only_the_database_file(tmp_path, servers):
    """The old file's -wal and -shm must not be applied to the restored one."""
    path = tmp_path / "ts.db"
    backup = tmp_path / "backup.db"
    await _healthy_file(backup, 300, start=-5000)
    stores = [TimeSeriesStore(str(path)) for _ in range(servers)]
    try:
        await _record(stores[0], 400)
        stores[0]._conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        for n, store in enumerate(stores):
            await _record(store, 3, start=1000 + 10 * n)  # only in the log
        os.replace(path, tmp_path / "old.db")
        os.replace(backup, path)
        for n, store in enumerate(stores):
            await store.maintenance()
            await _record(store, 2, start=2000 + 10 * n)
        assert await _samples(stores[0]) == 300 + 2 * servers
    finally:
        for store in stores:
            await store.stop()
    for name, rows in (("ts.db", 300 + 2 * servers), ("old.db", 400 + 3 * servers)):
        conn = sqlite3.connect(tmp_path / name)
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert conn.execute("SELECT COUNT(*) FROM samples").fetchone()[0] == rows
        conn.close()
    assert _kept(tmp_path) == []


@pytest.mark.asyncio
async def test_unchanged_file_is_not_reopened(tmp_path):
    store = TimeSeriesStore(str(tmp_path / "ts.db"))
    try:
        await _record(store, 2)
        conn = store._conn
        await store.maintenance()
        assert store._conn is conn
    finally:
        await store.stop()


@pytest.mark.asyncio
async def test_sound_file_is_never_moved(tmp_path):
    """A passing read error reported as damage keeps the history."""
    store = TimeSeriesStore(str(tmp_path / "ts.db"))
    try:
        await _record(store, 3)
        store._note_write_failure(sqlite3.DatabaseError("malformed"))
        assert store._damaged
        await _record(store, 2, start=10)
        assert await _samples(store) == 5
        assert _kept(tmp_path) == []
    finally:
        await store.stop()


@pytest.mark.parametrize(
    "code, message, damaged",
    [
        (13, "database or disk is full", False),
        (5, "database is locked", False),
        (10, "disk I/O error", False),
        (11, "database disk image is malformed", True),
        (26, "file is not a database", True),
    ],
)
def test_only_damage_counts_as_damage(code, message, damaged):
    error = sqlite3.DatabaseError(message)  # Python 3.10: message only
    assert timeseries._is_damage(error) is damaged
    error.sqlite_errorcode = code
    assert timeseries._is_damage(error) is damaged


@pytest.mark.asyncio
async def test_stops_after_three_damaged_copies(tmp_path, caplog):
    path = tmp_path / "ts.db"
    for day in (1, 2, 3):
        (tmp_path / f"ts.db.damaged-2026120{day}-000000").write_bytes(b"x")
    _garbage(path)
    before = path.read_bytes()
    store = TimeSeriesStore(str(path))
    try:
        await _record(store, 5)
        assert len(_kept(tmp_path)) == 3
        assert path.read_bytes() == before
        assert caplog.text.count("could not be moved") == 1
    finally:
        await store.stop()
