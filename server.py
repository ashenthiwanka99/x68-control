"""X68 Control: local bridge between the browser UI and an Attack Shark X68HE.

Keyboard: VID 3151 / PID 502D, RongYuan RY5088, firmware V303 (travel unit 0.01 mm).
Runs fully offline on 127.0.0.1. Needs:  pip install hidapi
"""
import json, os, sys, threading, time, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import hid

VID, PID = 0x3151, 0x502D
N = 126                 # entries in the key matrix (21 columns x 6 rows)
PORT = 6868
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
MACRO_SLOTS = 8

# feature-report commands
GET_USB_VERSION, GET_PROFILE = 0x8F, 0x84
SET_KEYMATRIX, GET_KEYMATRIX = 0x0A, 0x8A
SET_MACRO, GET_MACRO = 0x0B, 0x8B
SET_MULTI, GET_MULTI = 0x65, 0xE5
# sub-commands of the per-key travel tables
SET_LED, GET_LED, SET_REPORT, GET_REPORT, SET_FN, GET_FN, SET_RESET = 0x07, 0x87, 0x03, 0x83, 0x10, 0x90, 0x01
SET_PIC, GET_PIC, SET_PROFILE, OP_SNAP, EFFECT_CUSTOM = 0x0C, 0x8C, 0x04, 9, 13
RATES = [8000, 4000, 2000, 1000, 500, 250, 125]
MACRO_BYTES = 250
BACKUPS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backups")
OP_ACT, OP_REL, OP_RT_PRESS, OP_RT_LIFT, OP_DEAD, OP_MODE, OP_LIVE = 0, 1, 2, 3, 6, 7, 254

KEY_INDEXES = {1, 7, 13, 19, 25, 31, 37, 43, 49, 55, 61, 67, 73, 79, 85, 2, 8, 14, 20, 26, 32, 38, 44, 50, 56, 62, 68, 74, 80, 86, 3, 9, 15, 21, 27, 33, 39, 45, 51, 57, 63, 69, 81, 87, 4, 16, 22, 28, 34, 40, 46, 52, 58, 64, 70, 76, 82, 5, 17, 23, 41, 59, 65, 77, 83, 89}
lock = threading.RLock()
dev = None


def pack(data):
    b = bytearray(64)
    b[: len(data)] = bytes(data)
    b[7] = (255 - (sum(b[0:7]) & 0xFF)) & 0xFF
    return bytes(b)


def connect():
    """Open the vendor interface, or return None when the keyboard is absent."""
    global dev
    with lock:
        if dev is not None:
            return dev
        for d in hid.enumerate(VID, PID):
            if d["usage_page"] == 0xFFFF and d["interface_number"] == 2:
                try:
                    h = hid.device()
                    h.open_path(d["path"])
                    dev = h
                    return dev
                except OSError:
                    pass
        return None


def drop():
    global dev
    with lock:
        try:
            if dev:
                dev.close()
        except Exception:
            pass
        dev = None


def xfer(data, delay=0.004, raw=None):
    """Send one command and read the reply (64 bytes)."""
    with lock:
        h = connect()
        if h is None:
            raise OSError("keyboard not connected")
        try:
            h.send_feature_report(b"\x00" + (raw if raw is not None else pack(data)))
            time.sleep(delay)
            r = bytes(h.get_feature_report(0, 65))
            return r[1:] if len(r) == 65 else r
        except (OSError, ValueError):
            drop()
            raise OSError("keyboard not connected")


last_write = [0.0]           # when the last write-only command finished
QUIET = 0.4                  # the keyboard can answer reads with nonsense for about 0.3 s after a write


def quiet():
    """Wait until the keyboard has had time to finish its last write. Call before reading settings."""
    wait = last_write[0] + QUIET - time.time()
    if wait > 0:
        time.sleep(wait)


def send_only(buf, delay=0.03):
    with lock:
        h = connect()
        if h is None:
            raise OSError("keyboard not connected")
        try:
            h.send_feature_report(b"\x00" + buf + bytes(64 - len(buf)))
            time.sleep(delay)
            last_write[0] = time.time()
        except (OSError, ValueError):
            drop()
            raise OSError("keyboard not connected")


def u16(b):
    return [b[i] | b[i + 1] << 8 for i in range(0, len(b) - 1, 2)]


SANE = {0: (10, 350), 1: (1, 350), 2: (1, 350), 3: (1, 350), 6: (0, 200)}   # travel tables, in 0.01 mm


def read_table(op, two_byte=True):
    pages = 5 if two_byte else 3
    with lock:
        for attempt in range(4):
            quiet()
            last = None
            for _ in range(4):             # a reply can lag by one; accept only two matching reads
                out = b"".join(xfer([GET_MULTI, op, 1, p], delay=0.006) for p in range(pages))
                if out == last:
                    break
                last = out
            else:
                out = None
            vals = None if out is None else (u16(out)[:N] if two_byte else list(out[:N]))
            lo, hi = SANE.get(op, (0, 65535))
            if vals is not None and all(lo <= vals[i] <= hi for i in KEY_INDEXES):
                return vals
            time.sleep(0.3)                # matching nonsense: the keyboard was still busy
    raise ValueError("The keyboard gave mixed-up answers. Nothing was changed. Try again.")


def write_table(op, vals, two_byte=True):
    data = b"".join(bytes([v & 255, v >> 8]) for v in vals) if two_byte else bytes(vals)
    pages = [data[i : i + 56] for i in range(0, len(data), 56)]
    with lock:
        for p, chunk in enumerate(pages):
            hdr = pack([SET_MULTI, op, 1, p, 1 if p == len(pages) - 1 else 0])[:8]
            send_only(hdr + chunk)
        time.sleep(0.3)


def read_keymatrix(profile):
    with lock:
        quiet()
        last = None
        for _ in range(4):
            out = b"".join(xfer([GET_KEYMATRIX, profile, 255, p, 0], delay=0.006) for p in range(8))
            if out == last:
                break
            last = out
    return [list(out[i * 4 : i * 4 + 4]) for i in range(N)]


def decode_macro(buf):
    repeat = buf[0] | buf[1] << 8
    ev, n = [], 2
    while n + 1 < len(buf):
        code, flag = buf[n], buf[n + 1]
        if not 4 <= code <= 244:      # 0 = end, 0xFF = erased flash; 240-244 are mouse buttons
            break
        down = bool(flag & 0x80)
        if flag & 0x7F:
            delay, n = flag & 0x7F, n + 2
        else:
            delay, n = buf[n + 2] | buf[n + 3] << 8, n + 4
        ev.append({"hid": code, "down": down, "delay": delay})
    return {"repeat": repeat if ev and repeat != 65535 else 1, "events": ev}


def encode_macro(repeat, events):
    out = bytearray([repeat & 255, (repeat >> 8) & 255])
    for e in events:
        code, delay = int(e["hid"]) & 255, max(1, min(int(e["delay"]), 60000))
        if not 4 <= code <= 244:
            raise ValueError("unsupported key in macro")
        if delay <= 127:
            out += bytes([code, delay | (0x80 if e["down"] else 0)])
        else:
            out += bytes([code, 0x80 if e["down"] else 0, delay & 255, delay >> 8])
    if len(out) > MACRO_BYTES:
        raise ValueError("Macro is too long for the keyboard. Keep it to about 120 steps.")
    return bytes(out)


def read_macro(slot):
    """App slot n is firmware macro index 2n (odd indexes do not store on firmware V303).
    It reads back as block n, pages 0 and 1."""
    with lock:
        quiet()
        out = b"".join(xfer([GET_MACRO, slot, p], delay=0.008) for p in range(4))
    return decode_macro(out + bytes(8))


def write_macro(idx, repeat, events):
    data = encode_macro(repeat, events)
    data += bytes(-len(data) % 56)
    pages = [data[i : i + 56] for i in range(0, len(data), 56)] or [bytes(56)]
    with lock:
        for p, chunk in enumerate(pages):
            hdr = pack([SET_MACRO, idx * 2, p, 56, 1 if p == len(pages) - 1 else 0])[:8]
            send_only(hdr + chunk)
        time.sleep(0.2)


