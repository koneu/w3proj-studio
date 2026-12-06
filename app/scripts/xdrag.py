#!/usr/bin/env python3
# A real drag on an X display (the smoke test's Xvfb), for checks that synthetic page events can't stand in for: the
# pointer is moved and its button pressed through the XTEST extension, as a person's mouse would, so the window
# system's drag-and-drop (XDND) runs between real clients.
#
#   python3 xdrag.py --from X,Y --to X,Y [--ctrl] [--pace S] [--source URI,URI…]
#
#   --from X,Y      where the button goes down (screen pixels); with --source this is ignored: the drag starts on the
#                   source window
#   --to X,Y        where it is let go
#   --ctrl          hold Control during the whole drag
#   --pace S        seconds between the pointer's steps without --source (default 0.03); a busy page needs more: a
#                   drop that comes before the page answered the moves is lost
#   --source URIS   show a small GTK window (top right of the screen) that offers these URIs as text/uri-list, the
#                   way a file manager offers dragged files, and start the drag on it
#
# Prints one JSON line: {"ok": true, "action": "copy"|"move"|…|null} (the action the target took, for --source; null
# when it refused or never answered; "began": whether the drag grabbed the pointer, i.e. one began). Exit 0 when the drag ran, 2 when the display or GTK isn't there.
# Uses only python3-gi (GTK 3) and libXtst through ctypes (scripts/setup-linux.sh installs them).

import argparse
import ctypes
import ctypes.util
import json
import sys
import time


def point(text):
    x, y = text.split(",")
    return int(float(x)), int(float(y))


class Pointer:
    """The X server's pointer and keyboard, through XTEST."""

    def __init__(self):
        x11 = ctypes.util.find_library("X11")
        xtst = ctypes.util.find_library("Xtst")
        if not x11 or not xtst:
            raise RuntimeError("libX11 or libXtst is missing")
        self.x = ctypes.cdll.LoadLibrary(x11)
        self.t = ctypes.cdll.LoadLibrary(xtst)
        self.x.XOpenDisplay.restype = ctypes.c_void_p
        self.x.XOpenDisplay.argtypes = [ctypes.c_char_p]
        self.x.XFlush.argtypes = [ctypes.c_void_p]
        self.x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
        self.x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        self.x.XKeysymToKeycode.restype = ctypes.c_ubyte
        self.t.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong]
        self.t.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
        self.t.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
        self.d = self.x.XOpenDisplay(None)
        if not self.d:
            raise RuntimeError("no X display (DISPLAY isn't set or can't be opened)")

    def flush(self):
        self.x.XSync(self.d, 0)

    def move(self, x, y):
        self.t.XTestFakeMotionEvent(self.d, -1, int(x), int(y), 0)
        self.flush()

    def button(self, down):
        self.t.XTestFakeButtonEvent(self.d, 1, 1 if down else 0, 0)
        self.flush()

    def grabbed(self):
        """Whether some client holds the pointer (a drag that began grabs it): a grab of ours is tried and let go."""
        self.x.XGrabPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_uint, ctypes.c_int,
                                        ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
        self.x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
        self.x.XDefaultRootWindow.restype = ctypes.c_ulong
        self.x.XUngrabPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        r = self.x.XGrabPointer(self.d, self.x.XDefaultRootWindow(self.d), 0, 0, 1, 1, 0, 0, 0)
        if r == 0:  # GrabSuccess: nobody had it
            self.x.XUngrabPointer(self.d, 0)
            self.flush()
            return False
        return r == 1  # AlreadyGrabbed

    def ctrl(self, down):
        code = self.x.XKeysymToKeycode(self.d, 0xFFE3)  # Control_L
        self.t.XTestFakeKeyEvent(self.d, code, 1 if down else 0, 0)
        self.flush()


