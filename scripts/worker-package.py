"""Build or inspect one AMP worker archive. No files are extracted or run."""
import argparse
import hashlib
import json
from pathlib import Path
import stat
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

MAX_WORKER = 256 * 1024 * 1024
MAX_NOTICE = 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def pack(archive, worker, executable, notice):
    entries = [(worker, executable, MAX_WORKER, 0o755)]
    if notice:
        entries.append(("NOTICE.txt", notice, MAX_NOTICE, 0o644))
    archive.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive, "w", allowZip64=False) as out:
        for name, source, limit, mode in entries:
            require(source.is_file() and not source.is_symlink(), f"Expected a regular file: {source}")
            require(0 < source.stat().st_size <= limit, f"Invalid {name} size")
            # Keep ZIP bytes independent of checkout times and host permissions.
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | mode) << 16
            out.writestr(entry, source.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)


def fingerprint(stream):
    digest = hashlib.sha256()
    size = 0
    while data := stream.read(1024 * 1024):
        digest.update(data)
        size += len(data)
    return size, digest.hexdigest()


def inspect(archive, worker):
    require(archive.is_file() and not archive.is_symlink(), f"Missing regular worker package: {archive}")
    require(0 < archive.stat().st_size <= MAX_WORKER, "Worker ZIP exceeds 256 MiB")
    with archive.open("rb") as raw:
        size, digest = fingerprint(raw)
        with ZipFile(raw) as zip_file:
            names = zip_file.namelist()
            require(sorted(names) in ([worker], ["NOTICE.txt", worker]), "Unexpected worker ZIP entries")
            for entry in zip_file.infolist():
                limit = MAX_WORKER if entry.filename == worker else MAX_NOTICE
                require(0 < entry.file_size <= limit, f"Invalid {entry.filename} size")
                require(entry.orig_filename == entry.filename and not entry.flag_bits & 1,
                        "Invalid or encrypted ZIP entry")
                require(entry.compress_type in (ZIP_STORED, ZIP_DEFLATED), "Unsupported ZIP compression")
                require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG),
                        "Expected regular files in worker ZIP")
                with zip_file.open(entry) as stream:
                    if entry.filename == worker:
                        worker_size, worker_digest = fingerprint(stream)
                        require(worker_size == entry.file_size, "Truncated worker")
                    else:
                        stream.read().decode("utf-8")
    return dict(bytes=size, sha256=digest, workerBytes=worker_size, workerSha256=worker_digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["pack", "inspect"])
    parser.add_argument("target", choices=["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu",
                                           "x86_64-apple-darwin", "aarch64-apple-darwin"])
    parser.add_argument("archive", type=Path)
    parser.add_argument("executable", type=Path, nargs="?")
    parser.add_argument("notice", type=Path, nargs="?")
    args = parser.parse_args()
    worker = "worker.exe" if "windows" in args.target else "worker"
    if args.action == "pack":
        if args.executable is None:
            parser.error("pack requires a standalone executable")
        pack(args.archive, worker, args.executable, args.notice)
    print(json.dumps(inspect(args.archive, worker)))