def set_key(profile, index, four):
    b = bytearray(64)
    b[0], b[1], b[2], b[5], b[6] = SET_KEYMATRIX, profile, index, 1, 0
    b[8:12] = bytes(four)
    with lock:
        send_only(pack(b[:7])[:8] + bytes(b[8:]), delay=0.08)


def read_fn():
    with lock:
        quiet()
        last = None
        for _ in range(4):
            out = b"".join(xfer([GET_FN, 0, 0, 255, p], delay=0.006) for p in range(8))
            if out == last:
                break
            last = out
    return [list(out[i * 4 : i * 4 + 4]) for i in range(N)]


def set_fn(index, four):
    b = bytearray(64)
    b[0], b[3] = SET_FN, index
    b[8:12] = bytes(four)
    with lock:
        send_only(pack(b[:7])[:8] + bytes(b[8:]), delay=0.08)


def read_light():
    quiet()
    r = xfer([GET_LED], delay=0.01)
    if r[0] != GET_LED:
        r = xfer([GET_LED], delay=0.02)
    return {"effect": r[1], "speed": max(0, 4 - r[2]), "bright": r[3], "rainbow": (r[4] & 15) == 8,
            "option": r[4] >> 4, "rgb": [r[5], r[6], r[7]]}


def write_light(v, delay=0.1):
    b = bytearray(64)
    b[0], b[1] = SET_LED, max(0, min(25, int(v["effect"])))
    b[2], b[3] = 4 - max(0, min(4, int(v["speed"]))), max(0, min(4, int(v["bright"])))
    b[4] = (max(0, min(15, int(v.get("option", 0)))) << 4) | (8 if v.get("rainbow") else 7)
    b[5:8] = bytes(max(0, min(255, int(c))) for c in v["rgb"])
    b[8] = (255 - (sum(b[0:8]) & 0xFF)) & 0xFF          # this command carries its checksum in byte 8
    with lock:
        send_only(bytes(b), delay=delay)


signal_back = [None]         # the lighting to return to while a signal is showing
# Strobes are played by the app: quick flashes between two colours. Lower numbers are the keyboard's own effects.
STROBES = {101: ([0, 255, 0], [0, 0, 0]), 102: ([255, 0, 0], [0, 30, 255]), 103: ([255, 255, 255], [0, 0, 0]), 104: ([255, 90, 0], [0, 0, 0])}


def light_signal(after=None):
    """Flash the keyboard so a setup change can be seen, then show the lighting given, or the one that was on."""
    eff = int(load_auto().get("signal", 101) or 0)
    if eff in STROBES:
        x, y = STROBES[eff]
        frames = [{"effect": 1, "speed": 4, "bright": 4, "rainbow": False, "option": 0, "rgb": c} for c in (x, y) * 7]
        gap = 0.04
    elif 1 <= eff <= 25:
        frames, gap = [{"effect": eff, "speed": 4, "bright": 4, "rainbow": True, "option": 0, "rgb": [255, 0, 0]}], 1.6
    else:
        if after:                                       # no flash wanted: just show the setup's lighting
            with lock:
                if current_lighting() != after:
                    put_lighting(after)
        return

    def run():
        try:
            with lock:                                  # nothing else talks to the keyboard during the flash
                for f in frames:
                    write_light(f, delay=0.03)
                    time.sleep(gap)
                put_lighting(after or {"light": signal_back[0]})
                xfer([GET_USB_VERSION], delay=0.02)     # swallow any late reply before others read
                xfer([GET_USB_VERSION], delay=0.02)
        except OSError:
            pass
        signal_back[0] = None

    with lock:
        if signal_back[0] is not None:                  # a flash is already running
            return
        now = read_light()
        if now["effect"] > 25:                          # a mixed-up reply: do not risk restoring nonsense
            return
        signal_back[0] = after["light"] if after else now
    threading.Thread(target=run, daemon=True).start()


def read_colors():
    with lock:
        quiet()
        out = b"".join(xfer([GET_PIC, 0, 255, p], delay=0.008) for p in range(6))
    return [list(out[i * 3 : i * 3 + 3]) for i in range(N)]


def write_colors(colors):
    data = bytearray(N * 3)
    for i, c in enumerate(colors[:N]):
        data[i * 3 : i * 3 + 3] = bytes(max(0, min(255, int(v))) for v in c)
    pages = [bytes(data[i : i + 56]) for i in range(0, len(data), 56)]
    with lock:
        for p, chunk in enumerate(pages):
            hdr = pack([SET_PIC, 0, 255, p, len(chunk), 1 if p == len(pages) - 1 else 0])[:8]
            send_only(hdr + chunk)
        time.sleep(0.3)


def read_snap(mode=None):
    """Pairs of keys where the last one pressed wins (mode 7, partner index in table 9)."""
    mode = mode or read_table(OP_MODE, two_byte=False)
    partner = read_table(OP_SNAP, two_byte=False)
    pairs = set()
    for i in KEY_INDEXES:
        if mode[i] & 0x7F == 7 and partner[i] in KEY_INDEXES and mode[partner[i]] & 0x7F == 7:
            pairs.add(tuple(sorted((i, partner[i]))))
    return [list(x) for x in sorted(pairs)]


def set_snap(a, b, on):
    with lock:
        mode = read_table(OP_MODE, two_byte=False)
        for i in (a, b):
            mode[i] = (mode[i] & 0x80) | (7 if on else 0)
        write_table(OP_MODE, mode, two_byte=False)
        if on:
            for n, (i, other) in enumerate(((a, b), (b, a))):
                send_only(pack([SET_MULTI, OP_SNAP, 0, i, 1 if n == 1 else 0])[:8] + bytes([other]), delay=0.08)
        time.sleep(0.3)


def read_rate():
    r = xfer([GET_REPORT], delay=0.01)
    return RATES[r[2]] if r[0] == GET_REPORT and r[2] < len(RATES) else None


def snapshot():
    """Everything the app can read, in the keyboard's own numbers."""
    with lock:
        profile = xfer([GET_PROFILE])[1]
        return {"time": time.strftime("%Y-%m-%d %H:%M:%S"), "profile": profile,
                "tables": {str(op): read_table(op, op != OP_MODE) for op in (OP_ACT, OP_REL, OP_RT_PRESS, OP_RT_LIFT, OP_DEAD, OP_MODE)},
                "keymap": read_keymatrix(profile), "fn": read_fn(),
                "macros": [read_macro(i) for i in range(MACRO_SLOTS)], "light": read_light(), "rate": read_rate(), "colors": read_colors()}