def steps(a, b, n):
    return [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="start", type=point)
    ap.add_argument("--to", required=True, type=point)
    ap.add_argument("--ctrl", action="store_true")
    ap.add_argument("--source")
    ap.add_argument("--pace", type=float, default=0.03)
    a = ap.parse_args()
    try:
        ptr = Pointer()
    except RuntimeError as e:
        print(json.dumps({"ok": False, "error": str(e)}))
        return 2
    if not a.source:
        if not a.start:
            ap.error("--from is needed without --source")
        began = drag(ptr, a.start, a.to, a.ctrl, pump=lambda: time.sleep(a.pace))
        print(json.dumps({"ok": True, "action": None, "began": began}))
        return 0
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("Gdk", "3.0")
        from gi.repository import Gdk, GLib, Gtk
    except (ImportError, ValueError) as e:
        print(json.dumps({"ok": False, "error": f"python3-gi with GTK 3 is missing: {e}"}))
        return 2
    uris = [u for u in a.source.split(",") if u]
    win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    win.set_default_size(120, 120)
    win.move(Gdk.Screen.get_default().get_width() - 140, 20)
    box = Gtk.EventBox()
    box.add(Gtk.Label(label="drag me"))
    win.add(box)
    box.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [Gtk.TargetEntry.new("text/uri-list", 0, 0)],
                        Gdk.DragAction.COPY | Gdk.DragAction.MOVE | Gdk.DragAction.LINK)
    box.connect("drag-data-get", lambda _w, _c, data, _i, _t: data.set_uris(uris))
    result = {"action": None, "ended": False}

    def ended(_w, ctx):
        act = ctx.get_selected_action()
        names = {Gdk.DragAction.COPY: "copy", Gdk.DragAction.MOVE: "move", Gdk.DragAction.LINK: "link"}
        result["action"] = names.get(act)
        result["ended"] = True

    box.connect("drag-end", ended)
    win.show_all()

    def pump():
        # GTK runs the drag (XDND messages) in its own loop: let it work between the pointer's steps.
        until = time.time() + 0.03
        while time.time() < until:
            while Gtk.events_pending():
                Gtk.main_iteration_do(False)
            time.sleep(0.005)

    # Wait until the source window is on the screen.
    t0 = time.time()
    while not (box.get_window() and box.get_window().is_viewable()) and time.time() - t0 < 10:
        pump()
    for _ in range(10):
        pump()
    gx, gy = box.get_window().get_origin()[1:]
    al = box.get_allocation()
    start = (gx + al.width // 2, gy + al.height // 2)
    began = drag(ptr, start, a.to, a.ctrl, pump)
    t0 = time.time()
    while not result["ended"] and time.time() - t0 < 10:
        pump()
    print(json.dumps({"ok": True, "action": result["action"], "ended": result["ended"], "began": began}))
    return 0


def drag(ptr, start, to, ctrl, pump):
    ptr.move(*start)
    pump()
    if ctrl:
        ptr.ctrl(True)
        pump()
    ptr.button(True)
    for _ in range(10):
        pump()
    # Past the drag threshold first, near the start, then over to the target.
    for p in steps(start, (start[0] - 20, start[1] + 20), 4):
        ptr.move(*p)
        pump()
    # The drag begins when its window grabs the pointer, which can be late (a busy page): moves made before it are lost,
    # and a release before it leaves the drag waiting for a release that never comes. A person's drag is that slow.
    began = False
    t0 = time.time()
    i = 0
    while time.time() - t0 < 10:
        pump()
        if ptr.grabbed():
            began = True
            break
        i += 1
        ptr.move(start[0] - 20 + (i % 2), start[1] + 20)
    for _ in range(3):
        pump()
    for p in steps((start[0] - 20, start[1] + 20), to, 25):
        ptr.move(*p)
        pump()
    # A few moves over the target: XDND's position messages, the page's dragover.
    for i in range(8):
        ptr.move(to[0] + (i % 2), to[1])
        pump()
    ptr.button(False)
    for _ in range(5):
        pump()
    if ctrl:
        ptr.ctrl(False)
        pump()
    return began


if __name__ == "__main__":
    sys.exit(main())
