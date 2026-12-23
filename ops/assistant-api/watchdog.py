#!/usr/bin/env python3
"""Watchdog for the assistant-api sentinel.

Heals the hosted forward after an environment restart, refuses a second
process, honours a stop file, and keeps the event cursor from moving
backwards. This file does not read or print the API token.
"""
import json
import os
import time


class Gate:
    def __init__(self, ok, reason, exit_code):
        self.ok = ok
        self.reason = reason
        self.exit_code = exit_code


class CursorStore:
    def __init__(self, path, now=None):
        self.path = path
        self.now = now or time.time
        self.saved_at = None

    def load(self):
        try:
            with open(self.path, encoding="utf-8") as fh:
                doc = json.load(fh)
            n = int(doc.get("cursor", 0))
            if n < 0:
                n = 0
            self.saved_at = float(doc.get("at", 0)) or None
            return n
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            return 0

    def commit(self, n, prev):
        try:
            n = int(n)
        except (TypeError, ValueError):
            return prev
        if n < prev:
            return prev
        parent = os.path.dirname(self.path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp = self.path + ".tmp"
        at = float(self.now())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"cursor": n, "at": at}, fh)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp, self.path)
        self.saved_at = at
        return n

    def fresh(self, max_age, now=None):
        if self.saved_at is None or not max_age or max_age < 0:
            return False
        clock = self.now() if now is None else now
        return (clock - self.saved_at) <= max_age


def pid_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


class Watchdog:
    def __init__(self, base_dir, spawn=None, alive=None, now=None, pid=None):
        self.base = base_dir
        self.spawn = spawn or (lambda: None)
        self.alive = alive or pid_alive
        self.now = now or time.time
        self.pid = os.getpid() if pid is None else pid
        self.cursor = CursorStore(os.path.join(base_dir, "cursor.json"), now=self.now)
        self.pid_path = os.path.join(base_dir, "watcher.pid")
        self.stop_path = os.path.join(base_dir, "STOP")
        self._child = None
        self.spawns = 0

    def stop_requested(self):
        return os.path.exists(self.stop_path)

    def _read_pid(self):
        try:
            raw = open(self.pid_path, encoding="utf-8").read().strip()
            return int(raw)
        except (OSError, ValueError):
            return None

    def acquire(self):
        if self.stop_requested():
            return Gate(False, "stop-gate", 0)
        holder = self._read_pid()
        if holder and holder != self.pid and self.alive(holder):
            return Gate(False, "duplicate", 1)
        os.makedirs(self.base, exist_ok=True)
        tmp = self.pid_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(str(self.pid) + "\n")
        os.replace(tmp, self.pid_path)
        return Gate(True, "acquired", 0)

    def _stop_child(self):
        child = self._child
        proc = getattr(child, "proc", child)
        if proc is not None and hasattr(proc, "terminate"):
            try:
                if proc.poll() is None:
                    proc.terminate()
            except OSError:
                pass
        self._child = None

    def child_alive(self):
        if self._child is None:
            return False
        poll = getattr(self._child, "poll", None)
        if callable(poll):
            return poll() is None
        return bool(getattr(self._child, "alive", False))

    def heal(self):
        if self.stop_requested():
            self._stop_child()
            return "stopped"
        if self.child_alive():
            return "healthy"
        self._child = self.spawn()
        self.spawns += 1
        return "restarted"

    def release(self):
        try:
            if self._read_pid() == self.pid:
                os.remove(self.pid_path)
        except OSError:
            pass