def save_backup(name=None):
    os.makedirs(BACKUPS, exist_ok=True)
    name = name or time.strftime("backup-%Y%m%d-%H%M%S")
    with open(os.path.join(BACKUPS, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(snapshot(), f)
    return name


def list_backups():
    if not os.path.isdir(BACKUPS):
        return []
    names = [n for n in os.listdir(BACKUPS) if n.endswith(".json")]
    names.sort(key=lambda n: os.path.getmtime(os.path.join(BACKUPS, n)), reverse=True)      # newest first
    return [n[:-5] for n in names]


def load_backup(name):
    if name not in list_backups():
        raise ValueError("no such backup")
    with open(os.path.join(BACKUPS, name + ".json"), encoding="utf-8") as f:
        return json.load(f)


DRIFT_DEFAULT = 40          # 0.40 mm: assumed for a key whose drift was never measured


WIDE_GAP = 110              # 1.10 mm between press and release. Measured 13 Dec 2026 at 8000 Hz: a 0.80-0.95 mm
                            # gap let 8 of 90 presses type twice, a 1.10-1.50 mm gap let none of 133.


def safe_release(a, r, n=None):
    """A release point that works. Without n: clearly above the press point and not at the very top.
    With n (the key's measured drift, Rapid Trigger off): at least max(0.4 mm, n + 0.3 mm) from the top, so drift
    at rest cannot press it, and at least 1.1 mm above the press point (max(0.7 mm, n + 0.35 mm) when a light press
    point leaves no room for that). A key's reading jumps for a moment while it moves, and a narrower gap lets one
    press let go and press again: a letter typed twice. Inside that range it sits in the middle."""
    if n is not None:
        lo, gap = max(40, n + 30), max(WIDE_GAP, n + 35)
        if lo > a - gap:
            gap = max(70, n + 35)
        if lo <= a - gap:
            if lo <= r <= a - gap:
                return r
            return int(round((lo + a - gap) / 2 / 5.0)) * 5
    if r > a - 20 or r < min(30, a // 2):
        return max(5, a - min(50, a // 2))
    return r


def drift_map():
    """Each key's worst measured drift in 0.01 mm (a default where never measured)."""
    d = load_json(os.path.join(os.path.dirname(os.path.abspath(__file__)), "opts.json"), {}).get("drift") or {}
    return [min(100, int(d.get(str(i), DRIFT_DEFAULT))) for i in range(N)]


def safe_releases(act, rel, mode):
    dm = drift_map()
    return [safe_release(a, r, None if m & 0x80 else dm[i]) for i, (a, r, m) in enumerate(zip(act, rel, mode))]


RT_MIN_SENS = 105           # 1.05 mm. Rapid Trigger on a tested X68 HE (13 Dec 2026, 8000 Hz): at a 1.0 mm press point
RT_MIN_PRESS = 150          # with 0.50-0.75 mm sensitivity, Q, 1, 2 and Ctrl fired 2-3 times per press; at a 1.5 mm
                            # press point with 1.05 mm sensitivity, 2 extra presses in 50.


def safe_rt(act, rtp, rtl, mode):
    """Press point and both sensitivities of every Rapid Trigger key raised to the limits above. Returns new lists."""
    act, rtp, rtl = list(act), list(rtp), list(rtl)
    for i, m in enumerate(mode):
        if m & 0x80:
            act[i], rtp[i], rtl[i] = max(act[i], RT_MIN_PRESS), max(rtp[i], RT_MIN_SENS), max(rtl[i], RT_MIN_SENS)
    return act, rtp, rtl


def guard_setup(g):
    """A setup made safe: Rapid Trigger limits, then release points. A saved setup that had to change is stored
    again with its old version kept, so it still matches what goes on the keyboard."""
    act, rtp, rtl = safe_rt(g["actuation"], g["rtPress"], g["rtLift"], g["mode"])
    new = dict(g, actuation=act, rtPress=rtp, rtLift=rtl, release=safe_releases(act, g["release"], g["mode"]))
    if not g.get("builtin") and new != g:
        games = saved_games()
        at = next((n for n, x in enumerate(games) if x["name"] == g["name"]), None)
        if at is not None:
            keep_version(games[at], force=True)
            games[at] = new
            save_json(GAMES, games)
    return new


def guard_release():
    """Keep every release point in its safe range."""
    health_check()


def restore(b):
    with lock:
        now = snapshot()
        for op, vals in b["tables"].items():
            if now["tables"][op] != vals:
                write_table(int(op), vals, int(op) != OP_MODE)
        guard_release()
        for i, (old, new) in enumerate(zip(now["keymap"], b["keymap"])):
            if old != new and i in KEY_INDEXES:
                set_key(now["profile"], i, new)
        for i, (old, new) in enumerate(zip(now["fn"], b["fn"])):
            if old != new and i in KEY_INDEXES:
                set_fn(i, new)
        for i, m in enumerate(b["macros"]):
            if now["macros"][i] != m:
                write_macro(i, m["repeat"], m["events"])
        if b.get("colors") and now.get("colors") != b["colors"]:
            write_colors(b["colors"])
        if b.get("light") and now["light"] != b["light"]:
            write_light(b["light"])
        if b.get("rate") in RATES and now["rate"] != b["rate"]:
            xfer([SET_REPORT, 0, RATES.index(b["rate"])], delay=0.3)
        time.sleep(0.5)


def factory_reset():
    with lock:
        save_backup(time.strftime("before-reset-%Y%m%d-%H%M%S"))
        send_only(pack([SET_RESET]), delay=2.5)
        drop()
        time.sleep(1.0)
        guard_release()


GAMES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "games.json")
GAME_TABLES = (("actuation", OP_ACT), ("release", OP_REL), ("rtPress", OP_RT_PRESS), ("rtLift", OP_RT_LIFT), ("dead", OP_DEAD), ("mode", OP_MODE))
WASD = (14, 9, 15, 21)


def builtin_games():
    def make(name, act, rel, rt_keys=(), rt_act=RT_MIN_PRESS, snap=()):
        g = {"name": name, "builtin": True, "actuation": [act] * N, "release": [rel] * N, "rtPress": [50] * N,
             "rtLift": [50] * N, "dead": [30] * N, "mode": [0] * N, "snap": [list(x) for x in snap], "rate": None}
        for i in rt_keys:
            g["actuation"][i], g["release"][i], g["mode"][i] = rt_act, rt_act - 50, 0x80
            g["rtPress"][i] = g["rtLift"][i] = RT_MIN_SENS
        for a, b in snap:
            g["mode"][a] |= 7
            g["mode"][b] |= 7
        return g
    return [make("Everyday typing", 200, 150),
            make("Shooter", 200, 150, rt_keys=WASD),
            make("Shooter with last key wins", 200, 150, rt_keys=WASD, snap=[(9, 21)]),
            make("Light touch", 120, 70)]


def saved_games():
    try:
        with open(GAMES, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def game_summary(g):
    acts = sorted({g["actuation"][i] for i in KEY_INDEXES})
    rt = sum(1 for i in KEY_INDEXES if g["mode"][i] & 0x80)
    parts = ["press at %.1f mm" % (acts[0] / 100) if len(acts) == 1 else "press at %.1f to %.1f mm" % (acts[0] / 100, acts[-1] / 100),
             "Rapid Trigger on %d key%s" % (rt, "" if rt == 1 else "s") if rt else "no Rapid Trigger"]
    if g["snap"]:
        parts.append("%d last-key-wins pair%s" % (len(g["snap"]), "" if len(g["snap"]) == 1 else "s"))
    n = sum(1 for k in load_meta()["keys"].values() if k["games"] is not None and g["name"] in k["games"])
    if n:
        parts.append("%d macro key%s" % (n, "" if n == 1 else "s"))
    if g.get("rate"):
        parts.append("%d Hz" % g["rate"])
    return ", ".join(parts)


def all_games():
    return builtin_games() + saved_games()


def save_game(name):
    name = " ".join(str(name).split())[:40]
    if not name:
        raise ValueError("Give the setup a name first.")
    if any(g["name"].lower() == name.lower() for g in builtin_games()):
        raise ValueError("That name belongs to a built-in setup.")
    with lock:
        g = {"name": name, "builtin": False}
        for key, op in GAME_TABLES:
            g[key] = read_table(op, op != OP_MODE)
        g["release"] = safe_releases(g["actuation"], g["release"], g["mode"])
        g["snap"], g["rate"] = read_snap(g["mode"]), read_rate()
    old = saved_games()                              # keep the setup's place in the list
    at = next((n for n, x in enumerate(old) if x["name"].lower() == name.lower()), len(old))
    if at < len(old) and old[at] != dict(g, name=old[at]["name"]):
        keep_version(old[at])
    games = old[:at] + [g] + old[at + 1:]
    with open(GAMES, "w", encoding="utf-8") as f:
        json.dump(games, f)
    last_setup[0] = name


def delete_game(name):
    keep = [x for x in saved_games() if x["name"] != name]     # read first: opening for writing empties the file
    with open(GAMES, "w", encoding="utf-8") as f:
        json.dump(keep, f)
    meta = load_meta()                                         # macros limited to this setup lose it
    for s, k in list(meta["keys"].items()):
        if k["games"] is not None and name in k["games"]:
            k["games"] = [x for x in k["games"] if x != name]
            if not k["games"]:
                del meta["keys"][s]
    save_meta(meta)
    o, h = load_opts(), load_json(HIST, {})
    o["setups"].pop(name, None)
    h.pop(name, None)
    save_json(OPTS, o)
    save_json(HIST, h)


def apply_game(name):
    g = next((x for x in all_games() if x["name"] == name), None)
    if g is None:
        raise ValueError("no such setup")
    last_setup[0] = name
    g = guard_setup(g)
    with lock:
        for key, op in GAME_TABLES:
            if read_table(op, op != OP_MODE) != g[key]:
                write_table(op, g[key], op != OP_MODE)
        for a, b in g["snap"]:
            for n, (i, other) in enumerate(((a, b), (b, a))):
                send_only(pack([SET_MULTI, OP_SNAP, 0, i, 1 if n == 1 else 0])[:8] + bytes([other]), delay=0.08)
        guard_release()
        # macro keys belong to the setup: put this setup's on, take any other macro off its key
        sync_macro_keys(name)
        if g.get("rate") in RATES and read_rate() != g["rate"]:      # last: the keyboard reconnects
            try:
                xfer([SET_REPORT, 0, RATES.index(g["rate"])], delay=0.5)
            except OSError:
                pass
            time.sleep(2.0)
        apply_winlock(name)
    light_signal(setup_lighting(name))


# ---- games on this PC and automatic switching ---------------------------------
import ctypes, glob, re
from ctypes import wintypes

AUTO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "auto.json")
STARTUP = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "X68 Control.vbs")
auto_state = {"active": None, "setup": None, "scan": (0.0, [])}


def load_auto():
    cfg = {"enabled": False, "default": None, "assign": {}, "manual": []}
    try:
        with open(AUTO, encoding="utf-8") as f:
            cfg.update(json.load(f))
    except (OSError, ValueError):
        pass
    return cfg


def save_auto(cfg):
    with open(AUTO, "w", encoding="utf-8") as f:
        json.dump(cfg, f)


def scan_games():
    """Installed games from the Steam and Epic libraries: name and install folder."""
    t, cached = auto_state["scan"]
    if time.time() - t < 60:
        return cached
    found = []
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as k:
            steam = winreg.QueryValueEx(k, "SteamPath")[0]
        libs = {os.path.normpath(steam)}
        try:
            with open(os.path.join(steam, "steamapps", "libraryfolders.vdf"), encoding="utf-8", errors="replace") as f:
                libs |= {os.path.normpath(m.replace("\\\\", "\\")) for m in re.findall(r'"path"\s+"([^"]+)"', f.read())}
        except OSError:
            pass
        for lib in libs:
            for acf in glob.glob(os.path.join(lib, "steamapps", "appmanifest_*.acf")):
                try:
                    txt = open(acf, encoding="utf-8", errors="replace").read()
                    name, folder = re.search(r'"name"\s+"([^"]+)"', txt), re.search(r'"installdir"\s+"([^"]+)"', txt)
                    if name and folder and "Steamworks" not in name.group(1) and "Redistributable" not in name.group(1):
                        found.append({"name": name.group(1), "path": os.path.join(lib, "steamapps", "common", folder.group(1)), "source": "Steam"})
                except OSError:
                    pass
    except OSError:
        pass
    for item in glob.glob(os.path.join(os.environ.get("PROGRAMDATA", r"C:\ProgramData"), "Epic", "EpicGamesLauncher", "Data", "Manifests", "*.item")):
        try:
            with open(item, encoding="utf-8", errors="replace") as f:
                d = json.load(f)
            if d.get("DisplayName") and d.get("InstallLocation"):
                found.append({"name": d["DisplayName"], "path": os.path.normpath(d["InstallLocation"]), "source": "Epic"})
        except (OSError, ValueError):
            pass
    found.sort(key=lambda g: g["name"].lower())
    auto_state["scan"] = (time.time(), found)
    return found


def game_list(cfg=None):
    cfg = cfg or load_auto()
    games = [dict(g, source="Added by you") for g in cfg["manual"]] + scan_games()
    return [dict(g, setup=cfg["assign"].get(g["path"].lower())) for g in games]


def exe_of(pid):
    k32 = ctypes.windll.kernel32
    hproc = k32.OpenProcess(0x1000, False, pid)
    if not hproc:
        return None
    try:
        buf, n = ctypes.create_unicode_buffer(1024), wintypes.DWORD(1024)
        return buf.value if k32.QueryFullProcessImageNameW(hproc, 0, buf, ctypes.byref(n)) else None
    finally:
        k32.CloseHandle(hproc)


def foreground_exe():
    u32 = ctypes.windll.user32
    pid = wintypes.DWORD()
    u32.GetWindowThreadProcessId(u32.GetForegroundWindow(), ctypes.byref(pid))
    return exe_of(pid.value) if pid.value else None


def running_programs():
    """Programs that have a visible window right now, for the Add a game list."""
    u32, seen = ctypes.windll.user32, {}
    windir = os.environ.get("WINDIR", r"C:\Windows").lower()

    @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    def each(hwnd, _):
        if u32.IsWindowVisible(hwnd) and u32.GetWindowTextLengthW(hwnd):
            pid = wintypes.DWORD()
            u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            exe = exe_of(pid.value)
            if exe and not exe.lower().startswith(windir) and exe.lower() not in seen:
                title = ctypes.create_unicode_buffer(200)
                u32.GetWindowTextW(hwnd, title, 200)
                seen[exe.lower()] = {"name": os.path.splitext(os.path.basename(exe))[0], "path": exe, "title": title.value}
        return True
    u32.EnumWindows(each, 0)
    return sorted(seen.values(), key=lambda x: x["name"].lower())


def auto_loop():
    """Switch to a game's setup when it comes to the front, and to the default when it leaves."""
    while True:
        time.sleep(2.0)
        try:
            cfg = load_auto()
            if not cfg["enabled"]:
                auto_state["active"] = None
                continue
            exe = (foreground_exe() or "").lower()
            hit = None
            for g in game_list(cfg):
                if g["setup"] and exe and (exe == g["path"].lower() or exe.startswith(g["path"].lower().rstrip("\\") + "\\")):
                    hit = g
                    break
            names = {x["name"] for x in all_games()}
            if hit and auto_state["active"] != hit["path"]:
                if hit["setup"] in names:
                    apply_game(hit["setup"])
                    auto_state.update(active=hit["path"], setup=hit["setup"], game=hit["name"])
            elif not hit and auto_state["active"]:
                auto_state["active"] = None
                if cfg["default"] in names:
                    apply_game(cfg["default"])
                    auto_state["setup"] = cfg["default"]
        except Exception:
            pass


def set_startup(on):
    if not on:
        if os.path.exists(STARTUP):
            os.remove(STARTUP)
        return
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    script = os.path.abspath(__file__)
    with open(STARTUP, "w", encoding="utf-8") as f:
        f.write('CreateObject("WScript.Shell").Run """%s"" ""%s"" --no-open", 0, False\n' % (pyw if os.path.exists(pyw) else sys.executable, script))


def auto_view():
    cfg = load_auto()
    return {"signal": int(cfg.get("signal", 101) or 0), "enabled": cfg["enabled"], "default": cfg["default"], "games": game_list(cfg), "startup": os.path.exists(STARTUP),
            "active": auto_state.get("game") if auto_state["active"] else None}


# ---- macros: names and which game setups a macro key works in ------------------
# The keyboard stores a macro's steps. Its name, and the key that plays it per game setup, live here.
MACROS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "macros.json")
KINDS = {"repeat": 0, "toggle": 1, "hold": 2}


def save_meta(m):
    with open(MACROS, "w", encoding="utf-8") as f:
        json.dump(m, f)


def load_meta():
    try:
        with open(MACROS, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        pass
    # first use: take over the macro keys that are on the keyboard and in saved setups
    m, kinds = {"names": {}, "made": [], "keys": {}}, {v: k for k, v in KINDS.items()}

    def note(layer, i, r, game):
        k = m["keys"].setdefault(str(r[2] >> 1), {"layer": layer, "index": int(i), "play": kinds.get(r[1], "repeat"), "games": [] if game else None})
        if game and k["games"] is not None and (k["layer"], k["index"]) == (layer, int(i)) and game not in k["games"]:
            k["games"].append(game)
    for g in saved_games():
        for layer in ("base", "fn"):
            for i, r in ((g.get("macrokeys") or {}).get(layer) or {}).items():
                note(layer, i, r, g["name"])
    with lock:
        prof = xfer([GET_PROFILE])[1]
        for layer, rows in (("base", read_keymatrix(prof)), ("fn", read_fn())):
            for i in sorted(KEY_INDEXES):
                if rows[i][0] == 9:
                    note(layer, i, rows[i], None)
    save_meta(m)
    return m


last_setup = [None]          # the setup last chosen or saved: wins when two setups look the same


def active_game():
    sig = table_sig(read_table(OP_ACT), read_table(OP_MODE, two_byte=False))
    hits = [g["name"] for g in all_games() if table_sig(g["actuation"], g["mode"]) == sig]
    return last_setup[0] if last_setup[0] in hits else (hits[0] if hits else None)


def keeping(change):
    """Run a change to the keyboard. If one of the user's own setups was active, save the result into it,
    so the setup always holds what was last set while it was on."""
    with lock:
        before = active_game()
        mine = any(g["name"] == before for g in saved_games())
        out = change()
        if mine:
            save_game(before)
            out = state()
            out["savedTo"] = before
        return out


def sync_macro_keys(game, meta=None):
    """Put the macro keys that belong to this setup on the keyboard and take every other macro off its key."""
    meta = meta or load_meta()
    want = {"base": {}, "fn": {}}
    for s, k in meta["keys"].items():
        if k["games"] is None or game in k["games"]:
            want[k["layer"]][k["index"]] = [9, KINDS.get(k["play"], 0), int(s) * 2, 0]
    with lock:
        prof = xfer([GET_PROFILE])[1]
        try:
            plain = load_backup("first-run")
        except (ValueError, OSError):
            plain = None
        for layer, rows in (("base", read_keymatrix(prof)), ("fn", read_fn())):
            for i in sorted(KEY_INDEXES):
                w = want[layer].get(i)
                if w is None and rows[i][0] == 9 and plain:
                    w = plain["keymap" if layer == "base" else "fn"][i]
                    if w[0] == 9:
                        w = None
                if w is not None and rows[i] != w:
                    set_key(prof, i, w) if layer == "base" else set_fn(i, w)


def store_macro(slot, rep, events):
    write_macro(slot, rep, events)
    want = [(int(e["hid"]), bool(e["down"])) for e in events]
    for _ in range(10):             # the keyboard stores macros slowly: wait for the readback
        time.sleep(0.4)
        got = read_macro(slot)      # trust only what the keyboard reads back
        if [(e["hid"], e["down"]) for e in got["events"]] == want:
            return
    raise ValueError("The keyboard did not store this macro. Its slot still holds the old steps.")


def edit_macro(body):
    slot = int(body["slot"])
    if not 0 <= slot < MACRO_SLOTS:
        raise ValueError("no such macro slot")
    s = str(slot)
    with lock:
        meta, now = load_meta(), read_macro(slot)
        if body.get("delete"):
            if now["events"]:
                store_macro(slot, 1, [])
            meta["names"].pop(s, None)
            meta["keys"].pop(s, None)
            meta["made"] = [x for x in meta["made"] if x != slot]
        else:
            if "key" in body and body["key"] is not None:        # check before anything is written
                k = body["key"]
                index, layer, games = int(k["index"]), "fn" if k.get("layer") == "fn" else "base", k.get("games")
                if index not in KEY_INDEXES or (layer == "fn" and index == 59):
                    raise ValueError("That key cannot hold a macro.")
                if games is not None:
                    known = {g["name"] for g in all_games()}
                    games = [g for g in games if g in known]
                    if not games:
                        raise ValueError("Pick at least one game setup, or choose Every setup.")
                for o, ok in meta["keys"].items():
                    if o != s and (ok["layer"], ok["index"]) == (layer, index) and (games is None or ok["games"] is None or set(games) & set(ok["games"])):
                        raise ValueError('That key already plays "%s" in the same setup. Pick another key or another game.' % (meta["names"].get(o) or "Macro %d" % (int(o) + 1)))
                meta["keys"][s] = {"layer": layer, "index": index, "play": k.get("play") if k.get("play") in KINDS else "repeat", "games": games}
            elif "key" in body:
                meta["keys"].pop(s, None)
            if "events" in body:
                rep = max(1, min(int(body.get("repeat", 1)), 65535))
                same = now.get("repeat", 1) == rep and [(e["hid"], e["down"], e["delay"]) for e in now["events"]] == [(int(e["hid"]), bool(e["down"]), int(e["delay"])) for e in body["events"]]
                if not same:
                    store_macro(slot, rep, body["events"])
            if "name" in body:
                name = " ".join(str(body["name"]).split())[:30]
                if name and name != "Macro %d" % (slot + 1):
                    meta["names"][s] = name
                else:
                    meta["names"].pop(s, None)
            if slot not in meta["made"]:
                meta["made"].append(slot)
        save_meta(meta)
        sync_macro_keys(active_game(), meta)
        time.sleep(0.3)
        return state()


def macro_view():
    meta = load_meta()
    out = []
    for i in range(MACRO_SLOTS):
        m, s = read_macro(i), str(i)
        m.update(name=meta["names"].get(s) or "Macro %d" % (i + 1), key=meta["keys"].get(s),
                 exists=i in meta["made"] or bool(m["events"]) or s in meta["keys"] or s in meta["names"])
        out.append(m)
    return out


def table_sig(act, mode):
    """Short fingerprint of the travel settings on real keys, to tell which setup is on the keyboard."""
    return ",".join("%d:%d" % (act[i], mode[i]) for i in sorted(KEY_INDEXES))


def unmacro(rows):
    return [[k[0], k[1], k[2] >> 1, k[3]] if k[0] == 9 else k for k in rows]


def state():
    with lock:
        v = xfer([GET_USB_VERSION])
        if v[0] != GET_USB_VERSION:
            v = xfer([GET_USB_VERSION])
        profile = xfer([GET_PROFILE])[1]
        return {
            "connected": True,
            "device": "X68HE",
            "deviceId": v[1] | v[2] << 8,
            "firmware": "V%x" % (v[7] | v[8] << 8),
            "profile": profile,
            "actuation": read_table(OP_ACT),
            "release": read_table(OP_REL),
            "rtPress": read_table(OP_RT_PRESS),
            "rtLift": read_table(OP_RT_LIFT),
            "dead": read_table(OP_DEAD),
            "mode": read_table(OP_MODE, two_byte=False),
            "keymap": unmacro(read_keymatrix(profile)),
            "fn": unmacro(read_fn()), "light": signal_back[0] or read_light(), "rate": read_rate(), "backups": list_backups(),
            "colors": read_colors(), "snap": read_snap(), "profiles": 4,
            "games": [{"name": g["name"], "builtin": g["builtin"], "summary": game_summary(g), "sig": table_sig(g["actuation"], g["mode"])} for g in all_games()],
            "sig": table_sig(read_table(OP_ACT), read_table(OP_MODE, two_byte=False)),
            "auto": auto_view(),
            "macros": macro_view(),
            "activeGame": active_game(),
            "setupOpts": setup_view(),
            "health": dict(health_state),
            "limits": {"rtSens": RT_MIN_SENS, "rtPress": RT_MIN_PRESS, "gap": WIDE_GAP},
        }


def apply_keys(body):
    """Write travel settings for a set of keys. All distances in 0.01 mm."""
    idx = [int(i) for i in body["indices"] if 0 <= int(i) < N]
    if not idx:
        raise ValueError("no keys selected")
    with lock:
        act, rel = read_table(OP_ACT), read_table(OP_REL)
        rtp, rtl = read_table(OP_RT_PRESS), read_table(OP_RT_LIFT)
        dead, mode = read_table(OP_DEAD), read_table(OP_MODE, two_byte=False)
        old = (list(act), list(rel), list(rtp), list(rtl), list(dead), list(mode))
        shared, per = body, body.get("perKey") or {}
        for i in idx:
            body = {**shared, **per.get(str(i), {})}       # perKey: different values for some keys, one write
            if "actuation" in body:
                act[i] = max(10, min(340, int(body["actuation"])))
            if "release" in body:
                rel[i] = int(body["release"])
            # the release point must stay above the press point, or keys chatter
            rel[i] = safe_release(act[i], rel[i])
            if "rtPress" in body:
                rtp[i] = max(5, min(250, int(body["rtPress"])))
            if "rtLift" in body:
                rtl[i] = max(5, min(250, int(body["rtLift"])))
            if "dead" in body:
                dead[i] = max(0, min(100, int(body["dead"])))
            if "rt" in body:
                mode[i] = (mode[i] & 0x7F) | (0x80 if body["rt"] else 0)
        act, rtp, rtl = safe_rt(act, rtp, rtl, mode)      # Rapid Trigger within the limits that do not misfire
        rel[:] = safe_releases(act, rel, mode)            # keep every release point clear of its key's drift
        new = (act, rel, rtp, rtl, dead, mode)
        ops = (OP_ACT, OP_REL, OP_RT_PRESS, OP_RT_LIFT, OP_DEAD, OP_MODE)
        for o, n_, op in zip(old, new, ops):
            if o != n_:
                write_table(op, n_, two_byte=(op != OP_MODE))
    return state()


# ---- live travel stream -----------------------------------------------------
live = {"t": 0.0, "v": [0] * N, "ok": False, "want": 0.0}


def live_loop():
    while True:
        if time.time() - live["want"] > 2.0:
            time.sleep(0.1)
            continue
        try:
            with lock:
                out = b"".join(xfer([GET_MULTI, OP_LIVE, 1, p], delay=0.001) for p in range(5))
            v = u16(out)[:N]
            if max(v) <= 400:          # drop frames mixed up with another reply
                live["v"], live["t"], live["ok"] = v, time.time(), True
        except OSError:
            live["ok"] = False
            time.sleep(0.5)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _guard(self, fn):
        try:
            self._json(fn())
        except OSError:
            self._json({"connected": False, "error": "Keyboard not connected."})
        except (ValueError, KeyError) as e:
            self._json({"error": str(e)}, 400)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/state":
            return self._guard(state)
        if path == "/api/export":
            return self._guard(export_all)
        if path == "/api/running":
            return self._json({"programs": running_programs()})
        if path == "/api/live":
            live["want"] = time.time()
            return self._json({"ok": live["ok"] and time.time() - live["t"] < 1.0, "v": live["v"]})
        if path == "/":
            path = "/index.html"
        fp = os.path.normpath(os.path.join(ROOT, path.lstrip("/")))
        if not fp.startswith(ROOT) or not os.path.isfile(fp):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ctype = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
                 ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
                 ".webmanifest": "application/manifest+json"}.get(os.path.splitext(fp)[1], "application/octet-stream")
        data = open(fp, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        # only the local page may change the keyboard
        origin = self.headers.get("Origin", "")
        if origin and origin not in ("http://127.0.0.1:%d" % PORT, "http://localhost:%d" % PORT):
            return self._json({"error": "forbidden"}, 403)
        n = int(self.headers.get("Content-Length", "0"))
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return self._json({"error": "bad request"}, 400)
        path = self.path.split("?")[0]
        if path == "/api/keys":
            return self._guard(lambda: keeping(lambda: apply_keys(body)))
        if path == "/api/macro":
            return self._guard(lambda: edit_macro(body))
        if path == "/api/assign":
            def f():
                index, prof = int(body["index"]), xfer([GET_PROFILE])[1]
                if not 0 <= index < N:
                    raise ValueError("no such key")
                fn = body.get("layer") == "fn"
                if index not in KEY_INDEXES or (fn and index == 59):
                    raise ValueError("That key cannot hold a macro.")
                if body.get("macro") is None:           # back to what the key did before
                    four = load_backup("first-run")["fn"][index] if fn else [0, 0, int(body["hid"]), 0]
                else:
                    kind = {"repeat": 0, "toggle": 1, "hold": 2}[body.get("play", "repeat")]
                    four = [9, kind, int(body["macro"]) * 2, 0]
                set_fn(index, four) if fn else set_key(prof, index, four)
                time.sleep(0.3)
                return state()
            return self._guard(f)
        if path == "/api/remap":
            def f():
                index, fn = int(body["index"]), body.get("layer") == "fn"
                if index not in KEY_INDEXES or index == 59:
                    raise ValueError("That key cannot be changed.")
                if body.get("four") is None:                # back to the key's own job
                    four = load_backup("first-run")["fn"][index] if fn else [0, 0, int(body["hid"]), 0]
                else:
                    four = [int(v) & 255 for v in body["four"]][:4]
                    if len(four) != 4 or four[0] not in (0, 3):
                        raise ValueError("unsupported key action")
                set_fn(index, four) if fn else set_key(xfer([GET_PROFILE])[1], index, four)
                time.sleep(0.3)
                return state()
            return self._guard(f)
        if path == "/api/colors":
            def f():
                if len(body["colors"]) != N:
                    raise ValueError("wrong number of colours")
                write_colors(body["colors"])
                light = read_light()
                light.update(effect=EFFECT_CUSTOM, rainbow=False, option=0, rgb=[0, 200, 200])
                b = bytearray(64)                           # the custom picture effect takes no colour-mode bits
                b[0], b[1], b[2], b[3], b[4] = SET_LED, EFFECT_CUSTOM, 4 - light["speed"], light["bright"], 0
                b[5:8] = bytes([0, 200, 200])
                b[8] = (255 - (sum(b[0:8]) & 0xFF)) & 0xFF
                send_only(bytes(b), delay=0.2)
                note_lighting()
                return state()
            return self._guard(f)
        if path == "/api/profile":
            def f():
                n = int(body["profile"])
                if not 0 <= n < 4:
                    raise ValueError("no such profile")
                with lock:
                    send_only(pack([SET_PROFILE, n]), delay=0.8)
                    guard_release()                         # other profiles may still hold the bad release point
                return state()
            return self._guard(f)
        if path == "/api/snap":
            def f():
                a, b = int(body["a"]), int(body["b"])
                if a == b or a not in KEY_INDEXES or b not in KEY_INDEXES or 59 in (a, b):
                    raise ValueError("Pick two different keys.")
                set_snap(a, b, bool(body.get("on", True)))
                return state()
            return self._guard(lambda: keeping(f))
        if path == "/api/auto":
            def f():
                cfg = load_auto()
                if "enabled" in body:
                    cfg["enabled"] = bool(body["enabled"])
                if "signal" in body:
                    cfg["signal"] = int(body["signal"]) if int(body["signal"]) in STROBES else max(0, min(25, int(body["signal"])))
                    save_auto(cfg)
                    light_signal()                      # show it once, as a preview
                if "default" in body:
                    cfg["default"] = body["default"] or None
                if "assign" in body:
                    key = str(body["assign"]["path"]).lower()
                    if body["assign"].get("setup"):
                        cfg["assign"][key] = body["assign"]["setup"]
                    else:
                        cfg["assign"].pop(key, None)
                if "add" in body:
                    path = os.path.normpath(str(body["add"]["path"]))
                    if not os.path.isfile(path):
                        raise ValueError("That program was not found.")
                    if not any(m["path"].lower() == path.lower() for m in cfg["manual"]):
                        cfg["manual"].append({"name": " ".join(str(body["add"].get("name") or os.path.basename(path)).split())[:60], "path": path})
                if "remove" in body:
                    cfg["manual"] = [m for m in cfg["manual"] if m["path"].lower() != str(body["remove"]).lower()]
                    cfg["assign"].pop(str(body["remove"]).lower(), None)
                save_auto(cfg)
                if "startup" in body:
                    set_startup(bool(body["startup"]))
                return state()
            return self._guard(f)
        if path == "/api/game":
            def f():
                act = body.get("action")
                if act == "save":
                    save_game(body.get("name", ""))
                elif act == "delete":
                    delete_game(body.get("name", ""))
                elif act == "apply":
                    apply_game(body.get("name", ""))
                else:
                    raise ValueError("unknown action")
                return state()
            return self._guard(f)
        if path == "/api/light":
            return self._guard(lambda: (write_light(body), time.sleep(0.2), note_lighting(), state())[3])
        if path == "/api/setup":
            return self._guard(lambda: edit_setup(body))
        if path == "/api/fixall":
            return self._guard(fix_all)
        if path == "/api/health":
            return self._guard(lambda: (health_check(), state())[1])
        if path == "/api/import":
            return self._guard(lambda: import_all(body.get("data")))
        if path == "/api/window":
            return self._guard(lambda: (open_window(), {"ok": True})[1])
        if path == "/api/rate":
            def f():
                if int(body["rate"]) not in RATES:
                    raise ValueError("unsupported polling rate")
                with lock:                              # the keyboard reconnects after this, so note it in the setup first
                    cur, games = active_game(), saved_games()
                    for g in games:
                        if g["name"] == cur:
                            g["rate"] = int(body["rate"])
                            with open(GAMES, "w", encoding="utf-8") as fh:
                                json.dump(games, fh)
                xfer([SET_REPORT, 0, RATES.index(int(body["rate"]))], delay=0.5)
                return state()
            return self._guard(f)
        if path == "/api/backup":
            return self._guard(lambda: (save_backup(), state())[1])
        if path == "/api/restore":
            return self._guard(lambda: (restore(load_backup(body["name"])), state())[1])
        if path == "/api/reset":
            return self._guard(lambda: (factory_reset(), state())[1])
        self._json({"error": "not found"}, 404)


# ---- per-setup extras: Windows-key lock, own lighting, earlier versions ---------
HERE = os.path.dirname(os.path.abspath(__file__))
OPTS = os.path.join(HERE, "opts.json")            # {"setups": {name: {"winlock": bool, "light": lighting}}, "base": lighting}
HIST = os.path.join(HERE, "history.json")         # {name: [{"t": seconds, "g": setup}, ...]} newest first
HIST_KEEP, HIST_GAP = 8, 300                      # versions kept, and seconds between two automatic versions
WIN_KEY, WIN_HID = 17, 227


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)


def load_opts():
    o = load_json(OPTS, {})
    o.setdefault("setups", {})
    o.setdefault("base", None)
    return o


def current_lighting():
    light = signal_back[0] or read_light()
    return {"light": light, "colors": read_colors() if light["effect"] == EFFECT_CUSTOM else None}


def put_lighting(e):
    """Show a stored lighting: an effect, or the per-key colours."""
    light = e["light"]
    with lock:
        if light["effect"] == EFFECT_CUSTOM:
            if e.get("colors") and len(e["colors"]) == N and read_colors() != e["colors"]:
                write_colors(e["colors"])
            b = bytearray(64)                           # the custom picture effect takes no colour-mode bits
            b[0], b[1], b[2], b[3], b[4] = SET_LED, EFFECT_CUSTOM, 4 - light["speed"], light["bright"], 0
            b[5:8] = bytes([0, 200, 200])
            b[8] = (255 - (sum(b[0:8]) & 0xFF)) & 0xFF
            send_only(bytes(b), delay=0.2)
        else:
            write_light(light, delay=0.15)


def setup_lighting(name):
    """The lighting a setup should show: its own, else the one kept for setups without their own."""
    o = load_opts()
    return (o["setups"].get(name) or {}).get("light") or o["base"]


def note_lighting():
    """Lighting was changed by hand: keep it with the active setup if that has its own, else as the usual one."""
    o, e = load_opts(), current_lighting()
    name = active_game()
    if name and (o["setups"].get(name) or {}).get("light"):
        o["setups"][name]["light"] = e
    else:
        o["base"] = e
    save_json(OPTS, o)


def apply_winlock(name):
    on = bool((load_opts()["setups"].get(name) or {}).get("winlock"))
    with lock:
        prof = xfer([GET_PROFILE])[1]
        row = read_keymatrix(prof)[WIN_KEY]
        if on and row != [0, 0, 0, 0]:
            set_key(prof, WIN_KEY, [0, 0, 0, 0])
        elif not on and row == [0, 0, 0, 0]:
            set_key(prof, WIN_KEY, [0, 0, WIN_HID, 0])


def keep_version(old, force=False):
    """Remember a setup as it was before it is overwritten."""
    h = load_json(HIST, {})
    rows = h.setdefault(old["name"], [])
    if rows and rows[0]["g"] == old:
        return
    if rows and not force and time.time() - rows[0]["t"] < HIST_GAP:
        return                                       # many small edits in a row count as one
    rows.insert(0, {"t": time.time(), "g": old})
    del rows[HIST_KEEP:]
    save_json(HIST, h)


def restore_version(name, n):
    h = load_json(HIST, {})
    rows = h.get(name) or []
    if not 0 <= n < len(rows):
        raise ValueError("no such version")
    games = saved_games()
    at = next((i for i, x in enumerate(games) if x["name"] == name), None)
    if at is None:
        raise ValueError("no such setup")
    want = rows[n]["g"]
    keep_version(games[at], force=True)
    games[at] = want
    save_json(GAMES, games)
    apply_game(name)


def edit_setup(body):
    name = str(body.get("name", ""))
    if name not in {g["name"] for g in all_games()}:
        raise ValueError("no such setup")
    with lock:
        if "restore" in body:
            restore_version(name, int(body["restore"]))
            return state()
        o = load_opts()
        mine = o["setups"].setdefault(name, {})
        active = active_game() == name
        if "winlock" in body:
            mine["winlock"] = bool(body["winlock"])
            save_json(OPTS, o)
            if active:
                apply_winlock(name)
                time.sleep(0.3)
        if "ownLight" in body:
            if body["ownLight"]:
                if not active:
                    raise ValueError("Switch to this setup first, so its lighting is showing.")
                now = current_lighting()
                if o["base"] is None:
                    o["base"] = now
                mine["light"] = now
                save_json(OPTS, o)
            else:
                mine.pop("light", None)
                save_json(OPTS, o)
                if active and o["base"]:
                    put_lighting(o["base"])
        return state()


def setup_view():
    o, h = load_opts(), load_json(HIST, {})
    out = {}
    for g in all_games():
        mine = o["setups"].get(g["name"]) or {}
        out[g["name"]] = {"winlock": bool(mine.get("winlock")), "ownLight": bool(mine.get("light")),
                          "versions": [{"t": time.strftime("%Y-%m-%d %H:%M", time.localtime(r["t"])), "summary": game_summary(r["g"])} for r in h.get(g["name"], [])]}
    return out


# ---- health check -------------------------------------------------------------
health_state = {"time": None, "fixed": 0, "checked": 0, "keys": [], "error": None}


def health_check():
    """Look at every key's press and release point and Rapid Trigger settings, and repair anything that would
    repeat letters or fire by itself."""
    with lock:
        act, rel, mode = read_table(OP_ACT), read_table(OP_REL), read_table(OP_MODE, two_byte=False)
        rtp, rtl = read_table(OP_RT_PRESS), read_table(OP_RT_LIFT)
        act2, rtp2, rtl2 = safe_rt(act, rtp, rtl, mode)
        fixed = safe_releases(act2, rel, mode)
        bad = sorted(i for i in KEY_INDEXES if (act2[i], fixed[i], rtp2[i], rtl2[i]) != (act[i], rel[i], rtp[i], rtl[i]))
        for op, old, new in ((OP_ACT, act, act2), (OP_RT_PRESS, rtp, rtp2), (OP_RT_LIFT, rtl, rtl2), (OP_REL, rel, fixed)):
            if new != old:
                write_table(op, new)
        health_state.update(time=time.strftime("%Y-%m-%d %H:%M"), fixed=len(bad), checked=len(KEY_INDEXES), keys=bad, error=None)
    for g in saved_games():                          # saved setups get the same repair, so they still match
        guard_setup(g)                               # what this check leaves on the keyboard
    return health_state


def measure_drift(seconds=3.0):
    """Watch every key's sensor at rest and remember the worst drift seen. Keys pressed meanwhile are skipped."""
    peak, touched, count = [0] * N, set(), 0
    with lock:
        quiet()
        t0 = time.time()
        while time.time() - t0 < seconds:
            v = u16(b"".join(xfer([GET_MULTI, OP_LIVE, 1, pg], delay=0.001) for pg in range(5)))[:N]
            if max(v) > 400:                             # a reply mixed up with another: skip it
                continue
            count += 1
            for i in KEY_INDEXES:
                if v[i] >= 100:
                    touched.add(i)
                elif v[i] > peak[i]:
                    peak[i] = v[i]
    if count < 20:
        raise ValueError("Could not read the key sensors. Try again.")
    o = load_opts()
    d = o.setdefault("drift", {})
    for i in KEY_INDEXES:
        if i not in touched:
            d[str(i)] = min(100, max(int(d.get(str(i), 0)), peak[i]))
    save_json(OPTS, o)
    return touched


def fix_all():
    """Measure drift, then make every key safe: release point clear of drift on both sides (the press point
    moves deeper only when the gap cannot fit), Rapid Trigger sensitivity above drift."""
    touched = measure_drift()
    with lock:
        act, rel = read_table(OP_ACT), read_table(OP_REL)
        rtp, rtl, mode = read_table(OP_RT_PRESS), read_table(OP_RT_LIFT), read_table(OP_MODE, two_byte=False)
        dm, per = drift_map(), {}
        for i in sorted(KEY_INDEXES):
            n, x, a = dm[i], {}, act[i]
            if mode[i] & 0x80:
                need = max(RT_MIN_SENS, min(150, -(-(n + 15) // 5) * 5))
                if rtp[i] < need:
                    x["rtPress"] = need
                if rtl[i] < need:
                    x["rtLift"] = need
                if a < RT_MIN_PRESS:
                    a = x["actuation"] = RT_MIN_PRESS
                r = safe_release(a, rel[i])
            else:
                lo, gap = max(40, n + 30), max(70, n + 35)
                if lo > a - gap:
                    a = min(340, -(-(lo + gap) // 10) * 10)
                    x["actuation"] = a
                r = safe_release(a, rel[i], n)
            if r != rel[i]:
                x["release"] = r
            if x:
                per[str(i)] = x
        out = keeping(lambda: apply_keys({"indices": [int(k) for k in per], "perKey": per})) if per else None
        # every saved setup, not only the one on the keyboard: new drift readings and the Rapid Trigger limits
        setups = [g["name"] for g in saved_games() if guard_setup(g) != g]
        if out is None or setups:                    # setup summaries changed: read the state again
            saved_to = out.get("savedTo") if out else None
            out = state()
            if saved_to:
                out["savedTo"] = saved_to
        health_state.update(time=time.strftime("%Y-%m-%d %H:%M"), fixed=len(per), checked=len(KEY_INDEXES),
                            keys=sorted(int(k) for k in per), error=None)
        out["health"] = dict(health_state)
        out["fixall"] = {"fixed": len(per), "touched": sorted(touched), "worst": max(dm[i] for i in KEY_INDEXES),
                         "pressMoved": sorted(int(k) for k, x in per.items() if "actuation" in x), "setups": setups}
        return out


def startup_check():
    for _ in range(40):                              # the keyboard may not be plugged in yet
        try:
            health_check()
            last_setup[0] = active_game()
            return
        except OSError:
            time.sleep(3)
        except ValueError as e:
            health_state["error"] = str(e)
            time.sleep(3)


# ---- everything in one file ---------------------------------------------------
def export_all():
    return {"app": "X68 Control", "version": 1, "time": time.strftime("%Y-%m-%d %H:%M:%S"), "keyboard": snapshot(),
            "games": saved_games(), "macros": load_meta(), "auto": load_auto(), "opts": load_opts(), "history": load_json(HIST, {})}


def import_all(d):
    if not isinstance(d, dict) or d.get("app") != "X68 Control" or "tables" not in (d.get("keyboard") or {}):
        raise ValueError("This is not an X68 Control export file.")
    kb = d["keyboard"]
    if any(len(kb["tables"].get(str(op), [])) != N for op in (OP_ACT, OP_REL, OP_RT_PRESS, OP_RT_LIFT, OP_DEAD, OP_MODE)) or len(kb.get("keymap", [])) != N:
        raise ValueError("The export file is damaged.")
    with lock:
        save_backup(time.strftime("before-import-%Y%m%d-%H%M%S"))
        if isinstance(d.get("games"), list):
            save_json(GAMES, d["games"])
        if isinstance(d.get("macros"), dict):
            save_meta(d["macros"])
        if isinstance(d.get("auto"), dict):
            save_auto(d["auto"])
        if isinstance(d.get("opts"), dict):
            save_json(OPTS, d["opts"])
        if isinstance(d.get("history"), dict):
            save_json(HIST, d["history"])
        restore(kb)
        return state()


# ---- a window of its own and a tray icon --------------------------------------
import subprocess
URL = "http://127.0.0.1:%d/" % PORT
ICON = os.path.join(ROOT, "icon.ico")


def find_window():
    """The app's window if one is open: a visible top-level window whose title ends in 'X68 Control'."""
    u32, found = ctypes.windll.user32, []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
    def each(hwnd, _):
        if u32.IsWindowVisible(hwnd):
            n = u32.GetWindowTextLengthW(hwnd)
            if n:
                buf = ctypes.create_unicode_buffer(n + 1)
                u32.GetWindowTextW(hwnd, buf, n + 1)
                t = buf.value
                if t == "X68 Control" or t.endswith("· X68 Control") or "· X68 Control - " in t:
                    found.append(hwnd)
        return True
    u32.EnumWindows(each, 0)
    return found[0] if found else None


def open_window():
    """Show the app's window. If one is already open it is brought to the front; otherwise a new one opens
    (Edge app mode: no tabs or address bar), or the default browser when Edge is missing."""
    hwnd = find_window()
    if hwnd:
        u32 = ctypes.windll.user32
        if u32.IsIconic(hwnd):
            u32.ShowWindow(hwnd, 9)                     # restore from minimised
        u32.keybd_event(0x12, 0, 0, 0)                  # a tap of Alt lets a background app raise a window
        u32.keybd_event(0x12, 0, 2, 0)
        u32.SetForegroundWindow(hwnd)
        return
    for base in (os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LocalAppData")):
        exe = os.path.join(base or "", "Microsoft", "Edge", "Application", "msedge.exe")
        if os.path.isfile(exe):
            try:
                subprocess.Popen([exe, "--app=" + URL, "--window-size=1500,960"])
                return
            except OSError:
                pass
    webbrowser.open(URL)


def tray():
    try:
        import pystray
        from PIL import Image
    except ImportError:
        return
    try:
        img = Image.open(os.path.join(ROOT, "icon-256.png")).resize((64, 64), Image.LANCZOS)
    except OSError:                                     # icon file missing: a plain orange square still works
        img = Image.new("RGBA", (64, 64), (255, 138, 61, 255))

    def use(name):
        def go(icon, item):
            def run():
                try:
                    apply_game(name)
                except (OSError, ValueError):
                    pass
            threading.Thread(target=run, daemon=True).start()
        return go

    def items():
        yield pystray.MenuItem("Open X68 Control", lambda icon, item: open_window(), default=True)
        yield pystray.Menu.SEPARATOR
        for g in all_games():
            yield pystray.MenuItem(g["name"], use(g["name"]), checked=lambda item, n=g["name"]: last_setup[0] == n, radio=True)
        yield pystray.Menu.SEPARATOR
        yield pystray.MenuItem("Quit", lambda icon, item: (icon.stop(), os._exit(0)))
    icon = pystray.Icon("x68control", img, "X68 Control", pystray.Menu(items))
    threading.Thread(target=icon.run, daemon=True).start()


if __name__ == "__main__":
    try:                                   # keep one untouched copy of the settings found on first start
        if "first-run" not in list_backups():
            save_backup("first-run")
    except OSError:
        pass
    import socket
    try:                                       # is a copy already running? Then only show its window.
        socket.create_connection(("127.0.0.1", PORT), timeout=1.0).close()
        open_window()
        sys.exit(0)
    except OSError:
        pass

    class OneServer(ThreadingHTTPServer):
        allow_reuse_address = False            # on Windows, reuse would let a second copy share the port
    try:
        srv = OneServer(("127.0.0.1", PORT), Handler)
    except OSError:
        open_window()
        sys.exit(0)
    threading.Thread(target=live_loop, daemon=True).start()
    threading.Thread(target=auto_loop, daemon=True).start()
    threading.Thread(target=startup_check, daemon=True).start()
    tray()
    print("X68 Control is running at http://127.0.0.1:%d/  (close this window to stop)" % PORT)
    if "--no-open" not in sys.argv:
        open_window()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
