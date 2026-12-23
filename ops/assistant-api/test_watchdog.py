#!/usr/bin/env python3
"""Negative tests for the assistant watcher watchdog. No token file is read."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from watchdog import CursorStore, Watchdog


class Child:
    def __init__(self):
        self.dead = False

    def poll(self):
        return 1 if self.dead else None

    def terminate(self):
        self.dead = True


class WatchdogTests(unittest.TestCase):
    def test_stop_gate_does_not_spawn(self):
        with tempfile.TemporaryDirectory() as base:
            open(os.path.join(base, "STOP"), "w").close()
            spawned = []
            wd = Watchdog(base, spawn=lambda: spawned.append(1), pid=10, alive=lambda _pid: False)
            gate = wd.acquire()
            self.assertFalse(gate.ok)
            self.assertEqual(gate.reason, "stop-gate")
            self.assertEqual(gate.exit_code, 0)
            self.assertEqual(wd.heal(), "stopped")
            self.assertEqual(spawned, [])
            self.assertEqual(wd.spawns, 0)

    def test_duplicate_process_is_refused(self):
        with tempfile.TemporaryDirectory() as base:
            first = Watchdog(base, spawn=lambda: Child(), pid=100, alive=lambda pid: pid == 100)
            self.assertTrue(first.acquire().ok)
            second = Watchdog(base, spawn=lambda: Child(), pid=200, alive=lambda pid: pid == 100)
            gate = second.acquire()
            self.assertFalse(gate.ok)
            self.assertEqual(gate.reason, "duplicate")
            self.assertEqual(gate.exit_code, 1)
            self.assertEqual(second.spawns, 0)

    def test_dead_pid_after_restart_is_taken_over_once(self):
        with tempfile.TemporaryDirectory() as base:
            with open(os.path.join(base, "watcher.pid"), "w", encoding="utf-8") as fh:
                fh.write("4242\n")
            children = []
            wd = Watchdog(base, spawn=lambda: children.append(Child()) or children[-1], pid=7, alive=lambda _pid: False)
            gate = wd.acquire()
            self.assertTrue(gate.ok)
            self.assertEqual(gate.reason, "acquired")
            self.assertEqual(wd.heal(), "restarted")
            self.assertEqual(wd.heal(), "healthy")
            self.assertEqual(wd.spawns, 1)
            children[0].dead = True
            self.assertEqual(wd.heal(), "restarted")
            self.assertEqual(wd.spawns, 2)

    def test_stop_terminates_the_child(self):
        with tempfile.TemporaryDirectory() as base:
            child = Child()
            wd = Watchdog(base, spawn=lambda: child, pid=7, alive=lambda _pid: False)
            self.assertTrue(wd.acquire().ok)
            self.assertEqual(wd.heal(), "restarted")
            open(os.path.join(base, "STOP"), "w").close()
            self.assertEqual(wd.heal(), "stopped")
            self.assertTrue(child.dead)
            self.assertIsNone(wd._child)
            self.assertEqual(wd.spawns, 1)

    def test_cursor_does_not_rewind_and_reports_freshness(self):
        with tempfile.TemporaryDirectory() as base:
            path = os.path.join(base, "cursor.json")
            clock = {"now": 1000.0}
            store = CursorStore(path, now=lambda: clock["now"])
            self.assertEqual(store.load(), 0)
            self.assertEqual(store.commit(5, 0), 5)
            self.assertEqual(store.commit(3, 5), 5)
            self.assertEqual(json.load(open(path, encoding="utf-8"))["cursor"], 5)
            self.assertTrue(store.fresh(10, now=1005))
            self.assertFalse(store.fresh(10, now=1020))
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("{")
            broken = CursorStore(path, now=lambda: 1)
            self.assertEqual(broken.load(), 0)

    def test_sources_do_not_print_the_token(self):
        here = os.path.dirname(os.path.abspath(__file__))
        watcher = open(os.path.join(here, "watcher.py"), encoding="utf-8").read()
        watchdog = open(os.path.join(here, "watchdog.py"), encoding="utf-8").read()
        self.assertIn('TOKEN = open(os.path.join(BASE_DIR, "token.txt")).read().strip()', watcher)
        self.assertNotIn("print(TOKEN", watcher)
        self.assertNotIn("{TOKEN}", watcher)
        self.assertNotIn("token.txt", watchdog)
        self.assertNotIn("print(", watchdog)


if __name__ == "__main__":
    unittest.main()
